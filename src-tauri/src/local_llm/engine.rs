//! llama.cpp (llama-cpp-2) 的进程内封装: 模型常驻一份, 逐段吐出文本。所有函数都是阻塞的, 由 mod.rs 放到独立线程执行。
//!
//! - 单条请求 (`generate`): 上下文留在内存里 (`Session`), 下一条请求与它开头相同的部分不再重新读入。
//!   阅读助手追问时, 前面的系统提示与划选的原文 (常有上千 token) 不用再读一遍;
//! - 多段同批 (`generate_batch`): 几段文字同步生成, 每一步读一次权重供几段共用。手机上推理受内存带宽限制,
//!   同时生成几段的总速度远高于一段一段来 (整本翻译用)。

use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::context::LlamaContext;
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::{LlamaChatMessage, LlamaModel};
use llama_cpp_2::sampling::LlamaSampler;
use llama_cpp_2::token::LlamaToken;
use llama_cpp_2::{LlamaStateSeqFlags, SeqState};
use std::num::NonZeroU32;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Condvar, Mutex, MutexGuard, OnceLock};
use std::time::Instant;

/// 一次解码送入的 token 数
const N_BATCH: usize = 512;

pub(crate) struct GenRequest {
    pub model_id: String,
    pub model_path: PathBuf,
    /// 对话消息 (role, content), role 为 system / user / assistant; 套用模型自带的对话模板后送入
    pub messages: Vec<(String, String)>,
    /// 接在模板末尾的助手开头 (Qwen3.5 用空的思考块关掉思考); 没有就留空
    pub prefill: &'static str,
    pub max_tokens: u32,
    pub n_ctx: u32,
    pub threads: i32,
    pub use_gpu: bool,
    pub request_id: u64,
    pub sampling: Sampling,
    /// 内存不宽裕: 加载前先释放语音模型
    pub exclusive: bool,
}

/// 多段同批生成: 每段一组对话消息, 各段互不相干 (整本翻译时每段一个自然段)
#[allow(dead_code)] // 整本翻译还是一段一段送 (bookTranslate.ts); 同批生成先给测速程序用
pub(crate) struct BatchGenRequest {
    pub model_id: String,
    pub model_path: PathBuf,
    pub prompts: Vec<Vec<(String, String)>>,
    pub prefill: &'static str,
    /// 每段最多生成多少 token
    pub max_tokens: u32,
    /// 最多几段同时生成; 有一段写完就接上下一段 (段数多于它时)
    pub parallel: usize,
    pub threads: i32,
    pub use_gpu: bool,
    pub request_id: u64,
    pub sampling: Sampling,
    pub exclusive: bool,
}

/// 同批生成交给调用方的事件, 带段号 (prompts 里的下标)
#[derive(Debug, PartialEq)]
#[allow(dead_code)]
pub(crate) enum BatchPiece<'a> {
    Text(&'a str),
    /// 这一段写完了 (遇到结束符或到了上限); 取消时没写完的段不会收到
    End,
}

#[derive(Clone, Copy)]
pub(crate) struct Sampling {
    pub temperature: f32,
    pub top_p: f32,
    pub top_k: i32,
    pub repeat_penalty: f32,
}

#[derive(Debug, Default)]
pub(crate) struct GenStats {
    pub prompt_tokens: u32,
    /// 提示词里沿用上一条请求、没有重新读入的 token 数
    pub cached_tokens: u32,
    pub tokens: u32,
    /// 模型加载耗时 (已在内存里时为 0)
    pub load_ms: u64,
    /// 读入原文的耗时 (含建上下文)
    pub prompt_ms: u64,
    /// 生成译文的耗时
    pub gen_ms: u64,
    pub gpu: bool,
    pub cancelled: bool,
}

pub(crate) const TOO_LONG_ERROR: &str = "LOCAL_LLM_TOO_LONG";

struct Loaded {
    id: String,
    gpu: bool,
    /// 字段按声明顺序释放: 上下文借用模型, 必须排在模型前面
    session: Option<Session>,
    model: Box<LlamaModel>,
}

/// 留在内存里的上下文与它装着的 token, 供下一条请求沿用相同的开头
struct Session {
    ctx: LlamaContext<'static>,
    n_ctx: u32,
    threads: i32,
    /// 上下文 0 号序列里从位置 0 起依次是哪些 token
    tokens: Vec<LlamaToken>,
    /// 循环层 (Qwen3.5 的线性注意力) 只能整段清掉、不能从中间截断: 读完提示词 (助手开头之前) 时存一份状态,
    /// 下一条请求以这些 token 开头时从这里接着读。纯注意力的模型直接截断, 不存。
    checkpoint: Option<(Vec<LlamaToken>, SeqState)>,
}

/// 文字生成 (这里) 与语音合成 (tts.rs / qtts.rs) 共用的计算位置: 同一时刻只有一方在算
/// (同时跑只会互相抢大核, 两边都慢), 也让「加载自己之前先释放对方」不会与对方的推理交错。
/// 语音优先: 语音用 `lock()`, 排在所有文字生成前面; 文字生成每读完一批、每出一个 token 都看一眼,
/// 有语音在等就把位置让出去, 合成完再接着生成。否则听书的第一段要等一整段回答写完 (K30 实测等了 5 分钟)。
pub(super) static SLOT: ComputeGate = ComputeGate::new();
/// 正在给语音让路的文字生成数: 它们还拿着 ENGINE (模型与上下文留在内存里), 这期间语音加载时的
/// 「先释放文字模型」(unload) 跳过, 否则会一直等那把锁
static PAUSED: AtomicU64 = AtomicU64::new(0);

pub(super) struct ComputeGate {
    state: Mutex<GateState>,
    changed: Condvar,
}

struct GateState {
    busy: bool,
    /// 等着的语音合成数
    speech_waiting: u32,
}

/// 占着计算位置; 释放时叫醒等着的一方
pub(super) struct GateGuard<'a>(&'a ComputeGate);

impl ComputeGate {
    pub(super) const fn new() -> Self {
        Self {
            state: Mutex::new(GateState {
                busy: false,
                speech_waiting: 0,
            }),
            changed: Condvar::new(),
        }
    }

    fn state(&self) -> MutexGuard<'_, GateState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 语音合成占用 (与 Mutex::lock 同形, tts.rs / qtts.rs 照旧 `SLOT.lock().unwrap_or_else(..)`): 先于所有文字生成
    pub(super) fn lock(&self) -> Result<GateGuard<'_>, std::sync::PoisonError<GateGuard<'_>>> {
        let mut st = self.state();
        st.speech_waiting += 1;
        while st.busy {
            st = self.changed.wait(st).unwrap_or_else(|e| e.into_inner());
        }
        st.speech_waiting -= 1;
        st.busy = true;
        Ok(GateGuard(self))
    }

    /// 文字生成占用: 位置空着且没有语音在等才拿到。等待中被取消返回 None
    fn lock_text(&self, cancelled: &dyn Fn() -> bool) -> Option<GateGuard<'_>> {
        let mut st = self.state();
        while st.busy || st.speech_waiting > 0 {
            if cancelled() {
                return None;
            }
            st = self
                .changed
                .wait_timeout(st, std::time::Duration::from_millis(100))
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        st.busy = true;
        Some(GateGuard(self))
    }
}

impl GateGuard<'_> {
    /// 文字生成在两步之间调用: 有语音在等就让出位置, 等语音都合成完再拿回来。
    /// 返回 false = 等的时候被取消了 (位置仍算在自己名下, 由 guard 释放)
    fn yield_to_speech(&self, cancelled: &dyn Fn() -> bool) -> bool {
        let gate = self.0;
        let mut st = gate.state();
        if st.speech_waiting == 0 {
            return true;
        }
        PAUSED.fetch_add(1, Ordering::SeqCst);
        st.busy = false;
        gate.changed.notify_all();
        let mut ok = true;
        while st.busy || st.speech_waiting > 0 {
            if cancelled() {
                ok = false;
                break;
            }
            st = gate
                .changed
                .wait_timeout(st, std::time::Duration::from_millis(100))
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        // 被取消时语音可能正占着: 不抢, 等它放手
        while st.busy {
            st = gate.changed.wait(st).unwrap_or_else(|e| e.into_inner());
        }
        st.busy = true;
        PAUSED.fetch_sub(1, Ordering::SeqCst);
        ok
    }
}

impl Drop for GateGuard<'_> {
    fn drop(&mut self) {
        self.0.state().busy = false;
        self.0.changed.notify_all();
    }
}

static BACKEND: OnceLock<Result<LlamaBackend, String>> = OnceLock::new();
static ENGINE: Mutex<Option<Loaded>> = Mutex::new(None);
/// 已取消的文字请求编号 (只留最近的一些)。按编号逐个取消: 停掉一条回答不能带走还在翻译的另一条
static CANCELLED: Mutex<Vec<u64>> = Mutex::new(Vec::new());
const CANCELLED_KEPT: usize = 64;
/// 应用退出: 所有请求都算取消
static CANCEL_ALL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 文字生成一次只进一条: 让路给语音的那条还拿着 ENGINE, 另一条这时拿到计算位置就会互相等死
static TEXT_TURN: TextTurn = TextTurn {
    taken: Mutex::new(false),
    changed: Condvar::new(),
};

struct TextTurn {
    taken: Mutex<bool>,
    changed: Condvar,
}

struct TurnGuard(&'static TextTurn);

impl TextTurn {
    /// 等待中被取消返回 None
    fn take(&'static self, cancelled: &dyn Fn() -> bool) -> Option<TurnGuard> {
        let mut taken = self.taken.lock().unwrap_or_else(|e| e.into_inner());
        while *taken {
            if cancelled() {
                return None;
            }
            taken = self
                .changed
                .wait_timeout(taken, std::time::Duration::from_millis(100))
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        *taken = true;
        Some(TurnGuard(self))
    }
}

impl Drop for TurnGuard {
    fn drop(&mut self) {
        *self.0.taken.lock().unwrap_or_else(|e| e.into_inner()) = false;
        self.0.changed.notify_all();
    }
}
/// 最近一次用完引擎的时刻 (毫秒, 相对 EPOCH), 0 = 没有加载
static LAST_USED_MS: AtomicU64 = AtomicU64::new(0);
static EPOCH: OnceLock<Instant> = OnceLock::new();

pub(super) fn now_ms() -> u64 {
    EPOCH.get_or_init(Instant::now).elapsed().as_millis() as u64 + 1
}

#[cfg(target_os = "android")]
#[path = "android_libs.rs"]
#[allow(dead_code)]
mod android_libs;

/// Android: 处理器后端是几份按指令集编的动态库 (android_libs.rs), 挑这台手机能用的最新一份。
/// 第一次用本机模型时才加载 (不在应用启动时): 哪一份加载失败都只是试下一份, 全都不行时本机模型报错, 应用照常运行。
#[cfg(target_os = "android")]
fn load_cpu_backend() -> Result<(), String> {
    // 静态链接的构建 (测速程序的单一指令集版本) 已经自带处理器后端
    if unsafe { llama_cpp_sys_2::ggml_backend_reg_count() } > 0 {
        return Ok(());
    }
    for name in android_libs::CPU_VARIANTS {
        let file = std::ffi::CString::new(format!("libggml-cpu-{name}.so"))
            .expect("no NUL in library name");
        // 按库名加载: APK 里的库不解压到目录, 系统按名字在包里找。处理器不支持时 ggml 打分为 0, 返回空
        let reg = unsafe { llama_cpp_sys_2::ggml_backend_load(file.as_ptr()) };
        if !reg.is_null() {
            log::info!("[local_llm] cpu backend: {name}");
            return Ok(());
        }
        log::info!("[local_llm] cpu backend {name}: not usable on this device");
    }
    log::warn!("[local_llm] no cpu backend could be loaded");
    Err("本机模型引擎启动失败: 没有可用的处理器后端".into())
}

pub(super) fn backend() -> Result<&'static LlamaBackend, String> {
    BACKEND
        .get_or_init(|| {
            // llama.cpp 默认把加载日志写到 stderr; 关掉, 失败原因由返回值给出
            llama_cpp_2::send_logs_to_tracing(
                llama_cpp_2::LogOptions::default().with_logs_enabled(false),
            );
            #[cfg(target_os = "android")]
            load_cpu_backend()?;
            LlamaBackend::init().map_err(|e| format!("本机模型引擎启动失败: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// 这个构建能否把计算放到显卡 (macOS Metal / 开了 Vulkan 的构建)
pub(crate) fn gpu_supported() -> bool {
    backend().map(|b| b.supports_gpu_offload()).unwrap_or(false)
}

pub(crate) fn cancel(request_id: u64) {
    let mut ids = CANCELLED.lock().unwrap_or_else(|e| e.into_inner());
    if !ids.contains(&request_id) {
        if ids.len() >= CANCELLED_KEPT {
            ids.remove(0);
        }
        ids.push(request_id);
    }
}

/// 应用退出: 让正在生成的请求尽快停下
pub(crate) fn cancel_all() {
    CANCEL_ALL.store(true, Ordering::SeqCst);
}

fn cancelled(request_id: u64) -> bool {
    CANCEL_ALL.load(Ordering::SeqCst)
        || CANCELLED
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains(&request_id)
}

/// 释放模型 (删除文件前、长时间不用后)。`only` 给出时只释放这个模型。
pub(crate) fn unload(only: Option<&str>) {
    // 有生成正给语音让路 (拿着这把锁等): 不释放, 等它写完 (见 SLOT)
    if PAUSED.load(Ordering::SeqCst) > 0 {
        return;
    }
    if let Ok(mut guard) = ENGINE.lock() {
        if only.is_none_or(|id| guard.as_ref().is_some_and(|l| l.id == id)) {
            *guard = None;
            LAST_USED_MS.store(0, Ordering::SeqCst);
        }
    }
}

/// 空闲超过 idle_ms 就释放模型; 正在使用 (锁被占) 时什么也不做。返回是否仍有模型在内存里。
pub(crate) fn unload_if_idle(idle_ms: u64) -> bool {
    let last = LAST_USED_MS.load(Ordering::SeqCst);
    if last == 0 {
        return false;
    }
    if now_ms().saturating_sub(last) < idle_ms {
        return true;
    }
    match ENGINE.try_lock() {
        Ok(mut guard) => {
            // 等锁期间可能刚用过
            if now_ms().saturating_sub(LAST_USED_MS.load(Ordering::SeqCst)) >= idle_ms {
                *guard = None;
                LAST_USED_MS.store(0, Ordering::SeqCst);
                false
            } else {
                true
            }
        }
        Err(_) => true,
    }
}

fn load(backend: &LlamaBackend, path: &Path, gpu: bool) -> Result<LlamaModel, String> {
    let params = LlamaModelParams::default().with_n_gpu_layers(if gpu { 999 } else { 0 });
    LlamaModel::load_from_file(backend, path, &params).map_err(|e| format!("模型加载失败: {e}"))
}

/// 已完整的 UTF-8 前缀交给 `emit`, 半个字符留到下一段
fn flush_utf8(pending: &mut Vec<u8>, emit: &mut dyn FnMut(&str)) {
    let valid = match std::str::from_utf8(pending) {
        Ok(_) => pending.len(),
        Err(e) => e.valid_up_to(),
    };
    if valid > 0 {
        // valid 之前的字节已验证过
        emit(unsafe { std::str::from_utf8_unchecked(&pending[..valid]) });
        pending.drain(..valid);
    } else if pending.len() > 8 {
        // 不可能是半个字符了: 模型吐了非法字节, 丢掉免得一直卡住
        pending.clear();
    }
}

/// 推理期间把当前线程 (及 llama.cpp 每次解码时从它派生的计算线程) 限定在大核上, 结束时恢复。
/// 不限定时 Android 会把计算线程排到小核上: K30 Pro (4 大 4 小) 上 Hy-MT2 输出 12.6 → 17.2 token/秒。
/// 大核 = 最高频率高于最低一档的核; 没有大小核之分 (或读不到频率) 时什么也不做。
struct BigCores {
    #[cfg(target_os = "android")]
    previous: Option<libc::cpu_set_t>,
}

impl BigCores {
    fn pin() -> Self {
        #[cfg(target_os = "android")]
        unsafe {
            let freq = |i: usize| {
                std::fs::read_to_string(format!(
                    "/sys/devices/system/cpu/cpu{i}/cpufreq/cpuinfo_max_freq"
                ))
                .ok()?
                .trim()
                .parse::<u64>()
                .ok()
            };
            let n = std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1);
            let freqs: Vec<(usize, u64)> = (0..n).filter_map(|i| freq(i).map(|f| (i, f))).collect();
            let min = freqs.iter().map(|f| f.1).min().unwrap_or(0);
            let big: Vec<usize> = freqs.iter().filter(|f| f.1 > min).map(|f| f.0).collect();
            let mut previous: libc::cpu_set_t = std::mem::zeroed();
            let size = std::mem::size_of::<libc::cpu_set_t>();
            if big.is_empty() || libc::sched_getaffinity(0, size, &mut previous) != 0 {
                return Self { previous: None };
            }
            let mut set: libc::cpu_set_t = std::mem::zeroed();
            for &c in &big {
                libc::CPU_SET(c, &mut set);
            }
            let ok = libc::sched_setaffinity(0, size, &set) == 0;
            Self {
                previous: ok.then_some(previous),
            }
        }
        #[cfg(not(target_os = "android"))]
        Self {}
    }
}

impl Drop for BigCores {
    fn drop(&mut self) {
        #[cfg(target_os = "android")]
        if let Some(previous) = self.previous {
            unsafe {
                libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &previous)
            };
        }
    }
}

/// 两串 token 开头相同的长度
fn common_prefix(a: &[LlamaToken], b: &[LlamaToken]) -> usize {
    a.iter().zip(b).take_while(|(x, y)| x == y).count()
}

/// 这条请求要沿用上下文里的多少个 token: 与上下文开头相同的部分, 但至少留一个重新读入 (要它的输出才能接着生成)。
/// 截断不了 (循环层) 时退回断点: 断点要是新提示词的开头才能用, 否则从头读。
fn reusable_prefix(
    cached: &[LlamaToken],
    checkpoint: Option<&[LlamaToken]>,
    tokens: &[LlamaToken],
    can_truncate: bool,
) -> Reuse {
    let keep = common_prefix(cached, tokens).min(tokens.len().saturating_sub(1));
    if keep == cached.len() || can_truncate {
        return Reuse::Truncate(keep);
    }
    match checkpoint {
        Some(cp) if cp.len() <= keep && tokens.starts_with(cp) => Reuse::Checkpoint(cp.len()),
        _ => Reuse::Nothing,
    }
}

#[derive(Debug, PartialEq)]
enum Reuse {
    /// 截到这么长接着用 (等于现有长度时不用截)
    Truncate(usize),
    /// 清掉, 恢复断点 (这么长)
    Checkpoint(usize),
    /// 清掉从头读
    Nothing,
}

/// 加载 (或沿用) 模型; 换模型时先释放旧的
fn ensure_loaded<'g>(
    guard: &'g mut MutexGuard<'static, Option<Loaded>>,
    backend: &LlamaBackend,
    model_id: &str,
    model_path: &Path,
    use_gpu: bool,
    exclusive: bool,
    stats: &mut GenStats,
) -> Result<&'g mut Loaded, String> {
    let want_gpu = use_gpu && backend.supports_gpu_offload();
    if guard
        .as_ref()
        .is_none_or(|l| l.id != model_id || (l.gpu && !want_gpu))
    {
        // 先释放旧模型再加载, 免得两份同时占内存
        **guard = None;
        if exclusive {
            super::tts::unload(None);
            #[cfg(target_os = "android")]
            super::qtts::unload(None);
        }
        let started = Instant::now();
        let (model, gpu) = match load(backend, model_path, want_gpu) {
            Ok(m) => (m, want_gpu),
            // 显存不够等: 退回处理器
            Err(_) if want_gpu => (load(backend, model_path, false)?, false),
            Err(e) => return Err(e),
        };
        stats.load_ms = started.elapsed().as_millis() as u64;
        **guard = Some(Loaded {
            id: model_id.to_string(),
            gpu,
            session: None,
            model: Box::new(model),
        });
    }
    let loaded = guard.as_mut().expect("model loaded above");
    stats.gpu = loaded.gpu;
    Ok(loaded)
}

/// 套上对话模板并分词。返回 token 与「助手开头」(prefill) 从哪里开始。
fn prompt_tokens(
    model: &LlamaModel,
    messages: &[(String, String)],
    prefill: &str,
) -> Result<(Vec<LlamaToken>, usize), String> {
    let vocab = model.vocab();
    let template = model
        .chat_template(None)
        .map_err(|e| format!("模型缺少对话模板: {e}"))?;
    // 混元的模板由我们按 Jinja 原文拼 (内置模板对它是错的, 见 prompt.rs); 其余交给内置模板
    let text = match super::prompt::hunyuan_prompt(template.to_str().unwrap_or_default(), messages)
    {
        Some(text) => text,
        None => {
            let messages = messages
                .iter()
                .map(|(role, content)| {
                    LlamaChatMessage::new(role.clone(), content.clone())
                        .map_err(|e| format!("文本无效: {e}"))
                })
                .collect::<Result<Vec<_>, _>>()?;
            model
                .apply_chat_template(&template, &messages, true)
                .map_err(|e| format!("套用对话模板失败: {e}"))?
        }
    };
    let mut tokens = vocab.tokenize(text.as_bytes(), true, true);
    // 模板自己带了起始符时, 分词器再加一个会重复
    if tokens.len() >= 2 && tokens[0] == vocab.bos() && tokens[1] == vocab.bos() {
        tokens.remove(0);
    }
    let split = tokens.len();
    // 助手开头以特殊符号 (<think>) 起头, 与模板末尾的换行分开切词结果相同
    tokens.extend(vocab.tokenize(prefill.as_bytes(), false, true));
    Ok((tokens, split))
}

fn new_context(
    backend: &LlamaBackend,
    model: &LlamaModel,
    n_ctx: u32,
    n_seq: u32,
    threads: i32,
) -> Result<LlamaContext<'static>, String> {
    let params = LlamaContextParams::default()
        .with_n_ctx(NonZeroU32::new(n_ctx))
        .with_n_batch(N_BATCH as u32)
        .with_n_seq_max(n_seq)
        .with_n_threads(threads)
        .with_n_threads_batch(threads);
    let ctx = model
        .new_context(backend, params)
        .map_err(|e| format!("创建上下文失败（内存不足？）: {e}"))?;
    // 上下文只经 C 指针用到模型, 不持有 Rust 引用 (PhantomData)。模型装在 Box 里不会移动,
    // 且所有上下文都在模型之前释放 (Loaded 的字段顺序; 同批生成的上下文是局部变量), 所以可以放宽生命周期。
    Ok(unsafe { std::mem::transmute::<LlamaContext<'_>, LlamaContext<'static>>(ctx) })
}

fn sampler(model: &LlamaModel, s: Sampling, seed: u32) -> LlamaSampler {
    LlamaSampler::chain_simple([
        LlamaSampler::penalties(model.n_vocab(), 64, s.repeat_penalty, 0.0, 0.0),
        LlamaSampler::top_k(s.top_k),
        LlamaSampler::top_p(s.top_p, 1),
        LlamaSampler::temp(s.temperature),
        LlamaSampler::dist(seed),
    ])
}

/// 把 `tokens` 依次读进 0 号序列 (接在 session.tokens 后面), 最后一个要输出 (`want_logits`) 时标上。
/// 返回 false = 中途取消; 已读入的部分记在 session.tokens 里。
fn feed(
    session: &mut Session,
    tokens: &[LlamaToken],
    want_logits: bool,
    request_id: u64,
    slot: &GateGuard,
) -> Result<bool, String> {
    let mut batch = LlamaBatch::new(N_BATCH, 1);
    for (n, chunk) in tokens.chunks(N_BATCH).enumerate() {
        if !slot.yield_to_speech(&|| cancelled(request_id)) || cancelled(request_id) {
            return Ok(false);
        }
        batch.clear();
        let last_chunk = (n + 1) * N_BATCH >= tokens.len();
        for (i, token) in chunk.iter().enumerate() {
            let pos = session.tokens.len() as i32 + i as i32;
            batch
                .add(
                    *token,
                    pos,
                    &[0],
                    want_logits && last_chunk && i + 1 == chunk.len(),
                )
                .map_err(|e| format!("送入文本失败: {e}"))?;
        }
        session
            .ctx
            .decode(&mut batch)
            .map_err(|e| format!("推理失败: {e}"))?;
        session.tokens.extend_from_slice(chunk);
    }
    Ok(true)
}

/// 生成一段回复, 文本逐段交给 `on_piece`。闪退标记要在加载之前就立好, 由调用方负责。
pub(crate) fn generate(
    req: &GenRequest,
    on_piece: &mut dyn FnMut(&str),
) -> Result<GenStats, String> {
    let backend = backend()?;
    let mut stats = GenStats::default();
    let Some(_turn) = TEXT_TURN.take(&|| cancelled(req.request_id)) else {
        stats.cancelled = true;
        return Ok(stats);
    };
    let Some(slot) = SLOT.lock_text(&|| cancelled(req.request_id)) else {
        stats.cancelled = true;
        return Ok(stats);
    };
    let mut guard = ENGINE
        .lock()
        .map_err(|_| "本机模型引擎锁已损坏".to_string())?;
    if cancelled(req.request_id) {
        stats.cancelled = true;
        return Ok(stats);
    }
    let _cores = BigCores::pin();
    let loaded = ensure_loaded(
        &mut guard,
        backend,
        &req.model_id,
        &req.model_path,
        req.use_gpu,
        req.exclusive,
        &mut stats,
    )?;
    let model: &LlamaModel = &loaded.model;
    let (tokens, split) = prompt_tokens(model, &req.messages, req.prefill)?;
    let n_ctx = req.n_ctx.min(model.n_ctx_train()).max(256);
    let n_prompt = tokens.len() as u32;
    stats.prompt_tokens = n_prompt;
    if n_prompt + 16 > n_ctx {
        return Err(TOO_LONG_ERROR.into());
    }
    let max_new = req.max_tokens.min(n_ctx - n_prompt);

    let started = Instant::now();
    // 上下文出错后状态不可信: 先拿出来, 成功或取消才放回去
    let mut session = match loaded
        .session
        .take()
        .filter(|s| s.n_ctx == n_ctx && s.threads == req.threads)
    {
        Some(s) => s,
        None => Session {
            ctx: new_context(backend, model, n_ctx, 1, req.threads)?,
            n_ctx,
            threads: req.threads,
            tokens: Vec::new(),
            checkpoint: None,
        },
    };
    let recurrent = model.is_recurrent() || model.is_hybrid();
    let reuse = reusable_prefix(
        &session.tokens,
        session.checkpoint.as_ref().map(|c| c.0.as_slice()),
        &tokens,
        !recurrent,
    );
    let truncated = match reuse {
        Reuse::Truncate(keep) if keep == session.tokens.len() => true,
        Reuse::Truncate(keep) => session
            .ctx
            .clear_kv_cache_seq(Some(0), Some(keep as u32), None)
            .unwrap_or(false),
        _ => false,
    };
    if !truncated {
        session.ctx.clear_kv_cache();
        session.tokens.clear();
        if let (Reuse::Checkpoint(len), Some((cp_tokens, state))) = (&reuse, &session.checkpoint) {
            if session.ctx.state_seq_set(state, 0).is_ok() {
                session.tokens.extend_from_slice(&cp_tokens[..*len]);
            } else {
                session.ctx.clear_kv_cache();
            }
        }
    } else if let Reuse::Truncate(keep) = reuse {
        session.tokens.truncate(keep);
    }
    stats.cached_tokens = session.tokens.len() as u32;

    // 先读到助手开头之前 (循环层的模型在这里存断点), 再读助手开头
    let mut complete = true;
    let from = session.tokens.len();
    if from < split {
        complete = feed(
            &mut session,
            &tokens[from..split],
            split == tokens.len(),
            req.request_id,
            &slot,
        )?;
        if complete && recurrent {
            session.checkpoint = session
                .ctx
                .state_seq_get(0, LlamaStateSeqFlags::empty())
                .ok()
                .map(|s| (tokens[..split].to_vec(), s));
        }
    }
    let from = session.tokens.len();
    if complete && from < tokens.len() {
        complete = feed(&mut session, &tokens[from..], true, req.request_id, &slot)?;
    }
    stats.prompt_ms = started.elapsed().as_millis() as u64;
    if !complete {
        stats.cancelled = true;
        loaded.session = Some(session);
        LAST_USED_MS.store(now_ms(), Ordering::SeqCst);
        return Ok(stats);
    }

    let vocab = model.vocab();
    let mut sampler = sampler(model, req.sampling, req.request_id as u32);
    let started = Instant::now();
    let mut pending: Vec<u8> = Vec::new();
    let mut batch = LlamaBatch::new(1, 1);
    while stats.tokens < max_new {
        if !slot.yield_to_speech(&|| cancelled(req.request_id)) || cancelled(req.request_id) {
            stats.cancelled = true;
            break;
        }
        // -1: 上一次解码的最后一个输出
        let token = sampler.sample(&session.ctx, -1);
        if vocab.is_eog(token) {
            break;
        }
        stats.tokens += 1;
        pending.extend_from_slice(&vocab.token_to_piece(token, false, None));
        flush_utf8(&mut pending, on_piece);
        batch.clear();
        batch
            .add(token, session.tokens.len() as i32, &[0], true)
            .map_err(|e| format!("推理失败: {e}"))?;
        session
            .ctx
            .decode(&mut batch)
            .map_err(|e| format!("推理失败: {e}"))?;
        session.tokens.push(token);
    }
    stats.gen_ms = started.elapsed().as_millis() as u64;
    loaded.session = Some(session);
    LAST_USED_MS.store(now_ms(), Ordering::SeqCst);
    Ok(stats)
}

/// 同批生成里的一段
#[allow(dead_code)]
struct Slot {
    /// prompts 里的下标
    index: usize,
    sampler: LlamaSampler,
    /// 下一个要读入的位置
    pos: i32,
    /// 已生成的 token 数
    generated: u32,
    pending: Vec<u8>,
    /// 上一步采样得到、还没读入的 token
    next: Option<LlamaToken>,
    /// 这一步的输出在批里的下标
    logits_at: i32,
}

/// 多段同批生成: 最多 `parallel` 段一起解码, 一段写完就把下一段的提示词读进它的位置。
/// 文本按段号交给 `on_piece`; 不沿用单条请求留下的上下文 (先释放它, 免得两份上下文同时占内存)。
#[allow(dead_code)]
pub(crate) fn generate_batch(
    req: &BatchGenRequest,
    on_piece: &mut dyn FnMut(usize, BatchPiece),
) -> Result<GenStats, String> {
    let backend = backend()?;
    let mut stats = GenStats::default();
    let Some(_turn) = TEXT_TURN.take(&|| cancelled(req.request_id)) else {
        stats.cancelled = true;
        return Ok(stats);
    };
    let Some(slot) = SLOT.lock_text(&|| cancelled(req.request_id)) else {
        stats.cancelled = true;
        return Ok(stats);
    };
    let mut guard = ENGINE
        .lock()
        .map_err(|_| "本机模型引擎锁已损坏".to_string())?;
    if cancelled(req.request_id) || req.prompts.is_empty() {
        stats.cancelled = cancelled(req.request_id);
        return Ok(stats);
    }
    let _cores = BigCores::pin();
    let loaded = ensure_loaded(
        &mut guard,
        backend,
        &req.model_id,
        &req.model_path,
        req.use_gpu,
        req.exclusive,
        &mut stats,
    )?;
    loaded.session = None;
    let model: &LlamaModel = &loaded.model;
    let vocab = model.vocab();
    let prompts = req
        .prompts
        .iter()
        .map(|m| prompt_tokens(model, m, req.prefill).map(|t| t.0))
        .collect::<Result<Vec<_>, _>>()?;
    let parallel = req.parallel.clamp(1, prompts.len());
    // 每段占上下文里固定的一份 (llama.cpp 按序列平分上下文): 装得下最长的提示词与生成上限
    let longest = prompts.iter().map(Vec::len).max().unwrap_or(0) as u32;
    let per_seq = (longest + req.max_tokens + 16).div_ceil(256) * 256;
    if per_seq > model.n_ctx_train() {
        return Err(TOO_LONG_ERROR.into());
    }
    stats.prompt_tokens = prompts.iter().map(|p| p.len() as u32).sum();

    let started = Instant::now();
    let mut ctx = new_context(
        backend,
        model,
        per_seq * parallel as u32,
        parallel as u32,
        req.threads,
    )?;
    let mut batch = LlamaBatch::new(N_BATCH.max(parallel), 1);
    let mut slots: Vec<Option<Slot>> = (0..parallel).map(|_| None).collect();
    let mut queue = 0..prompts.len();
    let mut gen_started: Option<Instant> = None;
    let emit = |slot: &mut Slot, on_piece: &mut dyn FnMut(usize, BatchPiece)| {
        let index = slot.index;
        flush_utf8(&mut slot.pending, &mut |s| {
            on_piece(index, BatchPiece::Text(s))
        });
    };
    loop {
        if !slot.yield_to_speech(&|| cancelled(req.request_id)) || cancelled(req.request_id) {
            stats.cancelled = true;
            break;
        }
        // 空出来的位置接上下一段, 先把它们的提示词读进去 (几段凑在一批里读); (序列, 已读到第几个)
        let mut reading: Vec<(usize, usize)> = Vec::new();
        for (seq, slot) in slots.iter_mut().enumerate() {
            if slot.is_none() {
                if let Some(index) = queue.next() {
                    ctx.clear_kv_cache_seq(Some(seq as u32), None, None)
                        .map_err(|e| format!("推理失败: {e}"))?;
                    let sampler = sampler(
                        model,
                        req.sampling,
                        (req.request_id as u32).wrapping_add(index as u32),
                    );
                    *slot = Some(Slot {
                        index,
                        sampler,
                        pos: 0,
                        generated: 0,
                        pending: Vec::new(),
                        next: None,
                        logits_at: -1,
                    });
                    reading.push((seq, 0));
                }
            }
        }
        while !reading.is_empty()
            && slot.yield_to_speech(&|| cancelled(req.request_id))
            && !cancelled(req.request_id)
        {
            batch.clear();
            for (seq, done) in reading.iter_mut() {
                let room = N_BATCH - batch.n_tokens() as usize;
                if room == 0 {
                    break;
                }
                let slot = slots[*seq].as_mut().expect("slot being read");
                let tokens = &prompts[slot.index];
                let end = tokens.len().min(*done + room);
                for p in *done..end {
                    let last = p + 1 == tokens.len();
                    if last {
                        slot.logits_at = batch.n_tokens();
                    }
                    batch
                        .add(tokens[p], p as i32, &[*seq as i32], last)
                        .map_err(|e| format!("送入文本失败: {e}"))?;
                }
                *done = end;
                slot.pos = end as i32;
            }
            ctx.decode(&mut batch)
                .map_err(|e| format!("推理失败: {e}"))?;
            // 提示词读完的段采样出第一个 token
            reading.retain(|&(seq, done)| {
                let slot = slots[seq].as_mut().expect("slot being read");
                if done < prompts[slot.index].len() {
                    return true;
                }
                slot.next = Some(slot.sampler.sample(&ctx, slot.logits_at));
                false
            });
        }
        if slots.iter().all(Option::is_none) {
            break;
        }
        // 刚采样出的 token: 结束符或到上限就收尾, 否则吐出并放进这一步的批里
        gen_started.get_or_insert_with(Instant::now);
        batch.clear();
        for (seq, entry) in slots.iter_mut().enumerate() {
            let Some(slot) = entry.as_mut() else { continue };
            let Some(token) = slot.next.take() else {
                continue;
            };
            if vocab.is_eog(token) || slot.generated >= req.max_tokens {
                emit(slot, on_piece);
                on_piece(slot.index, BatchPiece::End);
                *entry = None;
                continue;
            }
            slot.generated += 1;
            stats.tokens += 1;
            slot.pending
                .extend_from_slice(&vocab.token_to_piece(token, false, None));
            emit(slot, on_piece);
            slot.logits_at = batch.n_tokens();
            batch
                .add(token, slot.pos, &[seq as i32], true)
                .map_err(|e| format!("推理失败: {e}"))?;
            slot.pos += 1;
        }
        if batch.n_tokens() == 0 {
            continue;
        }
        ctx.decode(&mut batch)
            .map_err(|e| format!("推理失败: {e}"))?;
        for slot in slots.iter_mut().flatten() {
            if slot.logits_at >= 0 && slot.next.is_none() {
                slot.next = Some(slot.sampler.sample(&ctx, slot.logits_at));
            }
        }
    }
    let now = Instant::now();
    let gen_from = gen_started.unwrap_or(now);
    stats.prompt_ms = gen_from.duration_since(started).as_millis() as u64;
    stats.gen_ms = now.duration_since(gen_from).as_millis() as u64;
    drop(ctx);
    LAST_USED_MS.store(now_ms(), Ordering::SeqCst);
    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_pieces_are_only_emitted_whole() {
        let mut out = String::new();
        let mut pending = Vec::new();
        let bytes = "译文 ok".as_bytes();
        for b in bytes {
            pending.push(*b);
            flush_utf8(&mut pending, &mut |s| out.push_str(s));
        }
        assert_eq!(out, "译文 ok");
        assert!(pending.is_empty());
        // 非法字节不会一直占着缓冲
        let mut pending = vec![0xff; 9];
        flush_utf8(&mut pending, &mut |_| panic!("nothing valid to emit"));
        assert!(pending.is_empty());
    }

    #[test]
    fn cancelling_one_request_leaves_the_others() {
        cancel(41);
        assert!(cancelled(41) && !cancelled(40) && !cancelled(42));
        for id in 100..100 + CANCELLED_KEPT as u64 {
            cancel(id);
        }
        assert!(!cancelled(41), "只留最近的一些");
    }

    #[test]
    fn a_second_text_request_waits_for_the_first_to_finish() {
        use std::time::Duration;
        let turn: &'static TextTurn = Box::leak(Box::new(TextTurn {
            taken: Mutex::new(false),
            changed: Condvar::new(),
        }));
        let first = turn.take(&|| false).expect("free");
        assert!(turn.take(&|| true).is_none(), "等待中取消");
        let waiter = std::thread::spawn(move || turn.take(&|| false).is_some());
        std::thread::sleep(Duration::from_millis(30));
        assert!(!waiter.is_finished());
        drop(first);
        assert!(waiter.join().unwrap());
    }

    #[test]
    fn speech_runs_before_waiting_text_and_text_yields_between_tokens() {
        use std::sync::mpsc;
        use std::time::Duration;
        let gate: &'static ComputeGate = Box::leak(Box::new(ComputeGate::new()));
        let (tx, rx) = mpsc::channel::<&'static str>();
        let wait_for = |n: u32| {
            while gate.state().speech_waiting != n {
                std::thread::sleep(Duration::from_millis(1));
            }
        };
        // 一段回答正在生成
        let text = gate.lock_text(&|| false).expect("free gate");
        assert!(
            text.yield_to_speech(&|| false),
            "nothing waiting: keep going"
        );
        // 朗读来了, 另一条文字请求也来了
        let speech = {
            let tx = tx.clone();
            std::thread::spawn(move || {
                let _g = gate.lock().unwrap_or_else(|e| e.into_inner());
                tx.send("speech").unwrap();
                std::thread::sleep(Duration::from_millis(30));
                tx.send("speech done").unwrap();
            })
        };
        wait_for(1);
        let other_text = {
            let tx = tx.clone();
            std::thread::spawn(move || {
                let _g = gate.lock_text(&|| false).expect("not cancelled");
                tx.send("other text").unwrap();
            })
        };
        std::thread::sleep(Duration::from_millis(20));
        // 语音没让路之前谁也拿不到
        assert!(rx.try_recv().is_err());
        tx.send("token 1").unwrap();
        assert!(text.yield_to_speech(&|| false));
        tx.send("token 2").unwrap();
        drop(text);
        speech.join().unwrap();
        other_text.join().unwrap();
        drop(tx);
        let order: Vec<_> = rx.iter().collect();
        let at = |e| order.iter().position(|x| *x == e).unwrap();
        assert_eq!(
            &order[..3],
            &["token 1", "speech", "speech done"],
            "{order:?}"
        );
        // 语音合成完, 文字才接着算 (让路的回答与排队的请求之间不分先后)
        assert!(
            at("token 2") > at("speech done") && at("other text") > at("speech done"),
            "{order:?}"
        );
    }

    #[test]
    fn waiting_text_gives_up_when_cancelled() {
        let gate = ComputeGate::new();
        let _speech = gate.lock().unwrap_or_else(|e| e.into_inner());
        assert!(gate.lock_text(&|| true).is_none());
    }

    fn toks(ids: &[i32]) -> Vec<LlamaToken> {
        ids.iter().map(|&i| LlamaToken(i)).collect()
    }

    #[test]
    fn follow_up_questions_reuse_the_shared_opening() {
        let cached = toks(&[1, 2, 3, 4, 5, 6]);
        // 追问: 前一问整个在开头, 后面接着回答与新问题; 纯注意力的模型截到分歧处
        assert_eq!(
            reusable_prefix(&cached, None, &toks(&[1, 2, 3, 4, 9, 9]), true),
            Reuse::Truncate(4)
        );
        // 上下文整个是新提示词的开头: 直接接着读, 循环层也行
        assert_eq!(
            reusable_prefix(&cached, None, &toks(&[1, 2, 3, 4, 5, 6, 7]), false),
            Reuse::Truncate(6)
        );
        // 同一个提示词再问一遍 (重新回答): 至少重读最后一个
        assert_eq!(
            reusable_prefix(&cached, None, &toks(&[1, 2, 3, 4, 5, 6]), true),
            Reuse::Truncate(5)
        );
        // 循环层截不了: 断点是新提示词的开头就用断点
        let cp = toks(&[1, 2, 3]);
        assert_eq!(
            reusable_prefix(&cached, Some(&cp), &toks(&[1, 2, 3, 4, 9]), false),
            Reuse::Checkpoint(3)
        );
        // 断点比相同的部分长 (分歧在断点之前), 或不是开头: 从头读
        assert_eq!(
            reusable_prefix(&cached, Some(&cp), &toks(&[1, 2, 8]), false),
            Reuse::Nothing
        );
        assert_eq!(
            reusable_prefix(&cached, Some(&cp), &toks(&[7, 2, 3, 4]), false),
            Reuse::Nothing
        );
        assert_eq!(
            reusable_prefix(&cached, None, &toks(&[1, 2, 9]), false),
            Reuse::Nothing
        );
        // 空上下文
        assert_eq!(
            reusable_prefix(&[], None, &toks(&[1, 2]), false),
            Reuse::Truncate(0)
        );
    }

    fn request(path: &Path, messages: Vec<(String, String)>, id: u64, gpu: bool) -> GenRequest {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get() / 2)
            .unwrap_or(2)
            .clamp(1, 8) as i32;
        GenRequest {
            model_id: "test".into(),
            model_path: path.to_path_buf(),
            messages,
            prefill: "",
            max_tokens: 400,
            n_ctx: 4096,
            threads,
            use_gpu: gpu,
            request_id: id,
            // 只取最可能的那个: 沿用与重读的结果才能逐字比较
            sampling: Sampling {
                temperature: 0.0,
                top_p: 1.0,
                top_k: 1,
                repeat_penalty: 1.0,
            },
            exclusive: false,
        }
    }

    const EN: &str = "Translate the following segment into Chinese, without additional explanation.\n\nI went down yesterday to the Piraeus with Glaucon the son of Ariston, that I might offer up my prayers to the goddess.";
    const ZH: &str = "把下面的文本翻译成英文，不要额外解释。\n\n满纸荒唐言，一把辛酸泪。都云作者痴，谁解其中味？";
    const ZH2: &str = "把下面的文本翻译成英文，不要额外解释。\n\n春眠不觉晓，处处闻啼鸟。夜来风雨声，花落知多少。";

    fn is_zh(s: &str) -> bool {
        s.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c))
    }

    /// 真实模型: LOCAL_LLM_TEST_MODEL=<gguf 路径> cargo test local_llm::engine::tests::translates -- --ignored --nocapture
    #[test]
    #[ignore]
    fn translates_with_a_real_model() {
        let path =
            PathBuf::from(std::env::var("LOCAL_LLM_TEST_MODEL").expect("LOCAL_LLM_TEST_MODEL"));
        let gpu = gpu_supported();
        let run = |prompt: &str, id: u64| {
            let mut out = String::new();
            let stats = generate(
                &request(&path, vec![("user".into(), prompt.into())], id, gpu),
                &mut |s| out.push_str(s),
            )
            .expect("generate");
            println!("{stats:?}\n{out}\n");
            (out, stats)
        };
        let (zh, first) = run(EN, 100);
        assert!(is_zh(&zh), "expected Chinese: {zh}");
        assert!(first.load_ms > 0 && first.tokens > 5 && first.cached_tokens == 0);
        let (en, second) = run(ZH, 101);
        assert!(
            en.chars().filter(|c| c.is_ascii_alphabetic()).count() > 20,
            "expected English: {en}"
        );
        assert_eq!(second.load_ms, 0, "model stays loaded between requests");
        // 同样的指令开头: 第三段沿用第二段读过的开头, 结果与单独翻译时一致 (温度低, 种子相同)
        let (third, stats) = run(ZH2, 102);
        assert!(
            stats.cached_tokens > 5,
            "shared instruction is reused: {stats:?}"
        );
        unload(None);
        let (fresh, cold) = run(ZH2, 102);
        assert_eq!(cold.cached_tokens, 0);
        assert_eq!(
            third, fresh,
            "reusing the cache must not change the output:\n{third}\n{fresh}"
        );
        // 上下文装不下时报明确的错
        let long = "word ".repeat(6000);
        let err = generate(
            &request(&path, vec![("user".into(), long)], 103, gpu),
            &mut |_| {},
        )
        .unwrap_err();
        assert_eq!(err, TOO_LONG_ERROR);
        // 同批生成: 每段收到自己的译文和结束, 与单条生成的结果一致
        let prompts: Vec<Vec<(String, String)>> = [EN, ZH, ZH2]
            .iter()
            .map(|p| vec![("user".to_string(), p.to_string())])
            .collect();
        let mut outs = vec![String::new(); 3];
        let mut ends = vec![0; 3];
        let stats = generate_batch(
            &BatchGenRequest {
                model_id: "test".into(),
                model_path: path.clone(),
                prompts,
                prefill: "",
                max_tokens: 400,
                parallel: 2,
                threads: request(&path, vec![], 0, gpu).threads,
                use_gpu: gpu,
                request_id: 104,
                sampling: Sampling {
                    temperature: 0.0,
                    top_p: 1.0,
                    top_k: 1,
                    repeat_penalty: 1.0,
                },
                exclusive: false,
            },
            &mut |i, piece| match piece {
                BatchPiece::Text(s) => outs[i].push_str(s),
                BatchPiece::End => ends[i] += 1,
            },
        )
        .expect("batch");
        println!("{stats:?}\n{outs:?}");
        assert_eq!(ends, vec![1, 1, 1]);
        assert!(
            is_zh(&outs[0]) && !is_zh(&outs[1]) && !is_zh(&outs[2]),
            "{outs:?}"
        );
        unload(None);
    }
}
