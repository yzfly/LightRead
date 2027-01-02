//! 本机模型 (llama.cpp): 离线翻译, 之后的本机语音也走这里。
//!
//! - 模型不随安装包分发, 由用户在应用内下载到数据目录 `llm-models/<id>/`, 固定版本并校验 SHA-256;
//! - 下载前先评估设备 (device.rs), 明显带不动的不提供;
//! - llama.cpp 内存不足等错误会直接结束进程, Rust 捕获不了: 加载 / 推理期间留闪退标记。
//!   显卡上闪退过一次, 下次自动改用处理器; 处理器上也闪退, 就停用到用户确认再试;
//! - 模型空闲几分钟后自动释放内存。
//!
//! 引擎只进 macOS / Windows / Android 的包 (build.rs 的 `llm_engine`):
//! - Linux 桌面还没带: 当初是因为预编译的 sherpa-onnx 静态库与 llama.cpp 的 `std::regex` 模板实例冲突
//!   (加载模型时 `free(): invalid pointer`, 2026-11-12 实测)。sherpa-onnx 已在 2026-12-11 去掉, 冲突的原因不在了,
//!   但 Linux 上的构建与真实模型还没有重新验证, 验证前不放开;
//! - iOS 还没有验证过构建;
//! - 关掉 `local-llm` 特性的构建同样没有引擎。这些情况下命令返回「不支持」, 界面不出现入口。

#![cfg_attr(not(llm_engine), allow(dead_code, unused_imports))]

pub(crate) mod device;
#[cfg(llm_engine)]
mod engine;
mod gguf;
mod prompt;
#[cfg(qtts_engine)]
mod qtts;
pub(crate) mod speech_cache;
pub(crate) mod stretch;
#[cfg(llm_engine)]
mod tts;

use crate::model_download::{
    download_file, download_routes, normalize_proxy, Route, DOWNLOAD_CANCELLED,
};
use device::{Device, QttsSupport, Requirements};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// `llm_engine` 由 build.rs 按平台与特性给出
const ENGINE_BUILT: bool = cfg!(llm_engine);
const MOBILE: bool = cfg!(any(target_os = "android", target_os = "ios"));
const MODELS_DIR: &str = "llm-models";
pub(crate) const CRASHED_ERROR: &str = "LOCAL_LLM_CRASHED";
/// 朗读请求被取消 (翻页、停止): 前端不当作故障
pub(crate) const CANCELLED_ERROR: &str = "LOCAL_LLM_CANCELLED";
/// 桌面空闲 5 分钟、手机空闲 2 分钟后释放模型
const IDLE_UNLOAD_MS: u64 = if MOBILE { 120_000 } else { 300_000 };
/// 生成不少于这么多 token 才记录速度 (太短的不准)
const MIN_TOKENS_FOR_SPEED: u32 = 12;

pub(crate) struct ModelFile {
    pub name: &'static str,
    pub size: u64,
    pub sha256: &'static str,
    /// 下载校验后把张量类型编号 from 改成 to (见 gguf.rs); 加载前也会确认一次
    pub retype: Option<(u32, u32)>,
    /// 国内来源在前; 各来源内容相同, 都按 SHA-256 校验
    pub urls_cn: &'static [&'static str],
    pub urls_global: &'static [&'static str],
}

pub(crate) struct ModelSpec {
    pub id: &'static str,
    /// translate / tts / chat
    pub kind: &'static str,
    pub n_ctx: u32,
    /// 对话模型的档位 (device::chat_tier), 其余种类为 0
    pub tier: u8,
    pub req: Requirements,
    pub files: &'static [ModelFile],
}

/// 腾讯混元翻译 Hy-MT2 1.8B (Apache-2.0), Q4_K_M 量化。
/// 2026-11-11 在 M5 MacBook Air 实测: 显卡约 95 token/s、内存 1.5GB; 仅处理器约 61 token/s、2.4GB。
/// 大小与摘要取自 Hugging Face tencent/Hy-MT2-1.8B-GGUF 的 a0c709d 版本 (ModelScope 同一文件)。
const HY_MT2: ModelSpec = ModelSpec {
    id: "hy-mt2-1.8b-q4",
    kind: "translate",
    n_ctx: 4096,
    tier: 0,
    req: Requirements::text(1_133_080_448, 4096),
    files: &[ModelFile {
        name: "Hy-MT2-1.8B-Q4_K_M.gguf",
        size: 1_133_080_448,
        sha256: "dc5f44fcf1fa496ee7ad725982c0c8c553a4de00259b53af84c4b89fb0c06699",
        retype: None,
        urls_cn: &[
            "https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT2-1.8B-GGUF/resolve/master/Hy-MT2-1.8B-Q4_K_M.gguf",
            "https://hf-mirror.com/tencent/Hy-MT2-1.8B-GGUF/resolve/a0c709d9fac510f2c807aa3af52872340dc37a4a/Hy-MT2-1.8B-Q4_K_M.gguf",
        ],
        urls_global: &[
            "https://huggingface.co/tencent/Hy-MT2-1.8B-GGUF/resolve/a0c709d9fac510f2c807aa3af52872340dc37a4a/Hy-MT2-1.8B-Q4_K_M.gguf",
        ],
    }],
};

/// 混元翻译 Hy-MT2 1.8B 的 1.25bit 版 (Apache-2.0, 腾讯 AngelSlim 的 Sherry 三值量化, STQ1_0): 只给手机, 实验中。
/// 体积 0.44GB, 是 Q4_K_M 的四成, 4GB 内存的手机也能装下。
/// - STQ1_0 还没进 llama.cpp 正式版 (PR #22836): 绑定的 llama.cpp 打了这个补丁 (vendor/patches/llama-cpp-stq1_0.patch);
/// - 官方文件按 PR 早先的版本把类型记成 42 (正式版里 42 是 Q2_0), 下载后改成补丁用的 43 (retype);
/// - 只有 ARM 有专门的计算程序; x86 上只有逐个计算的通用实现, t9 实测约 2 token/秒, 所以电脑不提供
///   (电脑用 Q4_K_M 那一档)。同一页上的 AngelSlim「v2」文件用这份补丁算出来是乱码, 不要换成它。
/// 大小与摘要取自 Hugging Face tencent/Hy-MT2-1.8B-1.25Bit-GGUF 的 9df5c82 版本 (ModelScope 同一文件, 2026-11-17 核对)。
const HY_MT2_LITE: ModelSpec = ModelSpec {
    id: "hy-mt2-1.8b-stq1",
    kind: "translate",
    n_ctx: 4096,
    tier: 0,
    req: Requirements { mobile_min_ram: 3_300 << 20, mobile_min_ram_gb: 4, desktop_ok: false, ..Requirements::text(461_860_800, 4096) },
    files: &[ModelFile {
        name: "Hy-MT2-1.8B-1.25Bit.gguf",
        size: 461_860_800,
        sha256: "cc497fe8f033b52b3b8b00a7669e9661435432f9d4cd43f7ed24400c01507a93",
        retype: Some((42, 43)),
        urls_cn: &[
            "https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT2-1.8B-1.25Bit-GGUF/resolve/master/Hy-MT2-1.8B-1.25Bit.gguf",
            "https://hf-mirror.com/tencent/Hy-MT2-1.8B-1.25Bit-GGUF/resolve/9df5c824a00a744fb0512a29c640466f4d97dfb0/Hy-MT2-1.8B-1.25Bit.gguf",
        ],
        urls_global: &[
            "https://huggingface.co/tencent/Hy-MT2-1.8B-1.25Bit-GGUF/resolve/9df5c824a00a744fb0512a29c640466f4d97dfb0/Hy-MT2-1.8B-1.25Bit.gguf",
        ],
    }],
};

/// 腾讯混元翻译 Hy-MT3 1.8B (Apache-2.0), Q4_K_M 量化: 整本翻译用它 (前端 bookTranslateCore 的 BOOK_TRANSLATE_MODEL),
/// 装了它划词翻译也用它 (前端 pickTranslateModel), 已装 Hy-MT2 的照旧。架构 (hunyuan-dense) 与对话模板和 Hy-MT2 逐字节相同, 提示词照旧由 prompt.rs 拼。
/// 2026-12 在 73 段带格式的公有领域正文上实测: 段内格式的占位符保住 96% (Hy-MT2 只有 41%), 所以保留版式要用它。
/// 采样沿用混元翻译的 0.2 温度 (占位符实测就是在这个温度下做的; 模型卡片推荐 0.7)。模型支持 8192 上下文,
/// 整本翻译一次只送一段 (≤600 字), 4096 足够, 省一半缓存内存。
/// 大小与摘要取自 Hugging Face tencent/Hy-MT3-1.8B-GGUF 的 0296962 版本 (ModelScope 同一文件, 2026-12-10 核对)。
const HY_MT3: ModelSpec = ModelSpec {
    id: "hy-mt3-1.8b-q4",
    kind: "translate",
    n_ctx: 4096,
    tier: 0,
    req: Requirements::text(1_348_432_160, 4096),
    files: &[ModelFile {
        name: "Hy-MT3-1.8B-Q4_K_M.gguf",
        size: 1_348_432_160,
        sha256: "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942",
        retype: None,
        urls_cn: &[
            "https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT3-1.8B-GGUF/resolve/master/Hy-MT3-1.8B-Q4_K_M.gguf",
            "https://hf-mirror.com/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q4_K_M.gguf",
        ],
        urls_global: &[
            "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/02969629feae5b30a9c084179517a5de188f8862/Hy-MT3-1.8B-Q4_K_M.gguf",
        ],
    }],
};

/// 通义 Qwen3-TTS 12Hz 1.7B Base (Apache-2.0): 主干 Q4_K_M + 声码器 (mmproj) Q8_0, llama.cpp 官方转换。
/// 2026-11-12 在 M5 MacBook Air 实测 (Metal, 上下文 2048): 合成速度约为播放速度的 2 倍, 内存峰值 3.2GB;
/// 仅处理器时跟不上朗读 (M5 约持平, Windows 4 核 CI 机器 0.4 倍), 所以只在有显卡加速的构建上提供
/// (目前是 Apple 芯片的 Mac; Windows 要等 Vulkan 构建), 下载后再按实测速度决定用不用。
/// 手机不提供: 2026-11-14 在 K30 Pro (骁龙 865, 4 线程) 用同一套调用 (mtmd) 实测, 合成速度只有播放速度的 0.14 倍
/// (主干 2.7 帧/秒, 要 12 帧/秒才持平; 8 秒的声音光声码器就要 19 秒)。手机用下面的 QWEN3_TTS_PHONE。
/// 大小与摘要取自 Hugging Face ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF 的 ca27d74 版本。
const QWEN3_TTS: ModelSpec = ModelSpec {
    id: "qwen3-tts-1.7b-q4",
    kind: "tts",
    n_ctx: 2048,
    tier: 0,
    req: Requirements {
        download: 1_035_965_280 + 446_422_912,
        memory: 3_500 << 20,
        mobile_ok: false,
        desktop_ok: true,
        mobile_min_ram: 0,
        mobile_min_ram_gb: 0,
        // 仅处理器时远跟不上朗读: Windows CI 机器 (4 核) 实测只有播放速度的 0.4 倍
        needs_gpu: true,
        desktop_min_ram: 11_500 << 20,
        desktop_min_ram_gb: 12,
        desktop_min_cores: 8,
        qtts: false,
        mobile_min_perf_cores: 0,
    },
    files: &[
        ModelFile {
            name: "Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf",
            size: 1_035_965_280,
            sha256: "8d18c94acb2addd042f97da63c98be144eafa76d0d9495177eab65130cf85129",
            retype: None,
            urls_cn: &[
                "https://modelscope.cn/models/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF/resolve/master/Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf",
                "https://hf-mirror.com/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF/resolve/ca27d74bc954b73dadab5b71ca265d87fc861a7c/Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf",
            ],
            urls_global: &[
                "https://huggingface.co/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF/resolve/ca27d74bc954b73dadab5b71ca265d87fc861a7c/Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf",
            ],
        },
        ModelFile {
            name: "mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf",
            size: 446_422_912,
            sha256: "6fd65188839bcd6ecc91b277ad471e22a0edfada4699a0fe82f1165c18cfcce2",
            retype: None,
            urls_cn: &[
                "https://modelscope.cn/models/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF/resolve/master/mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf",
                "https://hf-mirror.com/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF/resolve/ca27d74bc954b73dadab5b71ca265d87fc861a7c/mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf",
            ],
            urls_global: &[
                "https://huggingface.co/ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF/resolve/ca27d74bc954b73dadab5b71ca265d87fc861a7c/mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf",
            ],
        },
    ],
};

/// 只用处理器的本机语音 (实验性): 通义 Qwen3-TTS 12Hz 0.6B Base (Apache-2.0), 主干 Q4_K_M + 声码器 Q8_0 (mradermacher 转换)。
/// 不走绑定的 llama.cpp, 走本机语音引擎库 libqtts (qtts.rs): 打了补丁的 llama.cpp + 手写计算程序 (ARM NEON / x86 AVX2),
/// 按设备最多同时生成 4 或 8 组句子。以下为 4 组实测 (整段合成速度 ÷ 播放速度, 线程数见 device::qtts_threads):
/// - 手机: 2026-12-10 K30 Pro (骁龙 865, 4 个大核) 约 1.5–1.7 倍 (发热后约 1.3 倍, 单句约 0.9 倍), 内存峰值 2.26GB;
///   所以要求点积与半精度指令 (qtts_cpu_supported)、4 个大核、6GB 手机;
/// - 电脑 (Windows x64 与 Apple 芯片 Mac 的包带这个库): Surface Pro 9 i7-1265U 3.3 倍, i5-1035G1 笔记本 1.78 倍,
///   M5 MacBook Air 约 7.3 倍; x86 要 AVX2 + FMA + F16C。要 8 个线程、8GB 内存 (峰值约 2.2–2.5GB)。
///   带得动 1.7B (上面的 QWEN3_TTS, 要显卡加速) 的 Mac 仍优先用 1.7B (前端 localVoiceCore 的 pickVoiceModel)。
/// ModelScope 没有这个仓库。大小与摘要取自 Hugging Face mradermacher/Qwen3-TTS-12Hz-0.6B-Base-GGUF 的 0762b31 版本。
const QWEN3_TTS_PHONE: ModelSpec = ModelSpec {
    id: "qwen3-tts-0.6b-q4",
    kind: "tts",
    n_ctx: 2048,
    tier: 0,
    req: Requirements {
        // 加载后的内存峰值 (主干 + 声码器 + 4 组句子的缓存): K30 Pro 实测 2.0GB, 留一点余量
        memory: 2_400 << 20,
        mobile_min_ram: 5_500 << 20,
        mobile_min_ram_gb: 6,
        desktop_min_cores: 8,
        qtts: true,
        mobile_min_perf_cores: 4,
        ..Requirements::text(361_023_168 + 401_129_632 + if cfg!(target_os = "android") { QTTS_ANDROID_ENGINE.size } else { 0 }, 2048)
    },
    files: &[
        ModelFile {
            name: "Qwen3-TTS-12Hz-0.6B-Base.Q4_K_M.gguf",
            size: 361_023_168,
            sha256: "2dec66bcf1595f48a6dfb64c14e7e8437315e1606eba03094ed7372e60a4b9af",
            retype: None,
            urls_cn: &["https://hf-mirror.com/mradermacher/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/0762b31e9cd99274d49dca4e895bd81863134f08/Qwen3-TTS-12Hz-0.6B-Base.Q4_K_M.gguf"],
            urls_global: &["https://huggingface.co/mradermacher/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/0762b31e9cd99274d49dca4e895bd81863134f08/Qwen3-TTS-12Hz-0.6B-Base.Q4_K_M.gguf"],
        },
        ModelFile {
            name: "Qwen3-TTS-12Hz-0.6B-Base.mmproj-Q8_0.gguf",
            size: 401_129_632,
            sha256: "202c1fbf3a0f00b7586ca45b8328d696cc6cd980c3798979eaa4fefe8efd8320",
            retype: None,
            urls_cn: &["https://hf-mirror.com/mradermacher/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/0762b31e9cd99274d49dca4e895bd81863134f08/Qwen3-TTS-12Hz-0.6B-Base.mmproj-Q8_0.gguf"],
            urls_global: &["https://huggingface.co/mradermacher/Qwen3-TTS-12Hz-0.6B-Base-GGUF/resolve/0762b31e9cd99274d49dca4e895bd81863134f08/Qwen3-TTS-12Hz-0.6B-Base.mmproj-Q8_0.gguf"],
        },
        #[cfg(target_os = "android")]
        QTTS_ANDROID_ENGINE,
    ],
};

/// Android 的本机语音引擎库 (qtts.rs) 不进 APK (2026-12-12 用户要求安装包要小), 作为 0.6B 语音模型的第三个文件随模型下载,
/// 下载时按 SHA-256 校验后才会加载。路径里的 <提交>-<补丁摘要> 与 scripts/build-qtts-android.mjs 的缓存目录相同:
/// 补丁变了, npm run android:build 会拒绝打包, 要先 `node scripts/build-qtts-android.mjs --publish` 传新库并把它打印的值填到这里。
/// 已经下载过模型的读者升级后只缺这一个文件, 查状态时在后台自动补下 (top_up_engine)。
pub(crate) const QTTS_ANDROID_ENGINE: ModelFile = ModelFile {
    name: "libqtts.so",
    size: 6_288_576,
    sha256: "02ab854a7cef377ab2e9755d4929ad7a323a9d3806b42d8db633be8f103ebfcb",
    retype: None,
    urls_cn: &["https://lightread-assets.jiangshu.ai/engines/qtts-android/a691b23-2be5da166e896591/libqtts.so"],
    urls_global: &[],
};

/// 通义千问 Qwen3.5 (Apache-2.0): 阅读助手 (问书 / 解读 / 翻译) 的本机对话模型, 按设备分三档 (device::chat_tier)。
/// 选型与量化取自 pocketpal-ai-zh 的中文预设: 1B 以下用 Q4_K_M (小模型对量化误差更敏感), 2B 以上用 Q4_0 (ARM 处理器上更快)。
/// 只取文字部分 (不带视觉的 mmproj)。大小与摘要取自 Hugging Face unsloth/Qwen3.5-*-GGUF 的固定提交 (ModelScope 同一文件, 2026-11-14 核对)。
/// 2026-11-14 用轻阅绑定的 llama.cpp 在 t9 (8 核 x86, 4 线程) 实测 0.8B 约 43 token/秒; K30 Pro 上的速度见 device::chat_tier。
/// 轻量: 4GB 手机也能跑, 回答较粗
const QWEN35_08B: ModelSpec = ModelSpec {
    id: "qwen3.5-0.8b-q4",
    kind: "chat",
    n_ctx: 8192,
    tier: 0,
    req: Requirements { mobile_min_ram: 3_300 << 20, mobile_min_ram_gb: 4, desktop_min_ram: 0, desktop_min_ram_gb: 8, ..Requirements::text(532_517_120, 8192) },
    files: &[ModelFile {
        name: "Qwen3.5-0.8B-Q4_K_M.gguf",
        size: 532_517_120,
        sha256: "bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517",
        retype: None,
        urls_cn: &[
            "https://modelscope.cn/models/unsloth/Qwen3.5-0.8B-GGUF/resolve/master/Qwen3.5-0.8B-Q4_K_M.gguf",
            "https://hf-mirror.com/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf",
        ],
        urls_global: &[
            "https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf",
        ],
    }],
};

/// 标准: 6GB 以上的手机与 8GB 以上的电脑
const QWEN35_2B: ModelSpec = ModelSpec {
    id: "qwen3.5-2b-q4",
    kind: "chat",
    n_ctx: 8192,
    tier: 1,
    req: Requirements { mobile_min_ram: 0, mobile_min_ram_gb: 0, desktop_min_ram: 0, desktop_min_ram_gb: 8, ..Requirements::text(1_214_873_856, 8192) },
    files: &[ModelFile {
        name: "Qwen3.5-2B-Q4_0.gguf",
        size: 1_214_873_856,
        sha256: "cd70221bebaee0503e0f6717e174250cd7825aa88438b3aabec9ad55731d9bb1",
        retype: None,
        urls_cn: &[
            "https://modelscope.cn/models/unsloth/Qwen3.5-2B-GGUF/resolve/master/Qwen3.5-2B-Q4_0.gguf",
            "https://hf-mirror.com/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_0.gguf",
        ],
        urls_global: &[
            "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_0.gguf",
        ],
    }],
};

/// 增强: 8GB 以上的手机 (慢) 与 12GB 以上的电脑
const QWEN35_4B: ModelSpec = ModelSpec {
    id: "qwen3.5-4b-q4",
    kind: "chat",
    n_ctx: 8192,
    tier: 2,
    req: Requirements { mobile_min_ram: 7_300 << 20, mobile_min_ram_gb: 8, desktop_min_ram: 11_500 << 20, desktop_min_ram_gb: 12, ..Requirements::text(2_583_221_408, 8192) },
    files: &[ModelFile {
        name: "Qwen3.5-4B-Q4_0.gguf",
        size: 2_583_221_408,
        sha256: "298fcb5fe7a77ccc79745ae24751560c5ac56874caff4bb39b1f2055bd72b8bb",
        retype: None,
        urls_cn: &[
            "https://modelscope.cn/models/unsloth/Qwen3.5-4B-GGUF/resolve/master/Qwen3.5-4B-Q4_0.gguf",
            "https://hf-mirror.com/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_0.gguf",
        ],
        urls_global: &[
            "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_0.gguf",
        ],
    }],
};

pub(crate) const MODELS: &[&ModelSpec] = &[
    &HY_MT2,
    &HY_MT2_LITE,
    &HY_MT3,
    &QWEN3_TTS,
    &QWEN3_TTS_PHONE,
    &QWEN35_08B,
    &QWEN35_2B,
    &QWEN35_4B,
];

/// 本机语音的音色, 每项是 (设置里的 id, 音色名), 次序就是 SPEAKER_ROWS 里各行的次序, 也是界面上的次序。
/// 两种来源: Qwen3-TTS 官方的 9 个预置音色 (Qwen3-TTS-12Hz-0.6B-CustomVoice, Apache-2.0; 向量取自官方模型),
/// 与 ExNihilus 用官方 1.7B VoiceDesign 生成的 20 个参考音色 (10 种语言各一男一女, CC0; 向量由 0.6B Base 从录音编出,
/// 与应用用录音克隆时得到的完全相同), 以及早先 (2.13 及以前) 的两个内置音色 female / male (录音见 voices/README.md, 向量同样由 0.6B Base 编出)。
/// 第一行是不认识的名字用的默认音色。
const VOICES: &[(&str, &str)] = &[
    ("zh_female", "zh_female"),
    ("female", "female"),
    ("serena", "serena"),
    ("vivian", "vivian"),
    ("ono_anna", "ono_anna"),
    ("sohee", "sohee"),
    ("en_female", "en_female"),
    ("ja_female", "ja_female"),
    ("ko_female", "ko_female"),
    ("ru_female", "ru_female"),
    ("de_female", "de_female"),
    ("fr_female", "fr_female"),
    ("es_female", "es_female"),
    ("it_female", "it_female"),
    ("pt_female", "pt_female"),
    ("zh_male", "zh_male"),
    ("male", "male"),
    ("uncle_fu", "uncle_fu"),
    ("dylan", "dylan"),
    ("eric", "eric"),
    ("ryan", "ryan"),
    ("aiden", "aiden"),
    ("en_male", "en_male"),
    ("ja_male", "ja_male"),
    ("ko_male", "ko_male"),
    ("ru_male", "ru_male"),
    ("de_male", "de_male"),
    ("fr_male", "fr_male"),
    ("es_male", "es_male"),
    ("it_male", "it_male"),
    ("pt_male", "pt_male"),
];

/// 0.6B (本机语音引擎库): 每个音色在官方模型里的那一行说话人向量, 小端 f32, 直接交给 Base 模型, 不经过参考录音
#[cfg(any(qtts_engine, test))]
const SPEAKER_ROWS: &[u8] = include_bytes!("../../voices/qwen3-tts-0.6b-speakers.f32");
#[cfg(any(qtts_engine, test))]
const SPEAKER_DIM: usize = 1024;

/// 音色在表里的位置; 不认识的名字用第一个
fn voice_index(name: &str) -> usize {
    VOICES.iter().position(|(id, _)| *id == name).unwrap_or(0)
}

/// 音色的说话人向量 (0.6B)
#[cfg(any(qtts_engine, test))]
fn speaker_row(name: &str) -> Vec<f32> {
    let start = voice_index(name) * SPEAKER_DIM * 4;
    SPEAKER_ROWS[start..start + SPEAKER_DIM * 4]
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect()
}

/// 1.7B (绑定的 llama.cpp 只收参考录音): 官方音色是官方 0.6B CustomVoice 读的一段话, 社区音色是它们自带的参考录音, 次序同 VOICES。只有电脑用 1.7B
#[cfg(desktop)]
const VOICE_CLIPS: &[&[u8]] = &[
    include_bytes!("../../voices/zh_female.wav"),
    include_bytes!("../../voices/female.wav"),
    include_bytes!("../../voices/serena.wav"),
    include_bytes!("../../voices/vivian.wav"),
    include_bytes!("../../voices/ono_anna.wav"),
    include_bytes!("../../voices/sohee.wav"),
    include_bytes!("../../voices/en_female.wav"),
    include_bytes!("../../voices/ja_female.wav"),
    include_bytes!("../../voices/ko_female.wav"),
    include_bytes!("../../voices/ru_female.wav"),
    include_bytes!("../../voices/de_female.wav"),
    include_bytes!("../../voices/fr_female.wav"),
    include_bytes!("../../voices/es_female.wav"),
    include_bytes!("../../voices/it_female.wav"),
    include_bytes!("../../voices/pt_female.wav"),
    include_bytes!("../../voices/zh_male.wav"),
    include_bytes!("../../voices/male.wav"),
    include_bytes!("../../voices/uncle_fu.wav"),
    include_bytes!("../../voices/dylan.wav"),
    include_bytes!("../../voices/eric.wav"),
    include_bytes!("../../voices/ryan.wav"),
    include_bytes!("../../voices/aiden.wav"),
    include_bytes!("../../voices/en_male.wav"),
    include_bytes!("../../voices/ja_male.wav"),
    include_bytes!("../../voices/ko_male.wav"),
    include_bytes!("../../voices/ru_male.wav"),
    include_bytes!("../../voices/de_male.wav"),
    include_bytes!("../../voices/fr_male.wav"),
    include_bytes!("../../voices/es_male.wav"),
    include_bytes!("../../voices/it_male.wav"),
    include_bytes!("../../voices/pt_male.wav"),
];
#[cfg(not(desktop))]
const VOICE_CLIPS: &[&[u8]] = &[];

/// 参考录音的路径 (不存在或大小不对时写出), 给 1.7B 用; 手机不带录音, 返回 None
fn voice_file(root: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let index = voice_index(name);
    let Some(bytes) = VOICE_CLIPS.get(index) else {
        return Ok(None);
    };
    let dir = root.join("voices");
    let path = dir.join(format!("{}.wav", VOICES[index].1));
    if !std::fs::metadata(&path).is_ok_and(|m| m.len() == bytes.len() as u64) {
        std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;
        std::fs::write(&path, bytes).map_err(|e| format!("写入参考音色失败: {e}"))?;
    }
    Ok(Some(path))
}

fn spec(id: &str) -> Result<&'static ModelSpec, String> {
    MODELS
        .iter()
        .copied()
        .find(|m| m.id == id)
        .ok_or_else(|| format!("未知的模型: {id}"))
}

impl ModelSpec {
    fn total_size(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
}

/// 下载来源顺序: 中文界面先国内来源, 其他语言先 Hugging Face; 另一组作后备
pub(crate) fn source_urls(file: &ModelFile, prefer_cn: bool) -> Vec<&'static str> {
    let (first, second) = if prefer_cn {
        (file.urls_cn, file.urls_global)
    } else {
        (file.urls_global, file.urls_cn)
    };
    first.iter().chain(second).copied().collect()
}

// ---- 文件布局 ----

fn models_root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位数据目录: {e}"))?;
    Ok(dir.join(MODELS_DIR))
}

fn model_dir(root: &Path, id: &str) -> PathBuf {
    root.join(id)
}

fn part_path(dir: &Path, file: &ModelFile) -> PathBuf {
    dir.join(format!("{}.part", file.name))
}

/// 文件存在且大小对得上才算装好 (截断的模型文件会让原生库直接结束进程)
pub(crate) fn installed(root: &Path, spec: &ModelSpec) -> bool {
    let dir = model_dir(root, spec.id);
    spec.files
        .iter()
        .all(|f| std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size))
}

/// 还没装好, 但只缺 Android 的引擎库 (QTTS_ANDROID_ENGINE): 2.15 及以前装过语音模型的读者升级后就是这样
fn only_engine_missing(root: &Path, spec: &ModelSpec) -> bool {
    let dir = model_dir(root, spec.id);
    let complete =
        |f: &ModelFile| std::fs::metadata(dir.join(f.name)).is_ok_and(|m| m.len() == f.size);
    spec.files
        .iter()
        .any(|f| f.name == QTTS_ANDROID_ENGINE.name && !complete(f))
        && spec
            .files
            .iter()
            .filter(|f| f.name != QTTS_ANDROID_ENGINE.name)
            .all(complete)
}

/// 设备评估里算不算「已经在硬盘上」: 只缺引擎库 (6MB) 的语音模型也算, 不按整个模型的大小查剩余空间
fn on_disk(root: &Path, spec: &ModelSpec) -> bool {
    installed(root, spec) || only_engine_missing(root, spec)
}

/// 后台补引擎库的节流, 每次运行一份: 失败 (离线等) 后隔 TOP_UP_RETRY 由之后的状态查询再试;
/// 读者点了「停止下载」就这次运行不再自动补
#[derive(Clone, Copy, Debug, PartialEq)]
enum TopUp {
    Idle,
    Tried(Instant),
    Stopped,
}
const TOP_UP_RETRY: Duration = Duration::from_secs(5 * 60);
static TOP_UP: Mutex<TopUp> = Mutex::new(TopUp::Idle);

/// 查状态时: 只缺引擎库的语音模型在后台补下 (朗读要先看到模型装好才会用离线语音, 等读者自己发现再点下载, 升级后就一直是在线语音),
/// 返回这次状态里正在下载的模型。下载任务在返回前就登记好, 所以开始补的这一次状态就报告它在下载, 前端据此接上进度、下完刷新。
/// `run` 拿到登记好的任务去下载, 下完把结果发回。下好后测速与闪退记录保留 (模型没变)。
fn top_up_and_running(
    state: &mut TopUp,
    models: &[&'static ModelSpec],
    root: &Path,
    now: Instant,
    run: impl FnOnce(&'static ModelSpec, JobSender),
) -> Option<String> {
    let due = match *state {
        TopUp::Idle => true,
        TopUp::Tried(at) => now.duration_since(at) >= TOP_UP_RETRY,
        TopUp::Stopped => false,
    };
    if due && running_download().is_none() {
        if let Some(spec) = models
            .iter()
            .copied()
            .find(|m| m.req.qtts && only_engine_missing(root, m))
        {
            *state = TopUp::Tried(now);
            if let Ok((_, Some(tx))) = claim_download(spec, root) {
                run(spec, tx);
            }
        }
    }
    running_download()
}

/// 需要改写类型编号的文件确认已改好 (幂等; 每个文件每次运行只检查一次)。
/// 下载完成时已经改过, 这里兜住「改到一半应用被关」的情况。
fn ensure_retyped(dir: &Path, spec: &ModelSpec) -> Result<(), String> {
    static DONE: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
    for f in spec.files {
        let Some((from, to)) = f.retype else { continue };
        let path = dir.join(f.name);
        if DONE.lock().is_ok_and(|d| d.contains(&path)) {
            continue;
        }
        let n = gguf::retype(&path, from, to)?;
        if n > 0 {
            log::info!(
                "[local_llm] {}: retyped {n} tensors {from} -> {to}",
                spec.id
            );
        }
        if let Ok(mut d) = DONE.lock() {
            d.push(path);
        }
    }
    Ok(())
}

fn downloaded_bytes(root: &Path, spec: &ModelSpec) -> u64 {
    let dir = model_dir(root, spec.id);
    spec.files
        .iter()
        .map(|f| {
            let done = std::fs::metadata(dir.join(f.name))
                .map(|m| m.len())
                .unwrap_or(0);
            if done == f.size {
                done
            } else {
                std::fs::metadata(part_path(&dir, f))
                    .map(|m| m.len())
                    .unwrap_or(0)
                    .min(f.size)
            }
        })
        .sum()
}

// ---- 闪退标记与速度记录 ----

static ENGINE_BUSY: AtomicBool = AtomicBool::new(false);

fn marker_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.running"))
}

/// 上次合成没正常结束过一次 (可能只是进程被结束): 再有一次才算闪退
fn strike_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.interrupted"))
}

fn cpu_only_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.cpu-only"))
}

fn speed_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.speed"))
}

#[derive(Debug, PartialEq)]
pub(crate) enum CrashState {
    Clean,
    /// 上次在显卡上闪退: 已改用处理器, 可以继续用
    SteppedDown,
    /// 处理器上也闪退了: 停用到用户确认
    Crashed,
}

/// 检查上次留下的闪退标记 (本进程正在用引擎时不算)。显卡上的闪退自动降到处理器并清掉标记。
/// 处理器上的标记第一次出现时照常使用: 合成中进程被结束 (从最近任务划掉、系统回收、覆盖安装) 也会留下它,
/// 提前缓存在后台一跑几十分钟, 这很常见 (2026-12-12 实测覆盖安装后离线语音被停用)。连续第二次 (中间没有一次
/// 正常合成完) 才算闪退、停用到用户确认; 真正的闪退会重复出现。
pub(crate) fn settle_crash(root: &Path, id: &str) -> CrashState {
    if ENGINE_BUSY.load(Ordering::SeqCst) {
        return CrashState::Clean;
    }
    let marker = marker_path(root, id);
    let Ok(content) = std::fs::read_to_string(&marker) else {
        return CrashState::Clean;
    };
    if content.trim() == "gpu" && !cpu_only_path(root, id).exists() {
        let _ = std::fs::write(cpu_only_path(root, id), b"1");
        let _ = std::fs::remove_file(&marker);
        // 显卡上的速度不再适用
        let _ = std::fs::remove_file(speed_path(root, id));
        return CrashState::SteppedDown;
    }
    let strike = strike_path(root, id);
    if !strike.exists() {
        let _ = std::fs::write(&strike, b"1");
        let _ = std::fs::remove_file(&marker);
        return CrashState::Clean;
    }
    CrashState::Crashed
}

struct CrashGuard(PathBuf);

impl CrashGuard {
    fn arm(root: &Path, id: &str, gpu: bool) -> Self {
        let path = marker_path(root, id);
        ENGINE_BUSY.store(true, Ordering::SeqCst);
        // 写失败 (只读目录等) 不影响使用, 只是少了这层保护
        let _ = std::fs::write(&path, if gpu { "gpu" } else { "cpu" });
        Self(path)
    }
}

impl Drop for CrashGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        // 正常结束了一次: 之前那次中断不再算数
        let _ = std::fs::remove_file(self.0.with_extension("interrupted"));
        ENGINE_BUSY.store(false, Ordering::SeqCst);
    }
}

/// 应用正常退出时调用:
/// - 停下正在进行的推理并释放模型。llama.cpp 的 Metal 后端在进程退出时若还有模型没释放会直接 abort
///   (`GGML_ASSERT([rsets->data count] == 0)`, 2026-11-12 MacAir 实测), 表现为「退出时闪退」;
/// - 退出时恰好在推理的标记不算闪退。
pub fn shutdown(app: &AppHandle) {
    #[cfg(llm_engine)]
    {
        engine::cancel_all();
        tts::cancel_all();
        // 推理循环每个 token / 每帧检查一次取消, 很快就会放开锁
        tts::unload(None);
        #[cfg(qtts_engine)]
        qtts::unload(None);
        engine::unload(None);
    }
    if let Ok(root) = models_root(app) {
        for m in MODELS {
            let _ = std::fs::remove_file(marker_path(&root, m.id));
        }
    }
}

/// 速度记录的有效期: 过期后当作没测过, 重新用本机试一次。
/// 否则一次偏慢的测量会让本机模型永远让位给在线 (不再使用也就不再测速)。
const SPEED_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 3600);

/// 记录的速度: `<数值> <gpu|cpu>` (数值的含义随模型种类, 见 ModelStatus::speed)
fn read_speed(root: &Path, id: &str) -> Option<(f32, bool)> {
    let path = speed_path(root, id);
    let age = std::fs::metadata(&path)
        .ok()?
        .modified()
        .ok()?
        .elapsed()
        .unwrap_or_default();
    if age > SPEED_MAX_AGE {
        return None;
    }
    let text = std::fs::read_to_string(path).ok()?;
    let mut parts = text.split_whitespace();
    let tps: f32 = parts.next()?.parse().ok()?;
    (tps.is_finite() && tps > 0.0).then_some((tps, parts.next() == Some("gpu")))
}

/// 新测得的速度与旧值各占一半 (单次测量会受其他程序影响)
pub(crate) fn blend_speed(old: Option<f32>, new: f32) -> f32 {
    old.map_or(new, |o| (o + new) / 2.0)
}

// ---- 设备 ----

#[cfg(target_os = "android")]
fn perf_cores() -> usize {
    let freqs: Vec<u64> = (0..64)
        .map_while(|i| {
            std::fs::read_to_string(format!(
                "/sys/devices/system/cpu/cpu{i}/cpufreq/cpuinfo_max_freq"
            ))
            .ok()
        })
        .filter_map(|s| s.trim().parse().ok())
        .collect();
    device::perf_cores_from_freqs(&freqs)
}

#[cfg(target_os = "macos")]
fn perf_cores() -> usize {
    // Apple 芯片的性能核数; Intel Mac 没有这一项
    let mut n: i32 = 0;
    let mut len = std::mem::size_of::<i32>();
    let name = b"hw.perflevel0.physicalcpu\0";
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr() as *const _,
            &mut n as *mut i32 as *mut _,
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc == 0 && n > 0 {
        n as usize
    } else {
        0
    }
}

#[cfg(not(any(target_os = "android", target_os = "macos")))]
fn perf_cores() -> usize {
    0
}

/// 这台机器有几个逻辑核。安卓 / Linux 按系统里实际有的核算 (/sys/devices/system/cpu/present), 不按此刻分给本进程的:
/// 应用在后台被拉起时安卓只给它几个小核 (K30 Pro 熄屏时 3 个, 2026-12-12), 按那个算会把离线语音判成带不动
fn logical_cores() -> usize {
    #[cfg(any(target_os = "android", target_os = "linux"))]
    if let Some(n) = std::fs::read_to_string("/sys/devices/system/cpu/present")
        .ok()
        .and_then(|s| device::count_cpu_list(&s))
    {
        return n;
    }
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(0)
}

fn this_device(root: &Path) -> Device {
    #[cfg(target_arch = "x86_64")]
    let avx2 = Some(std::arch::is_x86_feature_detected!("avx2"));
    #[cfg(not(target_arch = "x86_64"))]
    let avx2: Option<bool> = None;
    Device {
        ram: crate::sys_info::total_memory(),
        logical_cores: logical_cores(),
        perf_cores: perf_cores(),
        avx2,
        mobile: MOBILE,
        free_disk: crate::sys_info::free_disk(root),
        // 编译期就能确定, 不必为了回答状态去初始化引擎
        gpu: cfg!(any(
            all(target_os = "macos", target_arch = "aarch64"),
            feature = "local-llm-vulkan"
        )),
        qtts: qtts_support(root),
        cpu: cpu_kind(),
    }
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
fn cpu_kind() -> device::CpuKind {
    device::CpuKind::AppleSilicon
}

#[cfg(target_arch = "x86_64")]
#[allow(unused_unsafe)]
fn cpu_kind() -> device::CpuKind {
    use std::arch::x86_64::{__cpuid, __cpuid_count};
    // CPUID 7.0 EDX 第 15 位: 大小核 (Intel 12 代起)
    let hybrid = unsafe { __cpuid(0).eax >= 7 && __cpuid_count(7, 0).edx & (1 << 15) != 0 };
    if hybrid {
        device::CpuKind::X86Hybrid
    } else {
        device::CpuKind::Other
    }
}

#[cfg(not(any(
    all(target_os = "macos", target_arch = "aarch64"),
    target_arch = "x86_64"
)))]
fn cpu_kind() -> device::CpuKind {
    device::CpuKind::Other
}

#[cfg(qtts_engine)]
fn qtts_support(root: &Path) -> QttsSupport {
    qtts::set_engine_dir(model_dir(root, QWEN3_TTS_PHONE.id));
    qtts::support()
}

#[cfg(not(qtts_engine))]
fn qtts_support(_root: &Path) -> QttsSupport {
    QttsSupport::Missing
}

/// 内存不宽裕 (手机, 或不足 12GB 的电脑): 翻译模型与语音模型不同时留在内存里
fn memory_is_tight(dev: &Device) -> bool {
    dev.mobile || dev.ram.is_none_or(|ram| ram < 11_500 << 20)
}

// ---- 状态 ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    id: &'static str,
    kind: &'static str,
    size: u64,
    installed: bool,
    /// 已下载的字节 (含未完成的半截文件, 可续传)
    downloaded: u64,
    /// 后台正在下载
    running: bool,
    /// 这台设备能否使用; 不能时 reasons 给出原因
    supported: bool,
    reasons: Vec<String>,
    /// 上次使用时应用意外退出, 已停用, 需用户确认再试
    crashed: bool,
    /// 实测速度, 还没用过为空: 翻译模型是 token/秒, 语音模型是「合成速度 ÷ 播放速度」(大于 1 才跟得上朗读)
    speed: Option<f32>,
    /// 实测时是否用了显卡
    gpu: Option<bool>,
    /// 对话模型: 这台设备推荐下载的那一个 (带得动的里面档位最合适的)
    recommended: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLlmStatus {
    /// 这个构建带不带引擎 (iOS 不带)
    available: bool,
    models: Vec<ModelStatus>,
    /// 对话模型在这台设备上的上下文大小 (token); 前端按它裁剪消息
    chat_ctx: u32,
}

#[tauri::command]
pub fn local_llm_status(app: AppHandle, lang: Option<String>) -> Result<LocalLlmStatus, String> {
    if !ENGINE_BUILT {
        return Ok(LocalLlmStatus {
            available: false,
            models: Vec::new(),
            chat_ctx: 0,
        });
    }
    let en = lang.as_deref() == Some("en");
    let root = models_root(&app)?;
    let dev = this_device(&root);
    let top_up_models: &[&'static ModelSpec] = if cfg!(target_os = "android") {
        MODELS
    } else {
        &[]
    };
    let running = top_up_and_running(
        &mut TOP_UP.lock().unwrap_or_else(|e| e.into_inner()),
        top_up_models,
        &root,
        Instant::now(),
        |spec, tx| {
            let app = app.clone();
            let root = root.clone();
            tauri::async_runtime::spawn(async move {
                let result = run_download(app, spec, root, None, true).await;
                if let Err(e) = &result {
                    log::warn!("[local_llm] voice engine top-up failed: {e}");
                }
                let _ = tx.send(Some(result));
            });
        },
    );
    // 推荐的对话模型: 不超过本机档位、且带得动的里面最大的一个
    let tier = device::chat_tier(&dev);
    let recommended = MODELS
        .iter()
        .filter(|m| {
            m.kind == "chat" && m.tier <= tier && device::assess(&dev, &m.req, true).is_empty()
        })
        .max_by_key(|m| m.tier)
        .map(|m| m.id);
    let models = MODELS
        .iter()
        .map(|m| {
            let is_installed = installed(&root, m);
            let concerns = device::assess(&dev, &m.req, on_disk(&root, m));
            let speed = read_speed(&root, m.id);
            ModelStatus {
                id: m.id,
                kind: m.kind,
                size: m.total_size(),
                installed: is_installed,
                downloaded: downloaded_bytes(&root, m),
                running: running.as_deref() == Some(m.id),
                supported: concerns.is_empty(),
                reasons: concerns.iter().map(|c| c.describe(en)).collect(),
                crashed: is_installed && settle_crash(&root, m.id) == CrashState::Crashed,
                speed: speed.map(|s| s.0),
                gpu: speed.map(|s| s.1),
                recommended: recommended == Some(m.id),
            }
        })
        .collect();
    Ok(LocalLlmStatus {
        available: true,
        models,
        chat_ctx: chat_ctx(QWEN35_2B.n_ctx),
    })
}

/// 用户确认再试一次: 清除闪退标记 (保留「只用处理器」的降级)
#[tauri::command]
pub fn local_llm_clear_crash(app: AppHandle, model: String) -> Result<(), String> {
    let root = models_root(&app)?;
    let id = spec(&model)?.id;
    for path in [marker_path(&root, id), strike_path(&root, id)] {
        if path.exists() {
            std::fs::remove_file(&path).map_err(|e| format!("清除失败: {e}"))?;
        }
    }
    Ok(())
}

// ---- 下载 ----

#[derive(Serialize, Clone)]
struct Progress {
    model: String,
    downloaded: u64,
    total: u64,
    phase: String,
}

type JobResult = Option<Result<(), String>>;
type JobSender = tokio::sync::watch::Sender<JobResult>;
type JobReceiver = tokio::sync::watch::Receiver<JobResult>;

struct DownloadJob {
    id: &'static str,
    /// 开始时模型已经在硬盘上、只缺引擎库 (升级后补下): 停下时只丢引擎库, 不删读者原有的模型
    had_model: bool,
    rx: JobReceiver,
}

impl DownloadJob {
    fn running(&self) -> bool {
        self.rx.borrow().is_none()
    }
}

/// 同一时间只有一个下载任务 (模型都是 GB 级, 并行只会互相拖慢); 重复点击接到正在进行的任务上
static DOWNLOAD_JOB: Mutex<Option<DownloadJob>> = Mutex::new(None);
/// 读者点了「停止下载」(local_llm_cancel_download): 下载循环看到就停; 开始新任务时清掉
static DOWNLOAD_CANCEL: AtomicBool = AtomicBool::new(false);

fn running_download() -> Option<String> {
    let job = DOWNLOAD_JOB.lock().ok()?;
    job.as_ref()
        .filter(|j| j.running())
        .map(|j| j.id.to_string())
}

/// 登记下载任务, 返回等结果的接收端; 新登记的另给发送端, 由调用方去下载、下完发结果。
/// 同一个模型已在下载时接到它上面, 别的模型在下载时拒绝。登记是同步的: 返回后 running_download 就看得到它
fn claim_download(
    spec: &'static ModelSpec,
    root: &Path,
) -> Result<(JobReceiver, Option<JobSender>), String> {
    let mut job = DOWNLOAD_JOB.lock().map_err(|_| "下载状态锁已损坏")?;
    if let Some(j) = job.as_ref().filter(|j| j.running()) {
        if j.id != spec.id {
            return Err("另一个模型正在下载，请等它完成".into());
        }
        return Ok((j.rx.clone(), None));
    }
    let (tx, rx) = tokio::sync::watch::channel(None);
    *job = Some(DownloadJob {
        id: spec.id,
        had_model: only_engine_missing(root, spec),
        rx: rx.clone(),
    });
    DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);
    Ok((rx, Some(tx)))
}

/// 下载模型; 进度经 `local-llm-progress` 事件推送。后台独立运行, 离开页面不中断。
#[tauri::command]
pub async fn local_llm_download(
    app: AppHandle,
    model: String,
    proxy: Option<String>,
    prefer_cn: Option<bool>,
) -> Result<(), String> {
    if !ENGINE_BUILT {
        return Err("此版本不支持本机模型".into());
    }
    let spec = spec(&model)?;
    let root = models_root(&app)?;
    if installed(&root, spec) {
        return Ok(());
    }
    let (mut rx, tx) = claim_download(spec, &root)?;
    if let Some(tx) = tx {
        tauri::async_runtime::spawn(async move {
            let result = run_download(app, spec, root, proxy, prefer_cn.unwrap_or(true)).await;
            let _ = tx.send(Some(result));
        });
    }
    let waited = rx.wait_for(|r| r.is_some()).await.ok().map(|r| r.clone());
    let result = waited.unwrap_or_else(|| rx.borrow().clone());
    result.unwrap_or_else(|| Err("下载任务意外结束".into()))
}

async fn run_download(
    app: AppHandle,
    spec: &'static ModelSpec,
    root: PathBuf,
    proxy: Option<String>,
    prefer_cn: bool,
) -> Result<(), String> {
    let dir = model_dir(&root, spec.id);
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let total = spec.total_size();
    let proxy = proxy.as_deref().and_then(normalize_proxy);
    let emit_progress = |downloaded: u64, phase: &str| {
        let _ = app.emit(
            "local-llm-progress",
            Progress {
                model: spec.id.into(),
                downloaded,
                total,
                phase: phase.into(),
            },
        );
    };
    emit_progress(downloaded_bytes(&root, spec), "connecting");

    let mut done_before: u64 = 0;
    // 只补了引擎库时模型没变, 测速与闪退记录留着
    let mut model_changed = false;
    for file in spec.files {
        let target = dir.join(file.name);
        if std::fs::metadata(&target).is_ok_and(|m| m.len() == file.size) {
            done_before += file.size;
            continue;
        }
        model_changed |= file.name != QTTS_ANDROID_ENGINE.name;
        let part = part_path(&dir, file);
        let base = done_before;
        let emit = {
            let app = app.clone();
            move |downloaded: u64, _file_total: u64, phase: &str| {
                let _ = app.emit(
                    "local-llm-progress",
                    Progress {
                        model: spec.id.into(),
                        downloaded: base + downloaded,
                        total,
                        phase: phase.into(),
                    },
                );
            }
        };
        // 每个来源都按「代理 → 直连」各试一次; 每次尝试都从已下载的位置接着下
        let mut errors: Vec<String> = Vec::new();
        let mut ok = false;
        'sources: for url in source_urls(file, prefer_cn) {
            let host = url.split('/').nth(2).unwrap_or(url);
            for route in download_routes(proxy.clone()) {
                match download_file(
                    &part,
                    url,
                    file.size,
                    file.sha256,
                    &route,
                    &emit,
                    &DOWNLOAD_CANCEL,
                )
                .await
                {
                    Ok(()) => {
                        ok = true;
                        break 'sources;
                    }
                    // 读者点了「停止下载」: 不再换来源、换线路重试
                    Err(e) if e == DOWNLOAD_CANCELLED => return Err(e),
                    Err(e) => errors.push(match &route {
                        Route::Proxy(_) => format!("{host} 经代理: {e}"),
                        Route::System => format!("{host} 经系统代理: {e}"),
                        Route::Direct => format!("{host} 直连: {e}"),
                    }),
                }
            }
        }
        if !ok {
            log::warn!("[local_llm] download failed: {}", errors.join("; "));
            let kept = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            let resume = if kept > 0 {
                format!("，已下的 {} MB 会保留，重试接着下", kept >> 20)
            } else {
                String::new()
            };
            let hint = if proxy.is_some() {
                "请检查「设置 › 网络」里的代理地址，或清空后重试"
            } else {
                "请检查网络后重试；也可在「设置 › 网络」填写代理"
            };
            return Err(format!("下载没完成{resume}。{hint}"));
        }
        // 已校验的文件改成正式名字; 新下载的模型重新测速、重新允许用显卡
        std::fs::rename(&part, &target).map_err(|e| format!("安装失败: {e}"))?;
        done_before += file.size;
    }
    // 改写放在改名之后: 改过的文件过不了原文件的摘要, 留在 .part 里会被当成坏文件重下
    ensure_retyped(&dir, spec)?;
    if model_changed {
        let _ = std::fs::remove_file(cpu_only_path(&root, spec.id));
        let _ = std::fs::remove_file(speed_path(&root, spec.id));
        let _ = std::fs::remove_file(marker_path(&root, spec.id));
    }
    emit_progress(total, "done");
    Ok(())
}

/// 离线朗读的缓存目录 (speech_cache.rs)
fn speech_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("无法定位缓存目录: {e}"))?
        .join("speech"))
}

/// API 语音 (百炼) 下载到的原始音频: 改语速时在本机重新变速, 不再付一次钱 (cloud_tts.rs)
pub(crate) fn cloud_speech_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("无法定位缓存目录: {e}"))?
        .join("speech-cloud"))
}

/// 朗读缓存 (离线语音 + API 语音的原始音频) 占了多少字节; clear = true 时先清空 (听书面板的「清除缓存」)
#[tauri::command]
pub async fn local_llm_speech_cache(app: AppHandle, clear: Option<bool>) -> Result<u64, String> {
    let dirs = [speech_cache_dir(&app)?, cloud_speech_cache_dir(&app)?];
    tauri::async_runtime::spawn_blocking(move || {
        if clear.unwrap_or(false) {
            dirs.iter().for_each(|d| speech_cache::clear(d));
        }
        dirs.iter().map(|d| speech_cache::size(d)).sum::<u64>()
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))
}

/// 停止正在进行的下载, 删掉没下完的部分 (已经装好的模型不动); 没在下载时只清掉留下的半截文件。
/// 发起下载的那次调用随之以 DOWNLOAD_CANCELLED 结束。
#[tauri::command]
pub async fn local_llm_cancel_download(app: AppHandle, model: String) -> Result<(), String> {
    let spec = spec(&model)?;
    if spec.req.qtts {
        // 读者停下了: 这次运行不再自动补引擎库 (否则停下后的下一次状态查询又开始下)
        *TOP_UP.lock().unwrap_or_else(|e| e.into_inner()) = TopUp::Stopped;
    }
    let running = {
        let job = DOWNLOAD_JOB.lock().map_err(|_| "下载状态锁已损坏")?;
        job.as_ref()
            .filter(|j| j.id == spec.id && j.running())
            .map(|j| (j.rx.clone(), j.had_model))
    };
    let keep_model = running.as_ref().is_some_and(|(_, had_model)| *had_model);
    if let Some((mut rx, _)) = running {
        DOWNLOAD_CANCEL.store(true, Ordering::SeqCst);
        // 等下载循环放下文件再删 (Windows 上开着的文件删不掉)
        let _ = rx.wait_for(|r| r.is_some()).await;
    }
    let root = models_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || discard_unfinished(&root, spec, keep_model))
        .await
        .map_err(|e| format!("任务失败: {e}"))?
}

/// 没下完的模型: 删掉它的目录 (半截文件, 以及几个文件里已经下好的那些); 已经装好的不动。
/// keep_model: 停下的是升级后补引擎库的那次下载, 模型 (几百 MB) 是读者原有的, 留着, 只丢引擎库的半截文件。
/// 其余情况 (新下载停在最后的引擎库, 或读者点「删除已下载的部分」) 整个删掉, 不留界面上删不掉的模型
fn discard_unfinished(root: &Path, spec: &ModelSpec, keep_model: bool) -> Result<(), String> {
    if installed(root, spec) {
        return Ok(());
    }
    let dir = model_dir(root, spec.id);
    if keep_model && only_engine_missing(root, spec) {
        let _ = std::fs::remove_file(part_path(&dir, &QTTS_ANDROID_ENGINE));
        return Ok(());
    }
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("删除失败: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub async fn local_llm_remove(app: AppHandle, model: String) -> Result<(), String> {
    let spec = spec(&model)?;
    if running_download().as_deref() == Some(spec.id) {
        return Err("正在下载，完成后才能删除".into());
    }
    let root = models_root(&app)?;
    // 删掉离线语音时它合成的缓存也一并删掉, 不留几百 MB
    let speech = (spec.kind == "tts")
        .then(|| speech_cache_dir(&app))
        .transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(llm_engine)]
        {
            engine::unload(Some(spec.id));
            tts::unload(Some(spec.id));
            #[cfg(qtts_engine)]
            qtts::unload(Some(spec.id));
        }
        for path in [
            marker_path(&root, spec.id),
            cpu_only_path(&root, spec.id),
            speed_path(&root, spec.id),
        ] {
            let _ = std::fs::remove_file(path);
        }
        if let Some(speech) = &speech {
            speech_cache::clear(speech);
        }
        let dir = model_dir(&root, spec.id);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).map_err(|e| format!("删除失败: {e}"))?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

// ---- 生成 ----

/// 经通道送回前端的事件: 若干段文本, 最后一条是统计。
/// 统计也走通道 (而不是命令的返回值): 通道消息与命令返回之间没有先后保证, 这样前端不会漏掉末尾的文本。
#[derive(Serialize, Clone)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum GenEvent {
    Piece {
        text: String,
    },
    Done {
        tokens: u32,
        prompt_tokens: u32,
        load_ms: u64,
        prompt_ms: u64,
        gen_ms: u64,
        gpu: bool,
        cancelled: bool,
    },
}

/// 对话模型实际使用的上下文: 手机上减半, 省内存, 读入提示词也更快
const fn chat_ctx(n_ctx: u32) -> u32 {
    if MOBILE {
        n_ctx / 2
    } else {
        n_ctx
    }
}

/// 对话模型的一条消息 (与前端的 AiMessage 同形)
#[derive(serde::Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// 取消一条请求 (`speech`: 朗读还是文字)。只取消这一条, 两边互不影响: 停止朗读不能截断正在翻译的段落,
/// 停掉回答不能打断朗读, 上一轮朗读收尾也不能带走新一轮已经排上的段落
#[tauri::command]
pub fn local_llm_cancel(request_id: u64, speech: bool) {
    #[cfg(llm_engine)]
    {
        if speech {
            tts::cancel(request_id);
        } else {
            engine::cancel(request_id);
        }
    }
    #[cfg(not(llm_engine))]
    let _ = (request_id, speech);
}

/// 立刻释放内存里的模型 (应用退到后台等)
#[tauri::command]
pub async fn local_llm_unload() -> Result<(), String> {
    #[cfg(llm_engine)]
    tauri::async_runtime::spawn_blocking(|| {
        engine::unload(None);
        tts::unload(None);
        #[cfg(qtts_engine)]
        qtts::unload(None);
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))?;
    Ok(())
}

/// 用本机模型生成一段回复, 文本经 `on_event` 逐段送回。`prompt` 是完整的用户消息 (提示词由前端拼)。
#[cfg(llm_engine)]
#[tauri::command]
pub async fn local_llm_generate(
    app: AppHandle,
    model: String,
    prompt: String,
    max_tokens: u32,
    request_id: u64,
    on_event: tauri::ipc::Channel<GenEvent>,
    messages: Option<Vec<ChatMessage>>,
    temperature: Option<f32>,
) -> Result<(), String> {
    let spec = spec(&model)?;
    if !matches!(spec.kind, "translate" | "chat") {
        return Err("这个模型不能生成文字".into());
    }
    let chat = spec.kind == "chat";
    // 对话模型收一串消息 (系统提示 + 多轮); 翻译模型只收一条用户消息
    let messages: Vec<(String, String)> = match messages.filter(|m| chat && !m.is_empty()) {
        Some(list) => list
            .into_iter()
            .filter(|m| {
                matches!(m.role.as_str(), "system" | "user" | "assistant")
                    && !m.content.trim().is_empty()
            })
            .map(|m| (m.role, m.content))
            .collect(),
        None => vec![("user".into(), prompt)],
    };
    if messages.is_empty() {
        return Err("没有可发送的内容".into());
    }
    let root = models_root(&app)?;
    if !installed(&root, spec) {
        return Err("模型还没有下载".into());
    }
    if settle_crash(&root, spec.id) == CrashState::Crashed {
        return Err(CRASHED_ERROR.into());
    }
    ensure_retyped(&model_dir(&root, spec.id), spec)?;
    let dev = this_device(&root);
    let request = engine::GenRequest {
        model_id: spec.id.into(),
        model_path: model_dir(&root, spec.id).join(spec.files[0].name),
        messages,
        // Qwen3.5: 空的思考块 = 不思考, 直接作答 (阅读助手要的是快)
        prefill: if chat { "<think>\n\n</think>\n\n" } else { "" },
        max_tokens: max_tokens.clamp(16, spec.n_ctx),
        n_ctx: if chat {
            chat_ctx(spec.n_ctx)
        } else {
            spec.n_ctx
        },
        threads: device::inference_threads(&dev),
        use_gpu: !cpu_only_path(&root, spec.id).exists(),
        request_id,
        exclusive: memory_is_tight(&dev),
        sampling: if chat {
            // Qwen3.5 不思考模式的推荐采样参数; 温度可由调用方指定 (翻译等要更稳)
            engine::Sampling {
                temperature: temperature.unwrap_or(0.7).clamp(0.0, 1.5),
                top_p: 0.8,
                top_k: 20,
                repeat_penalty: 1.05,
            }
        } else {
            // 混元翻译模型卡片推荐的采样参数
            engine::Sampling {
                temperature: 0.2,
                top_p: 0.6,
                top_k: 20,
                repeat_penalty: 1.05,
            }
        },
    };
    let pieces = on_event.clone();
    let stats = run_engine_task(move || {
        let _guard = CrashGuard::arm(&root, spec.id, request.use_gpu && engine::gpu_supported());
        let stats = engine::generate(&request, &mut |piece| {
            let _ = pieces.send(GenEvent::Piece {
                text: piece.to_string(),
            });
        })?;
        if !stats.cancelled && stats.tokens >= MIN_TOKENS_FOR_SPEED && stats.gen_ms > 0 {
            let tps = stats.tokens as f32 * 1000.0 / stats.gen_ms as f32;
            let old = read_speed(&root, spec.id)
                .filter(|(_, gpu)| *gpu == stats.gpu)
                .map(|s| s.0);
            let _ = std::fs::write(
                speed_path(&root, spec.id),
                format!(
                    "{:.1} {}",
                    blend_speed(old, tps),
                    if stats.gpu { "gpu" } else { "cpu" }
                ),
            );
        }
        Ok(stats)
    })
    .await?;
    schedule_idle_unload();
    let _ = on_event.send(GenEvent::Done {
        tokens: stats.tokens,
        prompt_tokens: stats.prompt_tokens,
        load_ms: stats.load_ms,
        prompt_ms: stats.prompt_ms,
        gen_ms: stats.gen_ms,
        gpu: stats.gpu,
        cancelled: stats.cancelled,
    });
    Ok(())
}

#[cfg(not(llm_engine))]
#[tauri::command]
pub async fn local_llm_generate(
    _app: AppHandle,
    _model: String,
    _prompt: String,
    _max_tokens: u32,
    _request_id: u64,
    _on_event: tauri::ipc::Channel<GenEvent>,
    _messages: Option<Vec<ChatMessage>>,
    _temperature: Option<f32>,
) -> Result<(), String> {
    Err("此版本不支持本机模型".into())
}

/// 用本机语音模型朗读一段文字, 返回 WAV (16-bit 单声道)。`voice` 是内置参考音色的名字;
/// `rate` 是语速倍数 (模型按自然语速合成, 之后变速不变调)。
#[cfg(llm_engine)]
#[tauri::command]
pub async fn local_llm_speak(
    app: AppHandle,
    model: String,
    text: String,
    lang: String,
    voice: String,
    rate: f32,
    request_id: u64,
    keep: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    let spec = spec(&model)?;
    if spec.kind != "tts" {
        return Err("这个模型不能朗读".into());
    }
    // 提前缓存 (speech_cache.rs): 合成过的直接读文件, 不排队等引擎; keep = false 只合成进缓存, 回传时长 (毫秒, u32 小端)
    let keep = keep.unwrap_or(true);
    let rate = rate.clamp(0.5, 3.0);
    let cache_dir = speech_cache_dir(&app)?;
    let cached = speech_cache::entry(&cache_dir, &model, &voice, &lang, rate, &text);
    if let Some(wav) = speech_cache::read(&cached) {
        return Ok(tauri::ipc::Response::new(if keep {
            wav
        } else {
            speech_cache::wav_ms(&wav).to_le_bytes().to_vec()
        }));
    }
    let root = models_root(&app)?;
    if !installed(&root, spec) {
        return Err("语音模型还没有下载".into());
    }
    if settle_crash(&root, spec.id) == CrashState::Crashed {
        return Err(CRASHED_ERROR.into());
    }
    let dev = this_device(&root);
    let dir = model_dir(&root, spec.id);
    let threads = if spec.req.qtts {
        device::qtts_threads(&dev)
    } else {
        device::inference_threads(&dev)
    };
    let exclusive = memory_is_tight(&dev);
    let synth: Box<dyn FnOnce() -> Result<(Vec<u8>, tts::TtsStats), String> + Send> =
        if spec.req.qtts {
            // 本机语音引擎 (qtts.rs): 只有带这个库的包能用, 其他平台的状态里这个模型本来就不可用
            #[cfg(qtts_engine)]
            {
                let request = qtts::QttsRequest {
                    model_id: spec.id.into(),
                    model_path: dir.join(spec.files[0].name),
                    mmproj_path: dir.join(spec.files[1].name),
                    max_streams: device::qtts_streams(&dev),
                    speaker: speaker_row(&voice),
                    voice,
                    text,
                    lang,
                    threads,
                    request_id,
                    exclusive,
                };
                Box::new(move || qtts::synthesize(&request))
            }
            #[cfg(not(qtts_engine))]
            return Err("这个版本没有带这个语音模型的引擎".into());
        } else {
            let request = tts::TtsRequest {
                model_id: spec.id.into(),
                model_path: dir.join(spec.files[0].name),
                mmproj_path: dir.join(spec.files[1].name),
                speaker_path: voice_file(&root, &voice)?,
                text,
                lang,
                threads,
                use_gpu: !cpu_only_path(&root, spec.id).exists(),
                request_id,
                exclusive,
            };
            Box::new(move || tts::synthesize(&request))
        };
    // 本机语音引擎库 (libqtts) 只用处理器
    let gpu = !spec.req.qtts && !cpu_only_path(&root, spec.id).exists() && engine::gpu_supported();
    let wav = run_engine_task(move || {
        let _guard = CrashGuard::arm(&root, spec.id, gpu);
        let (wav, stats) = synth()?;
        if stats.cancelled {
            return Err(CANCELLED_ERROR.into());
        }
        // 两秒以上的音频才记速度 (太短的不准): 合成速度 ÷ 播放速度。
        // 刚加载完的第一段不记: 它含预热, 偏慢 (M5 实测首段 1.0、之后 1.9), 会把够用的机器误判成跟不上。
        // 本机语音引擎库只记 15 秒以上的段: 按下播放后的第一段故意很短 (一两句, 早点出声), 句子组凑不满,
        // 单句只有约 0.9 倍; 跟不跟得上取决于之后的长段 (listenPlan 的 qwenPhone 分段)
        // 只记至少 4 组的段 (8 组是上限，普通段落经常只有 4–7 组): 凑不满 4 组的段 (段尾、短段) 每秒合成得少, 手机发热时只有 1.1 倍左右,
        // 记进去会把能流畅朗读的手机判成跟不上, 之后改用在线语音就再也不会重新测 (K30 实测 2026-12-12)
        let min_audio_ms = if spec.req.qtts { 15_000 } else { 2000 };
        let enough_streams = !spec.req.qtts || stats.streams >= device::QTTS_BASE_STREAMS;
        if stats.audio_ms >= min_audio_ms
            && enough_streams
            && stats.gen_ms > 0
            && stats.load_ms == 0
        {
            let factor = stats.audio_ms as f32 / stats.gen_ms as f32;
            let old = read_speed(&root, spec.id)
                .filter(|(_, gpu)| *gpu == stats.gpu)
                .map(|s| s.0);
            let _ = std::fs::write(
                speed_path(&root, spec.id),
                format!(
                    "{:.2} {}",
                    blend_speed(old, factor),
                    if stats.gpu { "gpu" } else { "cpu" }
                ),
            );
        }
        let wav = stretch::stretch_wav(wav, rate);
        speech_cache::write(&cache_dir, &cached, &wav);
        Ok(wav)
    })
    .await?;
    schedule_idle_unload();
    Ok(tauri::ipc::Response::new(if keep {
        wav
    } else {
        speech_cache::wav_ms(&wav).to_le_bytes().to_vec()
    }))
}

#[cfg(not(llm_engine))]
#[tauri::command]
pub async fn local_llm_speak(
    _app: AppHandle,
    _model: String,
    _text: String,
    _lang: String,
    _voice: String,
    _rate: f32,
    _request_id: u64,
    _keep: Option<bool>,
) -> Result<tauri::ipc::Response, String> {
    Err("此版本不支持本机模型".into())
}

/// 模型加载与推理放独立线程 (不占异步运行时), 原生库里的 panic 转成错误
#[cfg(llm_engine)]
async fn run_engine_task<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("lightread-llm".into())
        .stack_size(8 << 20)
        .spawn(move || {
            let _ = tx.send(std::panic::catch_unwind(std::panic::AssertUnwindSafe(task)));
        })
        .map_err(|e| format!("本机模型任务失败: {e}"))?;
    match rx.await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("本机模型任务失败: 引擎内部错误".into()),
        Err(e) => Err(format!("本机模型任务失败: {e}")),
    }
}

/// 起一个看门线程 (全程最多一个): 模型空闲够久就释放内存, 释放后线程结束
#[cfg(llm_engine)]
fn schedule_idle_unload() {
    static WATCHING: AtomicBool = AtomicBool::new(false);
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("lightread-llm-idle".into())
        .spawn(|| {
            loop {
                std::thread::sleep(std::time::Duration::from_secs(20));
                // 两个都要问到 (不能短路): 各自空闲够久就各自释放
                let text_loaded = engine::unload_if_idle(IDLE_UNLOAD_MS);
                let voice_loaded = tts::unload_if_idle(IDLE_UNLOAD_MS);
                #[cfg(qtts_engine)]
                let voice_loaded = qtts::unload_if_idle(IDLE_UNLOAD_MS) | voice_loaded;
                if !text_loaded && !voice_loaded {
                    break;
                }
            }
            WATCHING.store(false, Ordering::SeqCst);
        });
    if spawned.is_err() {
        WATCHING.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 闪退标记的测试共用进程级的「引擎正在用」标志, 不能并行
    static BUSY_TESTS: Mutex<()> = Mutex::new(());

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("lightread-llm-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn registry_is_well_formed() {
        for m in MODELS {
            assert!(!m.files.is_empty() && m.n_ctx >= 1024, "{}", m.id);
            assert!(m.id.is_ascii(), "id 用作文件名");
            for f in m.files {
                assert_eq!(f.sha256.len(), 64);
                assert!(f
                    .sha256
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
                assert!(f.size > 1 << 20);
                let urls = source_urls(f, true);
                assert!(urls.len() >= 2, "至少两个来源");
                assert!(urls
                    .iter()
                    .all(|u| u.starts_with("https://") && u.ends_with(f.name)));
                // Hugging Face 与其镜像固定到提交, 不跟着 main 变
                assert!(urls
                    .iter()
                    .filter(|u| u.contains("hf-mirror.com") || u.contains("huggingface.co"))
                    .all(|u| !u.contains("/resolve/main/")));
            }
        }
        assert!(spec("hy-mt2-1.8b-q4").is_ok());
        // 轻量翻译: 只给手机, 下载后改写类型编号 (与补丁里的 GGML_TYPE_STQ1_0 一致)
        assert!(!HY_MT2_LITE.req.desktop_ok && HY_MT2_LITE.req.mobile_ok);
        assert_eq!(HY_MT2_LITE.files[0].retype, Some((42, 43)));
        let patch = include_str!("../../vendor/patches/llama-cpp-stq1_0.patch");
        assert!(patch.contains("+        GGML_TYPE_STQ1_0  = 43,"));
        assert_eq!(MODELS.iter().filter(|m| m.kind == "translate").count(), 3);
        assert!(spec("hy-mt3-1.8b-q4").is_ok());
        assert!(spec("nope").is_err());
        for m in MODELS {
            assert_eq!(
                m.req.download,
                m.total_size(),
                "{}: 要求里的下载量与文件对不上",
                m.id
            );
            assert!(matches!(m.kind, "translate" | "tts" | "chat"));
        }
        // 语音模型: 主干在前, 声码器在后 (local_llm_speak 按这个顺序取)
        assert!(QWEN3_TTS.files[1].name.starts_with("mmproj-"));
        assert!(QWEN3_TTS_PHONE.files[1].name.contains(".mmproj-"));
        // 1.7B 只给有显卡加速的电脑; 0.6B 走 libqtts, 手机与电脑都提供 (电脑上要这个库, 见 device 的测试)
        assert!(
            QWEN3_TTS.req.desktop_ok
                && !QWEN3_TTS.req.mobile_ok
                && !QWEN3_TTS.req.qtts
                && QWEN3_TTS.req.needs_gpu
        );
        assert!(
            QWEN3_TTS_PHONE.req.mobile_ok
                && QWEN3_TTS_PHONE.req.desktop_ok
                && QWEN3_TTS_PHONE.req.qtts
                && !QWEN3_TTS_PHONE.req.needs_gpu
        );
        // Android 的语音引擎库随 0.6B 下载: 自家的固定地址 (路径带补丁摘要, 内容不变), 与 build-qtts-android.mjs 的缓存键一致
        let engine = &QTTS_ANDROID_ENGINE;
        assert!(
            engine.sha256.len() == 64 && engine.size > 1 << 20 && engine.urls_global.is_empty()
        );
        let patch = include_bytes!("../../vendor/patches/qtts-llama-a691b23.patch");
        let digest: String = <sha2::Sha256 as sha2::Digest>::digest(patch)
            .iter()
            .take(8)
            .map(|b| format!("{b:02x}"))
            .collect();
        assert_eq!(engine.urls_cn, &[format!("https://lightread-assets.jiangshu.ai/engines/qtts-android/a691b23-{digest}/libqtts.so").as_str()], "补丁变了: 先 node scripts/build-qtts-android.mjs --publish");
        // 对话模型: 三档各一个, 档位不重复
        let mut tiers: Vec<u8> = MODELS
            .iter()
            .filter(|m| m.kind == "chat")
            .map(|m| m.tier)
            .collect();
        tiers.sort_unstable();
        assert_eq!(tiers, vec![0, 1, 2]);
    }

    #[test]
    fn voices_map_saved_ids_to_official_speakers() {
        // 向量表: 每个音色一行, 都是有限值, 两两不同
        assert_eq!(SPEAKER_ROWS.len(), VOICES.len() * SPEAKER_DIM * 4);
        let rows: Vec<Vec<f32>> = VOICES.iter().map(|(id, _)| speaker_row(id)).collect();
        for (i, row) in rows.iter().enumerate() {
            assert!(row.len() == SPEAKER_DIM && row.iter().all(|v| v.is_finite()));
            let norm = row.iter().map(|v| v * v).sum::<f32>().sqrt();
            assert!((9.0..11.0).contains(&norm), "{} {norm}", VOICES[i].0);
            assert!(rows[..i].iter().all(|other| other != row));
        }
        // 早先的两个音色还在原来的 id 上; 不认识的名字用默认音色 (普通话女声)
        assert_eq!(VOICES[voice_index("female")].1, "female");
        assert_eq!(VOICES[voice_index("male")].1, "male");
        assert_eq!(speaker_row("someone"), speaker_row("zh_female"));
    }

    #[cfg(desktop)]
    #[test]
    fn reference_clips_are_written_once_and_repaired() {
        assert_eq!(VOICE_CLIPS.len(), VOICES.len());
        let root = temp_root();
        let path = voice_file(&root, "uncle_fu").unwrap().unwrap();
        assert!(path.ends_with("voices/uncle_fu.wav"));
        assert_eq!(&std::fs::read(&path).unwrap()[..4], b"RIFF");
        // 被截断的文件会重写; 不认识的名字用默认音色
        std::fs::write(&path, b"RIFF").unwrap();
        assert!(
            std::fs::read(voice_file(&root, "uncle_fu").unwrap().unwrap())
                .unwrap()
                .len()
                > 100_000
        );
        assert!(voice_file(&root, "someone")
            .unwrap()
            .unwrap()
            .ends_with("voices/zh_female.wav"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn source_order_follows_the_interface_language() {
        let f = &HY_MT2.files[0];
        assert!(source_urls(f, true)[0].contains("modelscope.cn"));
        assert!(source_urls(f, false)[0].contains("huggingface.co"));
        assert_eq!(source_urls(f, true).len(), source_urls(f, false).len());
    }

    #[test]
    fn stopping_a_download_removes_only_an_unfinished_model() {
        const TWO: ModelSpec = ModelSpec {
            id: "two",
            kind: "chat",
            n_ctx: 1024,
            tier: 0,
            req: Requirements::text(4, 1024),
            files: &[
                ModelFile {
                    name: "a.gguf",
                    size: 4,
                    sha256: "",
                    retype: None,
                    urls_cn: &[],
                    urls_global: &[],
                },
                ModelFile {
                    name: "b.gguf",
                    size: 4,
                    sha256: "",
                    retype: None,
                    urls_cn: &[],
                    urls_global: &[],
                },
            ],
        };
        let root = temp_root();
        // 第一个文件下好了, 第二个下到一半: 一起删掉, 下次从头下
        std::fs::create_dir_all(root.join("two")).unwrap();
        std::fs::write(root.join("two/a.gguf"), b"abcd").unwrap();
        std::fs::write(root.join("two/b.gguf.part"), b"ab").unwrap();
        assert_eq!(downloaded_bytes(&root, &TWO), 6);
        discard_unfinished(&root, &TWO, false).unwrap();
        assert!(!root.join("two").exists());
        assert_eq!(downloaded_bytes(&root, &TWO), 0);
        // 没下载过: 什么都不做
        discard_unfinished(&root, &TWO, false).unwrap();
        // 已经装好的不动
        std::fs::create_dir_all(root.join("two")).unwrap();
        std::fs::write(root.join("two/a.gguf"), b"abcd").unwrap();
        std::fs::write(root.join("two/b.gguf"), b"efgh").unwrap();
        discard_unfinished(&root, &TWO, false).unwrap();
        assert!(installed(&root, &TWO));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn installed_needs_the_exact_size() {
        const TINY: ModelSpec = ModelSpec {
            id: "tiny",
            kind: "translate",
            n_ctx: 1024,
            tier: 0,
            req: Requirements::text(4, 1024),
            files: &[ModelFile {
                name: "a.gguf",
                size: 4,
                sha256: "",
                retype: None,
                urls_cn: &[],
                urls_global: &[],
            }],
        };
        let root = temp_root();
        assert!(!installed(&root, &TINY));
        std::fs::create_dir_all(root.join("tiny")).unwrap();
        std::fs::write(root.join("tiny/a.gguf.part"), b"ab").unwrap();
        assert!(!installed(&root, &TINY));
        assert_eq!(downloaded_bytes(&root, &TINY), 2);
        std::fs::write(root.join("tiny/a.gguf"), b"abc").unwrap();
        assert!(!installed(&root, &TINY), "截断的文件不算装好");
        std::fs::write(root.join("tiny/a.gguf"), b"abcd").unwrap();
        assert!(installed(&root, &TINY));
        assert_eq!(downloaded_bytes(&root, &TINY), 4);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 只缺引擎库的语音模型 (一个模型文件 + Android 引擎库)
    const VOICE: ModelSpec = ModelSpec {
        id: "voice",
        kind: "tts",
        n_ctx: 1024,
        tier: 0,
        req: Requirements {
            qtts: true,
            ..Requirements::text(4, 1024)
        },
        files: &[
            ModelFile {
                name: "a.gguf",
                size: 4,
                sha256: "",
                retype: None,
                urls_cn: &[],
                urls_global: &[],
            },
            QTTS_ANDROID_ENGINE,
        ],
    };

    /// 下载任务是进程级的 (同一时间只有一个): 用到它的测试不能并行
    static DOWNLOAD_TESTS: Mutex<()> = Mutex::new(());

    /// 读者原有的模型文件在, 引擎库没有: 2.15 及以前装过语音模型的读者升级后就是这样
    fn upgraded_root() -> PathBuf {
        let root = temp_root();
        std::fs::create_dir_all(root.join("voice")).unwrap();
        std::fs::write(root.join("voice/a.gguf"), b"abcd").unwrap();
        root
    }

    /// 2.15 及以前装过语音模型的 Android 读者升级后只缺引擎库: 认得出这种状态, 停下补下时不删已有的模型;
    /// 读者点「删除已下载的部分」, 或新下载停在最后的引擎库, 照旧整个删掉 (界面上不留删不掉的模型)
    #[test]
    fn upgrade_missing_only_the_engine_keeps_the_model() {
        let root = temp_root();
        let dir = root.join("voice");
        std::fs::create_dir_all(&dir).unwrap();
        assert!(!only_engine_missing(&root, &VOICE), "模型本身没下");
        std::fs::write(dir.join("a.gguf"), b"abcd").unwrap();
        assert!(only_engine_missing(&root, &VOICE) && !installed(&root, &VOICE));
        std::fs::write(part_path(&dir, &QTTS_ANDROID_ENGINE), b"half").unwrap();
        discard_unfinished(&root, &VOICE, true).unwrap();
        assert!(dir.join("a.gguf").exists(), "停下补下引擎库不能删掉模型");
        assert!(!part_path(&dir, &QTTS_ANDROID_ENGINE).exists());
        discard_unfinished(&root, &VOICE, false).unwrap();
        assert!(
            !dir.exists(),
            "删除已下载的部分: 只缺引擎库的模型也整个删掉"
        );
        std::fs::create_dir_all(&dir).unwrap();
        discard_unfinished(&root, &VOICE, true).unwrap();
        assert!(!dir.exists(), "没下完的新模型照旧整个删掉");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 停下下载时留不留模型, 看的是开始下载时模型在不在: 新下载停在最后的引擎库也整个删掉
    #[test]
    fn a_download_remembers_whether_the_model_was_already_there() {
        let _serial = DOWNLOAD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let had_model = |root: &Path| {
            let (_rx, tx) = claim_download(&VOICE, root).unwrap();
            let had = DOWNLOAD_JOB.lock().unwrap().as_ref().unwrap().had_model;
            tx.unwrap().send(Some(Ok(()))).unwrap();
            had
        };
        let fresh = temp_root();
        assert!(!had_model(&fresh));
        let upgraded = upgraded_root();
        assert!(had_model(&upgraded));
        let _ = std::fs::remove_dir_all(&fresh);
        let _ = std::fs::remove_dir_all(&upgraded);
    }

    /// 升级后查状态时开始补引擎库: 开始补的这一次状态就报告它在下载 (前端只在看到「在下载」时接上进度、下完刷新;
    /// 先返回状态、后登记任务, 读者一直用在线语音, 直到自己打开设置或重启应用)
    #[test]
    fn the_status_that_starts_the_top_up_reports_it_running() {
        let _serial = DOWNLOAD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let root = upgraded_root();
        let mut state = TopUp::Idle;
        let mut started = None;
        let running =
            top_up_and_running(&mut state, &[&VOICE], &root, Instant::now(), |spec, tx| {
                started = Some((spec.id, tx))
            });
        assert_eq!(running.as_deref(), Some("voice"));
        let (id, tx) = started.expect("开始补下");
        assert_eq!(id, "voice");
        // 前端接上进度: 同一个模型的下载接到这个任务上, 不另开一个
        let (rx, again) = claim_download(&VOICE, &root).unwrap();
        assert!(again.is_none());
        tx.send(Some(Ok(()))).unwrap();
        assert_eq!(rx.borrow().clone(), Some(Ok(())), "接上的一方看得到下完");
        assert_eq!(running_download(), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 补下失败 (离线等) 后隔一段时间由之后的状态查询再试, 每秒查一次也不会每秒都下; 读者停下过就不再自动补
    #[test]
    fn a_failed_top_up_is_retried_later_but_not_on_every_poll() {
        let _serial = DOWNLOAD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let root = upgraded_root();
        let mut attempts = 0;
        let mut poll = |state: &mut TopUp, at: Instant| {
            top_up_and_running(state, &[&VOICE], &root, at, |_, tx| {
                attempts += 1;
                tx.send(Some(Err("offline".into()))).unwrap();
            })
        };
        let t0 = Instant::now();
        let mut state = TopUp::Idle;
        assert_eq!(poll(&mut state, t0), None, "失败了, 不在下载");
        for s in 1..TOP_UP_RETRY.as_secs() {
            poll(&mut state, t0 + Duration::from_secs(s));
        }
        poll(&mut state, t0 + TOP_UP_RETRY);
        drop(poll);
        assert_eq!(attempts, 2, "第一次 + 隔了 TOP_UP_RETRY 的一次");
        let mut stopped = TopUp::Stopped;
        top_up_and_running(
            &mut stopped,
            &[&VOICE],
            &root,
            t0 + TOP_UP_RETRY * 10,
            |_, _| panic!("读者停下过, 不再自动补"),
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    /// 剩余空间不够再下一整个模型, 但模型已经在、只缺 6MB 的引擎库: 照常提供, 不说「存储空间不足」
    #[test]
    fn low_disk_does_not_hide_a_model_missing_only_the_engine() {
        let dev = Device {
            ram: Some(8 << 30),
            logical_cores: 8,
            perf_cores: 4,
            mobile: true,
            free_disk: Some(100 << 20),
            qtts: QttsSupport::Ready,
            ..Device::default()
        };
        let root = upgraded_root();
        assert_eq!(
            device::assess(&dev, &VOICE.req, on_disk(&root, &VOICE)),
            vec![]
        );
        let fresh = temp_root();
        assert!(
            matches!(
                device::assess(&dev, &VOICE.req, on_disk(&fresh, &VOICE))[..],
                [device::Concern::LowDisk { .. }]
            ),
            "没下过的照旧要查空间"
        );
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&fresh);
    }

    #[test]
    fn gpu_crash_steps_down_to_cpu_then_cpu_crash_disables() {
        let _serial = BUSY_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let root = temp_root();
        assert_eq!(settle_crash(&root, "m"), CrashState::Clean);
        // 显卡上闪退: 留下标记
        std::fs::write(marker_path(&root, "m"), "gpu").unwrap();
        std::fs::write(speed_path(&root, "m"), "90.0 gpu").unwrap();
        assert_eq!(settle_crash(&root, "m"), CrashState::SteppedDown);
        assert!(cpu_only_path(&root, "m").exists());
        assert!(!marker_path(&root, "m").exists());
        assert!(read_speed(&root, "m").is_none(), "显卡的速度不再适用");
        assert_eq!(settle_crash(&root, "m"), CrashState::Clean);
        // 处理器上第一次没正常结束: 可能只是进程被结束, 照常用
        std::fs::write(marker_path(&root, "m"), "cpu").unwrap();
        assert_eq!(settle_crash(&root, "m"), CrashState::Clean);
        assert!(!marker_path(&root, "m").exists());
        // 中间没有正常合成完又一次: 停用
        std::fs::write(marker_path(&root, "m"), "cpu").unwrap();
        assert_eq!(settle_crash(&root, "m"), CrashState::Crashed);
        assert_eq!(
            settle_crash(&root, "m"),
            CrashState::Crashed,
            "重复检查不会自己解除"
        );
        // 已经降级过, 显卡标记也算闪退 (不会无限降级)
        std::fs::write(marker_path(&root, "m"), "gpu").unwrap();
        assert_eq!(settle_crash(&root, "m"), CrashState::Crashed);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn guard_marks_and_clears() {
        let _serial = BUSY_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let root = temp_root();
        {
            let _guard = CrashGuard::arm(&root, "g", true);
            assert_eq!(
                std::fs::read_to_string(marker_path(&root, "g")).unwrap(),
                "gpu"
            );
            assert_eq!(
                settle_crash(&root, "g"),
                CrashState::Clean,
                "本进程正在用时不算闪退"
            );
        }
        assert!(!marker_path(&root, "g").exists());
        // 中断过一次之后正常合成完: 那次中断不再算数, 下一次中断仍照常用
        std::fs::write(marker_path(&root, "g"), "cpu").unwrap();
        std::fs::write(cpu_only_path(&root, "g"), "1").unwrap();
        assert_eq!(settle_crash(&root, "g"), CrashState::Clean);
        assert!(strike_path(&root, "g").exists());
        drop(CrashGuard::arm(&root, "g", false));
        assert!(!strike_path(&root, "g").exists());
        std::fs::write(marker_path(&root, "g"), "cpu").unwrap();
        assert_eq!(settle_crash(&root, "g"), CrashState::Clean);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn speed_is_read_back_and_blended() {
        let root = temp_root();
        assert!(read_speed(&root, "s").is_none());
        std::fs::write(speed_path(&root, "s"), "61.5 cpu").unwrap();
        assert_eq!(read_speed(&root, "s"), Some((61.5, false)));
        std::fs::write(speed_path(&root, "s"), "garbage").unwrap();
        assert!(read_speed(&root, "s").is_none());
        assert_eq!(blend_speed(None, 40.0), 40.0);
        assert_eq!(blend_speed(Some(60.0), 40.0), 50.0);
        let _ = std::fs::remove_dir_all(&root);
    }
}
