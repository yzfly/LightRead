//! 本机语音引擎库 (Qwen3-TTS 0.6B): Android 的 libqtts.so、Windows x64 的 qtts.dll、Apple 芯片 Mac 的 libqtts.dylib。打了补丁的 llama.cpp 加手写的
//! 计算程序 (ARM 的 NEON / x86 的 AVX2), 一段文字由库自己拆成几组句子同步生成 (各组共用一次权重读取),
//! 按原顺序拼好返回 24 kHz 单声道 PCM。库由 scripts/build-qtts-android.mjs / build-qtts-desktop.mjs 编出;
//! 电脑随安装包分发, Android 不进 APK (2026-12-12 用户要求安装包要小), 作为语音模型的一个文件随模型下载 (mod.rs 的 QTTS_ANDROID_ENGINE)。
//! 接口见库里的 qtts.h。运行时加载而不是构建时链接: 没有这个库或加载失败时, 本机语音只是「不可用」, 应用照常启动。
//! 所有函数都是阻塞的, 由 mod.rs 放到独立线程执行; 取消编号与 tts.rs 共用 (前端编号全局递增)。

use super::device::QttsSupport;
use super::tts::TtsStats;
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;

#[cfg(windows)]
const LIBRARY: &str = "qtts.dll";
#[cfg(target_os = "macos")]
const LIBRARY: &str = "libqtts.dylib";
#[cfg(not(any(windows, target_os = "macos")))]
const LIBRARY: &str = "libqtts.so";
/// 库输出的采样率 (qtts.h)
const SAMPLE_RATE: u32 = 24_000;
/// 固定种子: 各段之间音色与语气更一致 (与 tts.rs 相同)
const SEED: u32 = 7;

#[repr(C)]
struct Params {
    n_threads: i32,
    max_streams: i32,
}

#[repr(C)]
#[derive(Default)]
struct Stats {
    frames: i32,
    streams: i32,
    prompt_ms: i64,
    gen_ms: i64,
    vocoder_ms: i64,
    audio_ms: i64,
}

type CancelFn = extern "C" fn(*mut c_void) -> i32;

/// qtts.h 的函数表
struct Api {
    cpu_supported: unsafe extern "C" fn() -> i32,
    load: unsafe extern "C" fn(*const c_char, *const c_char, *const Params) -> *mut c_void,
    last_load_error: unsafe extern "C" fn() -> *const c_char,
    set_speaker_embedding: unsafe extern "C" fn(*mut c_void, *const f32, usize) -> i32,
    #[allow(clippy::type_complexity)]
    speak: unsafe extern "C" fn(
        *mut c_void,
        *const c_char,
        *const c_char,
        u32,
        Option<CancelFn>,
        *mut c_void,
        *mut *mut i16,
        *mut usize,
        *mut Stats,
    ) -> i32,
    last_error: unsafe extern "C" fn(*mut c_void) -> *const c_char,
    free_pcm: unsafe extern "C" fn(*mut i16),
    free: unsafe extern "C" fn(*mut c_void),
}

unsafe fn symbol<T: Copy>(lib: &libloading::Library, name: &CStr) -> Result<T, String> {
    lib.get::<T>(name.to_bytes_with_nul())
        .map(|s| *s)
        .map_err(|_| format!("{LIBRARY} 缺少 {}", name.to_string_lossy()))
}

/// Android 上库随语音模型下载到的目录 (mod.rs 知道数据目录后设置)
static ENGINE_DIR: OnceLock<PathBuf> = OnceLock::new();

pub(crate) fn set_engine_dir(dir: PathBuf) {
    let _ = ENGINE_DIR.set(dir);
}

/// 去哪里找库: Android 在语音模型的目录里 (随模型下载); Windows 安装在程序旁边 (安装包的 resources 映射到安装目录);
/// Mac 在 .app 的 Contents/Frameworks (Contents/MacOS/<程序> 的上一级)。程序旁边也找, 方便开发时直接放一份。
fn library_paths() -> Vec<PathBuf> {
    if cfg!(target_os = "android") {
        return ENGINE_DIR
            .get()
            .map(|dir| dir.join(LIBRARY))
            .into_iter()
            .collect();
    }
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));
    exe_dir
        .into_iter()
        .flat_map(|d| [d.join(LIBRARY), d.join("../Frameworks").join(LIBRARY)])
        .collect()
}

/// 加载库 (成功后不再重试, 库从不卸载; 失败不记住: Android 上库下载完就能用, 不必重启应用)
fn api() -> Result<&'static Api, String> {
    static API: OnceLock<Api> = OnceLock::new();
    static LOADING: Mutex<()> = Mutex::new(());
    if let Some(api) = API.get() {
        return Ok(api);
    }
    let _guard = LOADING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(api) = API.get() {
        return Ok(api);
    }
    let api = load_api()?;
    Ok(API.get_or_init(|| api))
}

fn load_api() -> Result<Api, String> {
    unsafe {
        let mut detail = String::from("library path unknown");
        let lib =
            library_paths()
                .into_iter()
                .find_map(|path| match libloading::Library::new(&path) {
                    Ok(lib) => Some(lib),
                    Err(e) => {
                        detail = e.to_string();
                        None
                    }
                });
        let Some(lib) = lib else {
            static WARNED: std::sync::atomic::AtomicBool =
                std::sync::atomic::AtomicBool::new(false);
            if !WARNED.swap(true, Ordering::Relaxed) {
                log::warn!("[local_llm] {LIBRARY} not loaded: {detail}");
            }
            return Err(format!("本机语音引擎没有装好: {detail}"));
        };
        // 库从不卸载: 函数指针要一直有效
        let lib: &'static libloading::Library = Box::leak(Box::new(lib));
        Ok(Api {
            cpu_supported: symbol(lib, c"qtts_cpu_supported")?,
            load: symbol(lib, c"qtts_load")?,
            last_load_error: symbol(lib, c"qtts_last_load_error")?,
            set_speaker_embedding: symbol(lib, c"qtts_set_speaker_embedding")?,
            speak: symbol(lib, c"qtts_speak")?,
            last_error: symbol(lib, c"qtts_last_error")?,
            free_pcm: symbol(lib, c"qtts_free_pcm")?,
            free: symbol(lib, c"qtts_free")?,
        })
    }
}

/// 这台设备能不能用: 库在不在、处理器有没有快速计算程序要的指令 (ARM: 点积与半精度浮点; x86: AVX2 + FMA + F16C)。
/// Android 上库还没下载时按处理器判断 (与库里的 qtts_cpu_supported 同一组 hwcap): 带得动就提供模型, 库随模型下载。
pub(crate) fn support() -> QttsSupport {
    match api() {
        #[cfg(target_os = "android")]
        Err(_) => {
            const NEED: libc::c_ulong = (1 << 9) | (1 << 10) | (1 << 20); // fphp, asimdhp, asimddp
            if unsafe { libc::getauxval(libc::AT_HWCAP) } & NEED == NEED {
                QttsSupport::Ready
            } else {
                QttsSupport::SlowCpu
            }
        }
        #[cfg(not(target_os = "android"))]
        Err(_) => QttsSupport::Missing,
        Ok(api) if unsafe { (api.cpu_supported)() } == 1 => QttsSupport::Ready,
        Ok(_) => QttsSupport::SlowCpu,
    }
}

fn c_message(p: *const c_char, fallback: &str) -> String {
    if p.is_null() {
        return fallback.into();
    }
    let s = unsafe { CStr::from_ptr(p) }
        .to_string_lossy()
        .trim()
        .to_string();
    if s.is_empty() {
        fallback.into()
    } else {
        s
    }
}

struct Loaded {
    id: String,
    ctx: *mut c_void,
    /// 模型里现在放着哪个音色
    voice: Option<String>,
}

// 指针只在持有 ENGINE 锁时使用
unsafe impl Send for Loaded {}

impl Drop for Loaded {
    fn drop(&mut self) {
        if let Ok(api) = api() {
            unsafe { (api.free)(self.ctx) };
        }
    }
}

static ENGINE: Mutex<Option<Loaded>> = Mutex::new(None);
static LAST_USED_MS: AtomicU64 = AtomicU64::new(0);

pub(crate) fn unload(only: Option<&str>) {
    if let Ok(mut guard) = ENGINE.lock() {
        if only.is_none_or(|id| guard.as_ref().is_some_and(|l| l.id == id)) {
            *guard = None;
            LAST_USED_MS.store(0, Ordering::SeqCst);
        }
    }
}

/// 空闲超过 idle_ms 就释放; 正在使用时什么也不做。返回是否仍有模型在内存里。
pub(crate) fn unload_if_idle(idle_ms: u64) -> bool {
    let last = LAST_USED_MS.load(Ordering::SeqCst);
    if last == 0 {
        return false;
    }
    if super::engine::now_ms().saturating_sub(last) < idle_ms {
        return true;
    }
    match ENGINE.try_lock() {
        Ok(mut guard) => {
            if super::engine::now_ms().saturating_sub(LAST_USED_MS.load(Ordering::SeqCst))
                >= idle_ms
            {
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

pub(crate) struct QttsRequest {
    pub model_id: String,
    pub model_path: PathBuf,
    pub mmproj_path: PathBuf,
    /// 音色的名字 (换了才重新设置) 与它的说话人向量 (长度是模型的输入宽度)
    pub voice: String,
    pub speaker: Vec<f32>,
    pub text: String,
    pub lang: String,
    pub threads: i32,
    pub max_streams: i32,
    pub request_id: u64,
    /// 加载前先释放翻译 / 对话模型 (手机与不足 12GB 的电脑)
    pub exclusive: bool,
}

/// 库每帧问一次要不要停: user 指向这次请求的编号
extern "C" fn should_cancel(user: *mut c_void) -> i32 {
    let id = unsafe { *(user as *const u64) };
    super::tts::cancelled(id) as i32
}

fn c_path(path: &Path) -> Result<CString, String> {
    CString::new(path.to_string_lossy().as_bytes()).map_err(|_| "路径无效".to_string())
}

/// 合成一段文字, 返回 16-bit 单声道 WAV。gen_ms 是 qtts_speak 的整段用时 (读入文字、逐帧生成与声码器)。
pub(crate) fn synthesize(req: &QttsRequest) -> Result<(Vec<u8>, TtsStats), String> {
    let api = api()?;
    let _slot = super::engine::SLOT
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut guard = ENGINE
        .lock()
        .map_err(|_| "本机语音引擎锁已损坏".to_string())?;
    let mut stats = TtsStats {
        frames: 0,
        load_ms: 0,
        gen_ms: 0,
        audio_ms: 0,
        gpu: false,
        cancelled: false,
        streams: 0,
    };
    if super::tts::cancelled(req.request_id) {
        stats.cancelled = true;
        return Ok((Vec::new(), stats));
    }
    let text = req.text.trim();
    if text.is_empty() {
        return Err("没有可朗读的文字".into());
    }

    if guard.as_ref().is_none_or(|l| l.id != req.model_id) {
        *guard = None;
        if req.exclusive {
            super::engine::unload(None);
            super::tts::unload(None);
        }
        let started = Instant::now();
        let model = c_path(&req.model_path)?;
        let mmproj = c_path(&req.mmproj_path)?;
        // 线程数不超过此刻允许本进程用的核数: 安卓在后台拉起应用时只给几个小核, 线程比核多时互相空等,
        // 速度掉到百分之一 (K30 Pro 只有 3 个小核可用时 4.9 秒音频合成了 410 秒, 2026-12-12)
        let threads = req
            .threads
            .min(std::thread::available_parallelism().map_or(req.threads, |n| n.get() as i32))
            .max(1);
        let load = |max_streams| {
            let params = Params {
                n_threads: threads,
                max_streams,
            };
            unsafe { (api.load)(model.as_ptr(), mmproj.as_ptr(), &params) }
        };
        // 只在新建上下文时选并行度，降档后也复用同一个上下文，避免每段重新加载。
        let mut streams = req.max_streams;
        let mut ctx = load(streams);
        if ctx.is_null() && streams > super::device::QTTS_BASE_STREAMS {
            log::warn!("[local_llm] qtts: {streams} streams failed to load, retrying at baseline");
            streams = super::device::QTTS_BASE_STREAMS;
            ctx = load(streams);
        }
        if ctx.is_null() {
            let why = c_message(unsafe { (api.last_load_error)() }, "未知原因");
            return Err(format!("语音模型加载失败: {why}"));
        }
        log::info!("[local_llm] qtts: loaded with {threads} threads, max {streams} streams");
        stats.load_ms = started.elapsed().as_millis() as u64;
        *guard = Some(Loaded {
            id: req.model_id.clone(),
            ctx,
            voice: None,
        });
    }
    let loaded = guard.as_mut().expect("qtts model loaded above");

    // 音色换了才重新设置 (只是把向量拷进去, 不经过说话人编码器)
    if loaded.voice.as_deref() != Some(req.voice.as_str()) {
        loaded.voice = None;
        if unsafe {
            (api.set_speaker_embedding)(loaded.ctx, req.speaker.as_ptr(), req.speaker.len())
        } != 0
        {
            return Err(format!(
                "音色设置失败: {}",
                c_message(unsafe { (api.last_error)(loaded.ctx) }, "未知原因")
            ));
        }
        loaded.voice = Some(req.voice.clone());
    }

    let prompt = CString::new(text.replace('\0', " ")).map_err(|_| "文字无效".to_string())?;
    let lang = CString::new(req.lang.as_str()).map_err(|_| "语言无效".to_string())?;
    let mut request_id = req.request_id;
    let mut pcm: *mut i16 = std::ptr::null_mut();
    let mut n_samples: usize = 0;
    let mut raw = Stats::default();
    let speak_started = Instant::now();
    let rc = unsafe {
        (api.speak)(
            loaded.ctx,
            prompt.as_ptr(),
            lang.as_ptr(),
            SEED,
            Some(should_cancel),
            &mut request_id as *mut u64 as *mut c_void,
            &mut pcm,
            &mut n_samples,
            &mut raw,
        )
    };
    LAST_USED_MS.store(super::engine::now_ms(), Ordering::SeqCst);
    if rc == 1 {
        stats.cancelled = true;
        return Ok((Vec::new(), stats));
    }
    if rc != 0 || pcm.is_null() || n_samples == 0 {
        if !pcm.is_null() {
            unsafe { (api.free_pcm)(pcm) };
        }
        return Err(format!(
            "语音生成失败: {}",
            c_message(
                unsafe { (api.last_error)(loaded.ctx) },
                &format!("错误码 {rc}")
            )
        ));
    }
    // PCM 归库所有: 写成 WAV 后立刻还回去
    let wav = {
        let samples = unsafe { std::slice::from_raw_parts(pcm, n_samples) };
        super::stretch::write_wav(samples, SAMPLE_RATE)
    };
    unsafe { (api.free_pcm)(pcm) };
    stats.frames = raw.frames;
    stats.streams = raw.streams;
    stats.audio_ms = n_samples as u64 * 1000 / SAMPLE_RATE as u64;
    // 速度记录要的是「音频时长 ÷ 整段合成用时」: 量墙钟时间, 不把库报的三段相加。Mac 上声码器在工作线程里与生成
    // 并行, 三段相加比实际多出约一半 (M5 实测 30.7 秒音频: 相加 5.6 秒, 实际 3.8 秒)
    stats.gen_ms = speak_started.elapsed().as_millis() as u64;
    log::info!(
        "[local_llm] qtts: {} ms audio in {} ms ({} streams, prompt {} / gen {} / vocoder {})",
        stats.audio_ms,
        stats.gen_ms,
        raw.streams,
        raw.prompt_ms,
        raw.gen_ms,
        raw.vocoder_ms
    );
    Ok((wav, stats))
}
