//! 本机模型速度测量: 编进应用里的 engine.rs 原样调用, 测的就是应用走的那条路。
//!
//! 用法 (参数都是 key=value):
//!   llm-bench gen model=<gguf> prompt=<文本文件> [system=<文本文件>] [kind=translate|chat] [max=256]
//!                 [threads=4] [ctx=4096] [reps=3] [pin=0|1]
//!
//! 每遍输出一行: 读入 token 数与速度、输出 token 数与速度、首字耗时 (从调用到第一段文字), 最后给内存峰值 (VmHWM)。
//! 第一遍含加载模型, 之后模型留在内存里 (与应用一致)。
//!
//! 在 t9 上编 Android 版本见 scripts/llm-bench/build-android.sh。

#[path = "../../../src-tauri/src/local_llm/engine.rs"]
mod engine;
#[path = "../../../src-tauri/src/local_llm/prompt.rs"]
mod prompt;

/// engine.rs 加载前会释放语音模型; 这里没有语音模型
mod tts {
    pub fn unload(_: Option<&str>) {}
}
#[cfg(target_os = "android")]
mod qtts {
    pub fn unload(_: Option<&str>) {}
}

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Instant;

fn args() -> (String, HashMap<String, String>) {
    let mut it = std::env::args().skip(1);
    let mode = it.next().unwrap_or_default();
    let kv = it.filter_map(|a| a.split_once('=').map(|(k, v)| (k.to_string(), v.to_string()))).collect();
    (mode, kv)
}

fn num<T: std::str::FromStr>(kv: &HashMap<String, String>, key: &str, default: T) -> T {
    kv.get(key).and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn read(kv: &HashMap<String, String>, key: &str) -> Option<String> {
    kv.get(key).map(|p| std::fs::read_to_string(p).unwrap_or_else(|e| panic!("读不到 {p}: {e}")).trim().to_string())
}

/// 内存: 峰值 (VmHWM) 与现在的匿名内存 / 文件映射 (MB)。文件映射是干净页, 内存紧时系统可以直接丢掉
fn peak_rss_mb() -> String {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let field = |name: &str| status.lines().find(|l| l.starts_with(name)).and_then(|l| l.split_whitespace().nth(1)?.parse::<u64>().ok()).unwrap_or(0) / 1024;
    format!("{}\tanon_mb\t{}\tfile_mb\t{}", field("VmHWM:"), field("RssAnon:"), field("RssFile:"))
}

/// 只在最高频率高于最低档的核 (大核) 上运行; 之后建的线程继承这个设置
#[cfg(any(target_os = "android", target_os = "linux"))]
fn pin_to_big_cores() -> usize {
    let freq = |i: usize| std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{i}/cpufreq/cpuinfo_max_freq")).ok()?.trim().parse::<u64>().ok();
    let n = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    let freqs: Vec<(usize, u64)> = (0..n).filter_map(|i| freq(i).map(|f| (i, f))).collect();
    let Some(min) = freqs.iter().map(|f| f.1).min() else { return 0 };
    let big: Vec<usize> = freqs.iter().filter(|f| f.1 > min).map(|f| f.0).collect();
    if big.is_empty() {
        return 0;
    }
    unsafe {
        let mut set: libc::cpu_set_t = std::mem::zeroed();
        for &c in &big {
            libc::CPU_SET(c, &mut set);
        }
        libc::sched_setaffinity(0, std::mem::size_of::<libc::cpu_set_t>(), &set);
    }
    big.len()
}

/// engine.rs 的日志 (应用里进诊断日志) 打到 stderr
struct StderrLog;
impl log::Log for StderrLog {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        eprintln!("{} {}", record.level(), record.args());
    }
    fn flush(&self) {}
}

fn main() {
    let _ = log::set_logger(&StderrLog).map(|()| log::set_max_level(log::LevelFilter::Info));
    let (mode, kv) = args();
    let model = PathBuf::from(kv.get("model").cloned().unwrap_or_default());
    let threads: i32 = num(&kv, "threads", 4);
    let ctx: u32 = num(&kv, "ctx", 4096);
    let max: u32 = num(&kv, "max", 256);
    let reps: u32 = num(&kv, "reps", 3);
    let chat = kv.get("kind").is_some_and(|k| k == "chat");
    #[cfg(feature = "dynbackends")]
    {
        // 不给 variants= 时由 engine.rs 自己按 android_libs.rs 的顺序挑 (与应用相同); 给了就先强制加载这几份 (测老手机那一份)
        let names = kv.get("variants").cloned().unwrap_or_default();
        for name in names.split(',').filter(|n| !n.is_empty()) {
            let lib = std::ffi::CString::new(format!("libggml-cpu-{name}.so")).unwrap();
            let reg = unsafe { llama_cpp_sys_2::ggml_backend_load(lib.as_ptr()) };
            eprintln!("load {name}: {}", if reg.is_null() { "no" } else { "yes" });
            if !reg.is_null() {
                break;
            }
        }
    }
    if num(&kv, "pin", 0) == 1 {
        #[cfg(any(target_os = "android", target_os = "linux"))]
        eprintln!("pinned to {} big cores", pin_to_big_cores());
    }
    let sampling = if chat {
        engine::Sampling { temperature: 0.7, top_p: 0.8, top_k: 20, repeat_penalty: 1.05 }
    } else {
        engine::Sampling { temperature: 0.2, top_p: 0.6, top_k: 20, repeat_penalty: 1.05 }
    };
    match mode.as_str() {
        "gen" => {
            let user = read(&kv, "prompt").expect("prompt=<文件>");
            let mut messages = Vec::new();
            if let Some(system) = read(&kv, "system") {
                messages.push(("system".to_string(), system));
            }
            messages.push(("user".to_string(), user));
            println!("rep\tload_ms\tpp_tok\tpp_ms\tpp_tps\ttg_tok\ttg_ms\ttg_tps\tttft_ms\twall_ms");
            for rep in 0..reps {
                let req = engine::GenRequest {
                    model_id: "bench".into(),
                    model_path: model.clone(),
                    messages: messages.clone(),
                    prefill: if chat { "<think>\n\n</think>\n\n" } else { "" },
                    max_tokens: max,
                    n_ctx: ctx,
                    threads,
                    use_gpu: false,
                    request_id: 1000 + rep as u64,
                    sampling,
                    exclusive: false,
                };
                let started = Instant::now();
                let mut first: Option<u128> = None;
                let mut out = String::new();
                let stats = engine::generate(&req, &mut |piece| {
                    first.get_or_insert_with(|| started.elapsed().as_millis());
                    out.push_str(piece);
                })
                .expect("generate");
                let wall = started.elapsed().as_millis();
                let tps = |n: u32, ms: u64| if ms == 0 { 0.0 } else { n as f64 * 1000.0 / ms as f64 };
                println!(
                    "{rep}\t{}\t{}\t{}\t{:.1}\t{}\t{}\t{:.2}\t{}\t{wall}",
                    stats.load_ms,
                    stats.prompt_tokens,
                    stats.prompt_ms,
                    tps(stats.prompt_tokens, stats.prompt_ms),
                    stats.tokens,
                    stats.gen_ms,
                    tps(stats.tokens, stats.gen_ms),
                    first.unwrap_or(0),
                );
                if rep == 0 || kv.contains_key("show") {
                    eprintln!("--- output ({} chars):\n{}\n---", out.chars().count(), out);
                }
            }
            println!("peak_rss_mb\t{}", peak_rss_mb());
        }
        "sampler" => {
            // 采样链在大词表上的耗时 (Qwen3.5 词表 248320): 惩罚放在最前 (现在的顺序) 与先取前 k 个再惩罚
            let n_vocab: i32 = num(&kv, "vocab", 248_320);
            let mut x: u32 = 12345;
            let logits: Vec<f32> = (0..n_vocab)
                .map(|_| {
                    x = x.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    (x >> 8) as f32 / (1u32 << 24) as f32 * 20.0 - 10.0
                })
                .collect();
            for topk_first in [false, true] {
                let s = sampling;
                let penalties = llama_cpp_2::sampling::LlamaSampler::penalties(n_vocab, 64, s.repeat_penalty, 0.0, 0.0);
                let rest = [
                    llama_cpp_2::sampling::LlamaSampler::top_p(s.top_p, 1),
                    llama_cpp_2::sampling::LlamaSampler::temp(s.temperature),
                    llama_cpp_2::sampling::LlamaSampler::dist(1),
                ];
                let top_k = llama_cpp_2::sampling::LlamaSampler::top_k(s.top_k);
                let chain: Vec<_> = if topk_first { [top_k, penalties].into_iter().chain(rest).collect() } else { [penalties, top_k].into_iter().chain(rest).collect() };
                let mut sampler = llama_cpp_2::sampling::LlamaSampler::chain_simple(chain);
                let started = Instant::now();
                let n = 200;
                for _ in 0..n {
                    let mut arr = llama_cpp_2::token::data_array::LlamaTokenDataArray::from_iter(
                        logits.iter().enumerate().map(|(i, l)| llama_cpp_2::token::data::LlamaTokenData::new(llama_cpp_2::token::LlamaToken(i as i32), *l, 0.0)),
                        false,
                    );
                    arr.apply_sampler(&mut sampler);
                    if let Some(t) = arr.selected_token() {
                        sampler.accept(t);
                    }
                }
                println!("topk_first={topk_first}\tms_per_token\t{:.2}", started.elapsed().as_secs_f64() * 1000.0 / n as f64);
            }
        }
        "drift" => {
            // 发热: 连续逐段翻译 secs 秒 (默认 300), 每段一行: 已过秒数、输出速度、机身温度
            let lines: Vec<String> = read(&kv, "paras").expect("paras=<文件>").lines().filter(|l| !l.trim().is_empty()).map(String::from).collect();
            let secs: u64 = num(&kv, "secs", 300);
            let temp = || std::fs::read_to_string("/sys/class/thermal/thermal_zone0/temp").ok().and_then(|t| t.trim().parse::<f64>().ok()).map(|t| t / 1000.0).unwrap_or(0.0);
            let started = Instant::now();
            println!("t_s\tseg\tpp_tps\ttg_tok\ttg_tps\ttemp_c");
            let mut i = 0usize;
            while started.elapsed().as_secs() < secs {
                let t = &lines[i % lines.len()];
                let zh = t.chars().filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c)).count() * 2 > t.chars().count() / 2;
                let p = if zh { format!("Translate the following segment into English, without additional explanation.\n\n{t}") } else { format!("把下面的文本翻译成中文，不要额外解释。\n\n{t}") };
                let req = engine::GenRequest {
                    model_id: "bench".into(),
                    model_path: model.clone(),
                    messages: vec![("user".to_string(), p)],
                    prefill: "",
                    max_tokens: max,
                    n_ctx: ctx,
                    threads,
                    use_gpu: false,
                    request_id: 5000 + i as u64,
                    sampling,
                    exclusive: false,
                };
                let stats = engine::generate(&req, &mut |_| {}).expect("generate");
                println!(
                    "{}\t{i}\t{:.1}\t{}\t{:.2}\t{:.1}",
                    started.elapsed().as_secs(),
                    stats.prompt_tokens as f64 * 1000.0 / stats.prompt_ms.max(1) as f64,
                    stats.tokens,
                    stats.tokens as f64 * 1000.0 / stats.gen_ms.max(1) as f64,
                    temp()
                );
                i += 1;
            }
            println!("peak_rss_mb\t{}", peak_rss_mb());
        }
        "chat" => {
            // 阅读助手的一问一追问: system + 第一问 (含原文) → 回答 → 第二问。看第二问的首字耗时
            let system = read(&kv, "system").expect("system=<文件>");
            let q1 = read(&kv, "q1").expect("q1=<文件>");
            let q2 = read(&kv, "q2").expect("q2=<文件>");
            println!("rep\tturn\tpp_tok\tcached\tpp_ms\ttg_tok\ttg_tps\tttft_ms");
            for rep in 0..reps {
                let mut history = vec![("system".to_string(), system.clone()), ("user".to_string(), q1.clone())];
                for turn in 0..2 {
                    if turn == 1 {
                        history.push(("user".to_string(), q2.clone()));
                    }
                    let req = engine::GenRequest {
                        model_id: "bench".into(),
                        model_path: model.clone(),
                        messages: history.clone(),
                        prefill: "<think>\n\n</think>\n\n",
                        max_tokens: max,
                        n_ctx: ctx,
                        threads,
                        use_gpu: false,
                        request_id: 2000 + rep as u64 * 2 + turn,
                        sampling,
                        exclusive: false,
                    };
                    let started = Instant::now();
                    let mut first: Option<u128> = None;
                    let mut out = String::new();
                    let stats = engine::generate(&req, &mut |piece| {
                        first.get_or_insert_with(|| started.elapsed().as_millis());
                        out.push_str(piece);
                    })
                    .expect("generate");
                    println!(
                        "{rep}\t{turn}\t{}\t{}\t{}\t{}\t{:.2}\t{}",
                        stats.prompt_tokens,
                        cached(&stats),
                        stats.prompt_ms,
                        stats.tokens,
                        stats.tokens as f64 * 1000.0 / stats.gen_ms.max(1) as f64,
                        first.unwrap_or(0),
                    );
                    if rep == 0 {
                        eprintln!("--- turn {turn}:\n{out}\n---");
                    }
                    if turn == 0 {
                        // 前端存的是去掉思考块、首尾空白后的回答 (useReaderChat 的 stripThink)
                        history.push(("assistant".to_string(), out.trim().to_string()));
                    }
                }
                // 下一遍从冷的上下文开始 (卸掉模型); keep=1 时不卸, 测「同一次启动里开新对话」
                if num(&kv, "keep", 0) == 0 {
                    reset_session();
                }
            }
            println!("peak_rss_mb\t{}", peak_rss_mb());
        }
        #[cfg(feature = "batch")]
        "batch" => {
            // 每行一段原文; 中文段译成英文, 其余译成中文 (与 translateCore 的 localTranslatePrompt 相同的提示词)
            let lines: Vec<String> = read(&kv, "paras").expect("paras=<文件>").lines().filter(|l| !l.trim().is_empty()).map(String::from).collect();
            let n: usize = num(&kv, "n", lines.len());
            let skip: usize = num(&kv, "skip", 0);
            let prompts: Vec<Vec<(String, String)>> = lines
                .iter()
                .skip(skip)
                .take(n)
                .map(|t| {
                    let zh = t.chars().filter(|c| ('\u{4e00}'..='\u{9fff}').contains(c)).count() * 2 > t.chars().count() / 2;
                    // style=mt3: Hy-MT3 模型卡片的默认翻译提示词; 否则是 Hy-MT2 的 (translateCore 的 localTranslatePrompt)
                    let p = match (kv.get("style").map(String::as_str), zh) {
                        (Some("mt3"), true) => format!("Translate the following text into English. Note that you should only output the translated result without any additional explanation:\n\n{t}"),
                        (Some("mt3"), false) => format!("将以下文本翻译为中文，注意只需要输出翻译后的结果，不要额外解释：\n\n{t}"),
                        (_, true) => format!("Translate the following segment into English, without additional explanation.\n\n{t}"),
                        (_, false) => format!("把下面的文本翻译成中文，不要额外解释。\n\n{t}"),
                    };
                    vec![("user".to_string(), p)]
                })
                .collect();
            println!("parallel\tsegs\tpp_tok\tpp_ms\ttg_tok\ttg_ms\ttg_tps_total\twall_ms");
            for &parallel in &kv.get("parallel").map(|s| s.split(',').filter_map(|x| x.parse().ok()).collect::<Vec<usize>>()).unwrap_or_else(|| vec![1, 2, 4, 8]) {
                let req = engine::BatchGenRequest {
                    model_id: "bench".into(),
                    model_path: model.clone(),
                    prompts: prompts.clone(),
                    prefill: "",
                    max_tokens: max,
                    parallel,
                    threads,
                    use_gpu: false,
                    request_id: 3000 + parallel as u64,
                    sampling,
                    exclusive: false,
                };
                let started = Instant::now();
                let mut outs = vec![String::new(); prompts.len()];
                let stats = engine::generate_batch(&req, &mut |i, piece| {
                    if let engine::BatchPiece::Text(s) = piece {
                        outs[i].push_str(s)
                    }
                })
                .expect("batch");
                println!(
                    "{parallel}\t{}\t{}\t{}\t{}\t{}\t{:.2}\t{}",
                    prompts.len(),
                    stats.prompt_tokens,
                    stats.prompt_ms,
                    stats.tokens,
                    stats.gen_ms,
                    stats.tokens as f64 * 1000.0 / stats.gen_ms.max(1) as f64,
                    started.elapsed().as_millis()
                );
                if let Some(dir) = kv.get("out") {
                    std::fs::write(format!("{dir}/batch-p{parallel}.txt"), outs.join("\n")).ok();
                }
            }
            println!("peak_rss_mb\t{}", peak_rss_mb());
        }
        _ => {
            eprintln!("未知模式: {mode} (gen / chat / batch)");
            std::process::exit(2);
        }
    }
}

/// 沿用了多少提示词 (旧引擎没有这一项)
#[cfg(feature = "batch")]
fn cached(stats: &engine::GenStats) -> u32 {
    stats.cached_tokens
}
#[cfg(not(feature = "batch"))]
fn cached(_: &engine::GenStats) -> u32 {
    0
}

/// 丢掉留着的上下文 (模型也一起卸掉, 下一遍重新加载)
fn reset_session() {
    engine::unload(None);
}
