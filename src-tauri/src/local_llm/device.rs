//! 本机模型的设备评估 (纯函数): 内存是否装得下、用几个线程、明显带不动的设备不提供下载。
//! 做法取自 pocketpal-ai-zh (内存上限 = min(60% 内存, 内存 − 1.2GB); 线程数 = 大核数)。
//! 真实速度下载后实测 (见 mod.rs 的速度记录), 这里只挡掉必然失败的情况。

/// 手机: 低于此总内存不提供 (系统与 WebView 已占去大半, 加载 1GB 模型会被系统杀掉)
const MOBILE_MIN_RAM: u64 = 5_500 << 20;
/// 桌面: 8GB 机器系统报告的总内存略少于 8GB
const DESKTOP_MIN_RAM: u64 = 7_300 << 20;
const MOBILE_MIN_CORES: usize = 8;
const DESKTOP_MIN_CORES: usize = 4;
/// 下载之外再留的磁盘余量
const DISK_HEADROOM: u64 = 512 << 20;

#[derive(Clone, Debug, Default)]
pub(crate) struct Device {
    pub ram: Option<u64>,
    pub logical_cores: usize,
    /// 大核数 (测不到时为 0)
    pub perf_cores: usize,
    pub avx2: Option<bool>,
    pub mobile: bool,
    pub free_disk: Option<u64>,
    /// 这个构建能把计算放到显卡 (Apple 芯片的 Metal, 或开了 Vulkan 的构建)
    pub gpu: bool,
    /// 本机语音引擎 libqtts (local_llm/qtts.rs) 在这台设备上的情况
    pub qtts: QttsSupport,
    /// 处理器的种类: 决定本机语音引擎用几个线程 (qtts_threads)
    pub cpu: CpuKind,
}

/// 与线程数有关的处理器种类 (每个目标平台只会遇到其中一部分)
#[allow(dead_code)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) enum CpuKind {
    #[default]
    Other,
    /// Apple 芯片的 Mac
    AppleSilicon,
    /// Intel 的大小核处理器 (12 代起的笔记本芯片等; CPUID 的 hybrid 标志)
    X86Hybrid,
}

/// 本机语音引擎 libqtts 的情况 (Android、Windows x64 与 Apple 芯片 Mac 的包带它)
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) enum QttsSupport {
    /// 包里没有这个库, 或加载失败
    #[default]
    Missing,
    /// 处理器缺快速计算程序要的指令 (ARM: 点积与半精度浮点, ARMv8.2; x86: AVX2 + FMA + F16C): 跟不上朗读
    SlowCpu,
    Ready,
}

/// 一个模型对设备的要求
#[derive(Clone, Copy, Debug)]
pub(crate) struct Requirements {
    /// 要下载的字节数
    pub download: u64,
    /// 加载后大约占用的内存
    pub memory: u64,
    /// 手机上是否提供
    pub mobile_ok: bool,
    /// 电脑上是否提供 (轻量翻译模型只有 ARM 的计算程序, 电脑用标准档)
    pub desktop_ok: bool,
    /// 只在有显卡加速的构建上提供 (仅处理器时跟不上)
    pub needs_gpu: bool,
    /// 手机的最低总内存 (0 = 用通用下限): 小模型放宽到 4GB 手机, 大模型收紧到 8GB
    pub mobile_min_ram: u64,
    pub mobile_min_ram_gb: u32,
    /// 桌面的最低总内存与线程数 (0 = 用通用下限)
    pub desktop_min_ram: u64,
    pub desktop_min_ram_gb: u32,
    pub desktop_min_cores: usize,
    /// 由手机语音引擎 libqtts.so 运行 (而不是绑定的 llama.cpp): 需要这个库和它的快速计算程序
    pub qtts: bool,
    /// 手机的最低大核数 (0 = 不限); 测不到大核时不拦
    pub mobile_min_perf_cores: usize,
}

impl Requirements {
    /// 文本模型: 内存按文件大小与上下文估算, 其余用通用下限
    pub const fn text(download: u64, n_ctx: u32) -> Self {
        Self {
            download,
            memory: memory_need(download, n_ctx),
            mobile_ok: true,
            desktop_ok: true,
            needs_gpu: false,
            mobile_min_ram: 0,
            mobile_min_ram_gb: 0,
            desktop_min_ram: 0,
            desktop_min_ram_gb: 8,
            desktop_min_cores: 0,
            qtts: false,
            mobile_min_perf_cores: 0,
        }
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Concern {
    /// 这类设备暂不提供 (手机上的大语音模型)
    NotOnMobile,
    /// 只给手机 (电脑上有更合适的一档)
    NotOnDesktop,
    /// 需要显卡加速, 这个版本在这台设备上没有
    NeedsGpu,
    /// 手机语音引擎没装进这个版本 (或加载失败)
    NoVoiceEngine,
    /// 处理器缺少手机语音引擎要的指令
    CpuTooOldForVoice,
    FewBigCores {
        have: usize,
        need: usize,
    },
    LowMemory {
        have: u64,
        need_gb: u32,
    },
    WontFit {
        need: u64,
        ceiling: u64,
    },
    FewCores {
        have: usize,
        need: usize,
    },
    NoAvx2,
    LowDisk {
        have: u64,
        need: u64,
    },
}

impl Concern {
    pub fn describe(&self, en: bool) -> String {
        let gb = |b: &u64| format!("{:.1}", *b as f64 / (1u64 << 30) as f64);
        match (self, en) {
            (Concern::NotOnMobile, false) => "手机上暂不提供，目前只支持电脑".into(),
            (Concern::NotOnMobile, true) => "not available on phones yet, computers only".into(),
            (Concern::NotOnDesktop, false) => "只提供给手机，电脑请用标准版".into(),
            (Concern::NotOnDesktop, true) => "phones only; computers use the standard model".into(),
            (Concern::NeedsGpu, false) => "需要显卡加速，目前只支持 Apple 芯片的 Mac".into(),
            (Concern::NeedsGpu, true) => {
                "needs GPU acceleration, currently Apple-silicon Macs only".into()
            }
            (Concern::NoVoiceEngine, false) => "这个版本没有带本机语音引擎".into(),
            (Concern::NoVoiceEngine, true) => {
                "this version does not include the on-device voice engine".into()
            }
            (Concern::CpuTooOldForVoice, false) => {
                "处理器较旧（不支持 ARMv8.2 点积指令），合成跟不上朗读".into()
            }
            (Concern::CpuTooOldForVoice, true) => {
                "the CPU is too old (no ARMv8.2 dot product) to keep up with reading".into()
            }
            (Concern::FewBigCores { have, need }, false) => {
                format!("处理器只有 {have} 个大核，至少需要 {need} 个")
            }
            (Concern::FewBigCores { have, need }, true) => {
                format!("only {have} performance cores, at least {need} needed")
            }
            (Concern::LowMemory { have, need_gb }, false) => {
                format!("内存 {} GB，至少需要 {need_gb} GB", gb(have))
            }
            (Concern::LowMemory { have, need_gb }, true) => {
                format!("{} GB of memory, at least {need_gb} GB needed", gb(have))
            }
            (Concern::WontFit { need, ceiling }, false) => format!(
                "模型约占 {} GB 内存，本机最多可用 {} GB",
                gb(need),
                gb(ceiling)
            ),
            (Concern::WontFit { need, ceiling }, true) => format!(
                "the model needs about {} GB of memory, this device can spare {} GB",
                gb(need),
                gb(ceiling)
            ),
            (Concern::FewCores { have, need }, false) => {
                format!("处理器只有 {have} 个线程，至少需要 {need} 个")
            }
            (Concern::FewCores { have, need }, true) => {
                format!("only {have} CPU threads, at least {need} needed")
            }
            (Concern::NoAvx2, false) => "处理器较旧（不支持 AVX2），速度跟不上".into(),
            (Concern::NoAvx2, true) => "the CPU is too old (no AVX2) to keep up".into(),
            (Concern::LowDisk { have, need }, false) => {
                format!("磁盘剩余 {} GB，至少需要 {} GB", gb(have), gb(need))
            }
            (Concern::LowDisk { have, need }, true) => format!(
                "{} GB of free disk space, at least {} GB needed",
                gb(have),
                gb(need)
            ),
        }
    }
}

/// 加载后大约占用的内存: 权重 (mmap 后基本全部驻留) + 上下文与计算缓冲
pub(crate) const fn memory_need(model_bytes: u64, n_ctx: u32) -> u64 {
    model_bytes + model_bytes / 8 + (n_ctx as u64) * (96 << 10)
}

/// 本机能让给模型的内存上限
pub(crate) fn memory_ceiling(ram: u64) -> u64 {
    let headroom = 1_200 << 20;
    (ram / 10 * 6).min(ram.saturating_sub(headroom))
}

/// 不提供下载的原因; 空 = 可以用。测不到的项不算问题。
/// `installed` 为真时不再检查磁盘 (文件已经在了)。
pub(crate) fn assess(dev: &Device, req: &Requirements, installed: bool) -> Vec<Concern> {
    let mut out = Vec::new();
    if dev.mobile && !req.mobile_ok {
        return vec![Concern::NotOnMobile];
    }
    if !dev.mobile && !req.desktop_ok {
        return vec![Concern::NotOnDesktop];
    }
    if req.needs_gpu && !dev.gpu {
        return vec![Concern::NeedsGpu];
    }
    if req.qtts {
        match dev.qtts {
            QttsSupport::Missing => return vec![Concern::NoVoiceEngine],
            // x86 缺的是 AVX2 一组指令, 沿用通用的说法
            QttsSupport::SlowCpu => {
                return vec![if dev.avx2.is_some() {
                    Concern::NoAvx2
                } else {
                    Concern::CpuTooOldForVoice
                }]
            }
            QttsSupport::Ready => {}
        }
    }
    let (min_ram, min_ram_gb, min_cores) = if dev.mobile {
        if req.mobile_min_ram > 0 {
            (req.mobile_min_ram, req.mobile_min_ram_gb, MOBILE_MIN_CORES)
        } else {
            (MOBILE_MIN_RAM, 6, MOBILE_MIN_CORES)
        }
    } else {
        (
            req.desktop_min_ram.max(DESKTOP_MIN_RAM),
            req.desktop_min_ram_gb.max(8),
            req.desktop_min_cores.max(DESKTOP_MIN_CORES),
        )
    };
    if let Some(ram) = dev.ram {
        if ram < min_ram {
            out.push(Concern::LowMemory {
                have: ram,
                need_gb: min_ram_gb,
            });
        } else if req.memory > memory_ceiling(ram) {
            out.push(Concern::WontFit {
                need: req.memory,
                ceiling: memory_ceiling(ram),
            });
        }
    }
    if dev.logical_cores > 0 && dev.logical_cores < min_cores {
        out.push(Concern::FewCores {
            have: dev.logical_cores,
            need: min_cores,
        });
    }
    let min_perf = if dev.mobile {
        req.mobile_min_perf_cores
    } else {
        0
    };
    if dev.perf_cores > 0 && dev.perf_cores < min_perf {
        out.push(Concern::FewBigCores {
            have: dev.perf_cores,
            need: min_perf,
        });
    }
    if dev.avx2 == Some(false) {
        out.push(Concern::NoAvx2);
    }
    if !installed {
        let need = req.download + DISK_HEADROOM;
        if let Some(have) = dev.free_disk.filter(|d| *d < need) {
            out.push(Concern::LowDisk { have, need });
        }
    }
    out
}

/// 对话模型按设备分的档: 0 = 轻量 (0.8B), 1 = 标准 (2B), 2 = 增强 (4B)。
/// 分档取自 pocketpal-ai-zh 的设备规则与 K30 Pro (骁龙 865, 4 线程) 实测:
/// 0.8B 很快, 2B 约 16 token/秒 (够用), 4B 约 7 token/秒 (能跑但慢, 手机上不作推荐)。
/// 电脑: 有显卡加速且 16GB 以上推荐 4B, 8GB 以上推荐 2B。
pub(crate) fn chat_tier(dev: &Device) -> u8 {
    let ram = dev.ram.unwrap_or(0);
    if dev.mobile {
        return if ram >= 7_300 << 20 { 1 } else { 0 };
    }
    if dev.gpu && ram >= 15_000 << 20 {
        2
    } else if ram >= DESKTOP_MIN_RAM {
        1
    } else {
        0
    }
}

/// 由各核心的最高频率数出大核: 高于最低一档的都算。频率全相同 (或读不到) 返回 0。
/// 内核的 CPU 列表 (如 `0-7`、`0-3,5,7`) 里有几个核; 读不懂返回 None
pub(crate) fn count_cpu_list(list: &str) -> Option<usize> {
    let mut n = 0;
    for part in list.trim().split(',').filter(|p| !p.is_empty()) {
        n += match part.split_once('-') {
            Some((a, b)) => {
                b.trim()
                    .parse::<usize>()
                    .ok()?
                    .checked_sub(a.trim().parse::<usize>().ok()?)?
                    + 1
            }
            None => part.trim().parse::<usize>().map(|_| 1).ok()?,
        };
    }
    (n > 0).then_some(n)
}

pub(crate) fn perf_cores_from_freqs(freqs: &[u64]) -> usize {
    let Some(min) = freqs.iter().copied().min() else {
        return 0;
    };
    let big = freqs.iter().filter(|f| **f > min).count();
    if big == freqs.len() {
        0
    } else {
        big
    }
}

/// 推理线程数: 有大小核就只用大核 (小核会拖慢整体); 否则用一半逻辑核。
/// 上限 8: 再多对 1–2B 的模型没有收益; 至少留一个核给界面。
pub(crate) fn inference_threads(dev: &Device) -> i32 {
    let logical = dev.logical_cores.max(1);
    let n = if dev.perf_cores >= 2 && dev.perf_cores < logical {
        dev.perf_cores
    } else {
        logical / 2
    };
    n.clamp(1, 8).min(logical.saturating_sub(1).max(1)) as i32
}

/// 4 组是原有并行度，也是长段测速需要的最少组数。增加上限不要求拆短句。
pub(crate) const QTTS_BASE_STREAMS: i32 = 4;

/// 并行组共用权重，但各有自己的 KV 缓存。只在能确认有 8 GB 级内存和至少
/// 4 个可用大核的手机上尝试库的上限；桌面保留各平台实测过的配置。
pub(crate) fn qtts_streams(dev: &Device) -> i32 {
    if dev.mobile
        && dev.qtts == QttsSupport::Ready
        && dev.ram.unwrap_or(0) >= 7_300 << 20
        && dev.perf_cores >= 4
        && qtts_threads(dev) >= 4
    {
        8
    } else {
        QTTS_BASE_STREAMS
    }
}

/// 本机语音引擎 (libqtts) 的线程数, 取自各平台实测 (4 组句子同步生成, 整段合成速度 ÷ 播放速度):
/// - Apple 芯片: 4 (M5 MacBook Air 约 7.3 倍; 声码器另有一个工作线程, 线程再多反而抢核);
/// - Intel 大小核: 全部逻辑核, 上限 16 (Surface Pro 9 i7-1265U 12 线程 3.3 倍; 只用大核明显更慢);
/// - 其余 (手机、普通 x86): 同 inference_threads, 手机是大核数 (K30 Pro 4 个, 1.7 倍),
///   带超线程的 4 核笔记本是 4 (i5-1035G1 1.78 倍)。
pub(crate) fn qtts_threads(dev: &Device) -> i32 {
    match dev.cpu {
        _ if dev.mobile => inference_threads(dev),
        CpuKind::AppleSilicon => 4.min(dev.logical_cores.max(1)) as i32,
        CpuKind::X86Hybrid => dev.logical_cores.clamp(1, 16) as i32,
        CpuKind::Other => inference_threads(dev),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HY_MT: Requirements = Requirements::text(1_133_080_448, 4096);
    /// 语音模型: 只在 12GB 以上、8 线程以上的电脑上提供
    const VOICE: Requirements = Requirements {
        download: 1_482_388_192,
        memory: 3_500 << 20,
        mobile_ok: false,
        desktop_ok: true,
        needs_gpu: true,
        mobile_min_ram: 0,
        mobile_min_ram_gb: 0,
        desktop_min_ram: 11_500 << 20,
        desktop_min_ram_gb: 12,
        desktop_min_cores: 8,
        qtts: false,
        mobile_min_perf_cores: 0,
    };

    fn dev(ram_gb: f64, cores: usize, mobile: bool) -> Device {
        Device {
            ram: Some((ram_gb * (1u64 << 30) as f64) as u64),
            logical_cores: cores,
            perf_cores: 0,
            avx2: None,
            mobile,
            free_disk: Some(50 << 30),
            gpu: true,
            qtts: QttsSupport::Missing,
            cpu: CpuKind::Other,
        }
    }

    #[test]
    fn capable_devices_pass() {
        assert!(assess(&dev(16.0, 10, false), &HY_MT, false).is_empty());
        // 8GB 笔记本 (系统报 7.8GB)、8GB 手机、6GB 手机 (系统报 5.6GB)
        assert!(assess(&dev(7.8, 8, false), &HY_MT, false).is_empty());
        assert!(assess(&dev(7.4, 8, true), &HY_MT, false).is_empty());
        assert!(assess(&dev(5.6, 8, true), &HY_MT, false).is_empty());
        // 测不到的项不拦
        assert!(assess(&Device::default(), &HY_MT, false).is_empty());
    }

    #[test]
    fn chat_models_are_tiered_by_device() {
        // 手机: 8GB 以上推荐 2B, 其余 0.8B; 手机不推荐 4B
        assert_eq!(chat_tier(&dev(11.3, 8, true)), 1);
        assert_eq!(chat_tier(&dev(5.6, 8, true)), 0);
        // 电脑: 16GB 且有显卡加速才推荐 4B
        assert_eq!(
            chat_tier(&Device {
                gpu: false,
                ..dev(16.0, 10, false)
            }),
            1
        );
        assert_eq!(chat_tier(&dev(16.0, 10, false)), 2);
        assert_eq!(chat_tier(&dev(8.0, 8, false)), 1);
        // 小模型放宽到 4GB 手机, 大模型要 8GB 手机
        let small = Requirements {
            mobile_min_ram: 3_300 << 20,
            mobile_min_ram_gb: 4,
            ..Requirements::text(532_517_120, 4096)
        };
        let large = Requirements {
            mobile_min_ram: 7_300 << 20,
            mobile_min_ram_gb: 8,
            ..Requirements::text(2_583_221_408, 4096)
        };
        assert!(assess(&dev(3.6, 8, true), &small, false).is_empty());
        assert_eq!(
            assess(&dev(5.6, 8, true), &large, false),
            vec![Concern::LowMemory {
                have: (5.6 * (1u64 << 30) as f64) as u64,
                need_gb: 8
            }]
        );
        assert!(assess(&dev(11.3, 8, true), &large, false).is_empty());
    }

    #[test]
    fn weak_devices_are_turned_away_with_reasons() {
        let c = assess(&dev(3.7, 8, true), &HY_MT, false);
        assert_eq!(
            c,
            vec![Concern::LowMemory {
                have: (3.7 * (1u64 << 30) as f64) as u64,
                need_gb: 6
            }]
        );
        assert!(c[0].describe(false).contains("至少需要 6 GB"));
        assert!(matches!(
            assess(&dev(4.0, 4, false), &HY_MT, false)[0],
            Concern::LowMemory { need_gb: 8, .. }
        ));
        assert_eq!(
            assess(&dev(8.0, 4, true), &HY_MT, false),
            vec![Concern::FewCores { have: 4, need: 8 }]
        );
        let mut old = dev(16.0, 4, false);
        old.avx2 = Some(false);
        assert_eq!(assess(&old, &HY_MT, false), vec![Concern::NoAvx2]);
    }

    #[test]
    fn a_model_bigger_than_the_ceiling_does_not_fit() {
        // 8GB 手机装不下 6GB 的模型 (上限 4.8GB)
        let c = assess(
            &dev(8.0, 8, true),
            &Requirements::text(6 << 30, 4096),
            false,
        );
        assert!(matches!(c[0], Concern::WontFit { .. }), "{c:?}");
        assert!(c[0].describe(true).contains("can spare 4.8 GB"));
    }

    #[test]
    fn a_heavier_model_raises_the_bar_and_can_skip_phones() {
        assert!(assess(&dev(16.0, 10, false), &VOICE, false).is_empty());
        assert_eq!(
            assess(&dev(12.0, 8, true), &VOICE, false),
            vec![Concern::NotOnMobile]
        );
        let c = assess(&dev(7.8, 8, false), &VOICE, false);
        assert!(
            matches!(c[0], Concern::LowMemory { need_gb: 12, .. }),
            "{c:?}"
        );
        assert_eq!(
            assess(&dev(16.0, 4, false), &VOICE, false),
            vec![Concern::FewCores { have: 4, need: 8 }]
        );
        // 没有显卡加速的构建 (Windows、Intel Mac): 语音不提供, 翻译照常
        let mut cpu_only = dev(32.0, 16, false);
        cpu_only.gpu = false;
        assert_eq!(assess(&cpu_only, &VOICE, false), vec![Concern::NeedsGpu]);
        assert!(assess(&cpu_only, &VOICE, false)[0]
            .describe(false)
            .contains("Apple 芯片"));
        assert!(assess(&cpu_only, &HY_MT, false).is_empty());
        // 通用下限照旧适用于普通模型
        assert!(assess(&dev(7.8, 4, false), &HY_MT, false).is_empty());
    }

    #[test]
    fn disk_is_only_checked_before_download() {
        let mut d = dev(16.0, 8, false);
        d.free_disk = Some(1 << 30);
        assert!(matches!(
            assess(&d, &HY_MT, false)[0],
            Concern::LowDisk { .. }
        ));
        assert!(assess(&d, &HY_MT, true).is_empty());
    }

    #[test]
    fn cpu_lists_count_every_core() {
        assert_eq!(count_cpu_list("0-7\n"), Some(8));
        assert_eq!(count_cpu_list("0-3,5,7"), Some(6));
        assert_eq!(count_cpu_list("0"), Some(1));
        assert_eq!(count_cpu_list(""), None);
        assert_eq!(count_cpu_list("x-7"), None);
        assert_eq!(count_cpu_list("7-3"), None);
    }

    #[test]
    fn threads_follow_big_cores() {
        // 骁龙 1+3+4: 4 个大核
        assert_eq!(
            perf_cores_from_freqs(&[1800, 1800, 1800, 1800, 2400, 2400, 2400, 2840]),
            4
        );
        assert_eq!(perf_cores_from_freqs(&[2400; 8]), 0);
        assert_eq!(perf_cores_from_freqs(&[]), 0);
        let mut d = dev(8.0, 8, true);
        d.perf_cores = 4;
        assert_eq!(inference_threads(&d), 4);
        d.perf_cores = 0;
        assert_eq!(inference_threads(&d), 4);
        assert_eq!(inference_threads(&dev(32.0, 32, false)), 8);
        assert_eq!(inference_threads(&dev(8.0, 2, false)), 1);
        assert_eq!(inference_threads(&Device::default()), 1);
    }

    /// 轻量翻译 (Hy-MT2 1.25bit, 0.44GB): 4GB 手机也提供, 电脑一律不提供 (x86 上没有快的计算程序)
    #[test]
    fn lite_translation_is_for_phones_only() {
        const LITE: Requirements = Requirements {
            mobile_min_ram: 3_300 << 20,
            mobile_min_ram_gb: 4,
            desktop_ok: false,
            ..Requirements::text(461_860_800, 4096)
        };
        assert!(assess(&dev(3.7, 8, true), &LITE, false).is_empty());
        assert!(assess(&dev(5.6, 8, true), &LITE, false).is_empty());
        // 标准档在 4GB 手机上不提供
        assert!(!assess(&dev(3.7, 8, true), &HY_MT, false).is_empty());
        assert_eq!(
            assess(&dev(16.0, 10, false), &LITE, false),
            vec![Concern::NotOnDesktop]
        );
        assert!(matches!(
            assess(&dev(2.8, 8, true), &LITE, false)[0],
            Concern::LowMemory { need_gb: 4, .. }
        ));
    }

    #[test]
    fn qtts_parallelism_depends_on_phone_resources() {
        let phone = Device {
            perf_cores: 4,
            qtts: QttsSupport::Ready,
            ..dev(7.4, 8, true)
        };
        assert_eq!(qtts_streams(&phone), 8);
        assert_eq!(qtts_threads(&phone), 4);
        assert_eq!(
            qtts_streams(&Device {
                perf_cores: 5,
                ram: Some(12 << 30),
                ..phone.clone()
            }),
            8
        );
        for limited in [
            Device {
                ram: Some((7_300 << 20) - 1),
                ..phone.clone()
            },
            Device {
                ram: None,
                ..phone.clone()
            },
            Device {
                perf_cores: 0,
                ..phone.clone()
            },
            Device {
                perf_cores: 3,
                ..phone.clone()
            },
            Device {
                logical_cores: 4,
                ..phone.clone()
            },
            Device {
                qtts: QttsSupport::SlowCpu,
                ..phone.clone()
            },
            Device {
                qtts: QttsSupport::Missing,
                ..phone.clone()
            },
            Device {
                mobile: false,
                ..phone.clone()
            },
        ] {
            assert_eq!(qtts_streams(&limited), 4, "{limited:?}");
        }
    }

    /// 手机语音 (Qwen3-TTS 0.6B 经 libqtts.so): 只给手机; 要库在、处理器有点积与半精度指令、4 个大核、6GB 内存
    #[test]
    fn phone_voice_needs_the_engine_big_cores_and_memory() {
        const PHONE_VOICE: Requirements = Requirements {
            memory: 2_200 << 20,
            mobile_min_ram: 5_500 << 20,
            mobile_min_ram_gb: 6,
            desktop_ok: false,
            qtts: true,
            mobile_min_perf_cores: 4,
            ..Requirements::text(762_152_800, 2048)
        };
        // K30 Pro: 骁龙 865 (1+3+4), 8GB
        let k30 = Device {
            perf_cores: 4,
            qtts: QttsSupport::Ready,
            ..dev(7.4, 8, true)
        };
        assert!(assess(&k30, &PHONE_VOICE, false).is_empty());
        assert_eq!(inference_threads(&k30), 4);
        // 6GB 手机 (系统报 5.6GB) 也可以; 4GB 不行
        assert!(assess(
            &Device {
                ram: Some((5.6 * (1u64 << 30) as f64) as u64),
                ..k30.clone()
            },
            &PHONE_VOICE,
            false
        )
        .is_empty());
        let small = Device {
            ram: Some((3.7 * (1u64 << 30) as f64) as u64),
            ..k30.clone()
        };
        assert!(matches!(
            assess(&small, &PHONE_VOICE, false)[0],
            Concern::LowMemory { need_gb: 6, .. }
        ));
        // 2 个大核 (2+6 的中端芯片)
        assert_eq!(
            assess(
                &Device {
                    perf_cores: 2,
                    ..k30.clone()
                },
                &PHONE_VOICE,
                false
            ),
            vec![Concern::FewBigCores { have: 2, need: 4 }]
        );
        // 库没装进包 / 处理器太旧: 只给这一条原因
        assert_eq!(
            assess(
                &Device {
                    qtts: QttsSupport::Missing,
                    ..k30.clone()
                },
                &PHONE_VOICE,
                false
            ),
            vec![Concern::NoVoiceEngine]
        );
        let old = assess(
            &Device {
                qtts: QttsSupport::SlowCpu,
                ..k30.clone()
            },
            &PHONE_VOICE,
            false,
        );
        assert_eq!(old, vec![Concern::CpuTooOldForVoice]);
        assert!(old[0].describe(false).contains("ARMv8.2"));
        // 其他模型不看这个库
        assert!(assess(
            &Device {
                qtts: QttsSupport::Missing,
                ..k30
            },
            &HY_MT,
            false
        )
        .is_empty());
    }

    /// 电脑上的同一个语音模型 (mod.rs 的 QWEN3_TTS_PHONE): 要库在、处理器够新、8GB 内存、8 个线程
    #[test]
    fn desktop_voice_runs_on_capable_cpus_with_measured_threads() {
        // 登记表里的那一项 (mod.rs)
        const DESKTOP_VOICE: Requirements = super::super::QWEN3_TTS_PHONE.req;
        // Surface Pro 9: i7-1265U (2 大核 + 8 小核, 12 线程), 16GB: 全部 12 个逻辑核
        let surface = Device {
            avx2: Some(true),
            gpu: false,
            qtts: QttsSupport::Ready,
            cpu: CpuKind::X86Hybrid,
            ..dev(15.7, 12, false)
        };
        assert!(assess(&surface, &DESKTOP_VOICE, false).is_empty());
        assert_eq!(qtts_threads(&surface), 12);
        assert_eq!(
            qtts_threads(&Device {
                logical_cores: 32,
                ..surface.clone()
            }),
            16
        );
        // Win10 笔记本: i5-1035G1 (4 核 8 线程, 没有大小核), 8GB: 4 线程
        let ice_lake = Device {
            avx2: Some(true),
            gpu: false,
            qtts: QttsSupport::Ready,
            ..dev(7.8, 8, false)
        };
        assert!(assess(&ice_lake, &DESKTOP_VOICE, false).is_empty());
        assert_eq!(qtts_threads(&ice_lake), 4);
        // M5 MacBook Air (4 大核 + 6 小核): 4 线程; M1 (4 + 4) 也是 4
        let m5 = Device {
            perf_cores: 4,
            qtts: QttsSupport::Ready,
            cpu: CpuKind::AppleSilicon,
            ..dev(16.0, 10, false)
        };
        assert!(assess(&m5, &DESKTOP_VOICE, false).is_empty());
        assert_eq!(qtts_threads(&m5), 4);
        assert_eq!(
            qtts_threads(&Device {
                perf_cores: 8,
                logical_cores: 12,
                ..m5.clone()
            }),
            4
        );
        // 手机照旧按大核
        let k30 = Device {
            perf_cores: 4,
            qtts: QttsSupport::Ready,
            ..dev(7.4, 8, true)
        };
        assert_eq!(qtts_threads(&k30), 4);
        // 4 核 4 线程的旧笔记本、4GB 内存的电脑不提供
        assert_eq!(
            assess(
                &Device {
                    logical_cores: 4,
                    ..ice_lake.clone()
                },
                &DESKTOP_VOICE,
                false
            ),
            vec![Concern::FewCores { have: 4, need: 8 }]
        );
        assert!(matches!(
            assess(
                &Device {
                    ram: Some(4 << 30),
                    ..ice_lake.clone()
                },
                &DESKTOP_VOICE,
                false
            )[0],
            Concern::LowMemory { need_gb: 8, .. }
        ));
        // x86 处理器缺 AVX2: 说 AVX2, 不说 ARM 的指令
        let old = assess(
            &Device {
                qtts: QttsSupport::SlowCpu,
                ..ice_lake.clone()
            },
            &DESKTOP_VOICE,
            false,
        );
        assert_eq!(old, vec![Concern::NoAvx2]);
        // 包里没有库 (Linux 桌面、Intel Mac、Windows ARM)
        assert_eq!(
            assess(
                &Device {
                    qtts: QttsSupport::Missing,
                    ..m5
                },
                &DESKTOP_VOICE,
                false
            ),
            vec![Concern::NoVoiceEngine]
        );
    }
}
