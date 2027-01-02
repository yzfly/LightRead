//! Android 包里 llama.cpp 的动态库清单 (Cargo.toml 的 dynamic-backends)。三处共用这一份:
//! build.rs 把它们放进 APK 的 jniLibs, engine.rs 运行时按顺序加载处理器后端,
//! scripts/apk-layout.mjs 读这个文件, 打包后查 APK 里齐不齐 (缺了不让出包)。

/// 处理器后端, 由新到旧 (ggml 的 Android 变体名, 文件是 libggml-cpu-<名>.so)。运行时从第一份试起:
/// 处理器不支持的那份, ggml 加载时打分为 0 不用; 最后一份 armv8.0 哪台 arm64 手机都能用。
/// - armv8.6_1: 点积 + 半精度 + int8 矩阵乘 (i8mm, 2022 年起的 Cortex-X2 / A710 / A510)
/// - armv8.2_2: 点积 + 半精度 (Cortex-A55 / A75 起, 如骁龙 845–888, K30 Pro 的 865)
/// - armv8.0_1: 基本 NEON (Cortex-A53 / A73 时代)
/// 没带 ggml 的 armv9 (SVE) 几份: 手机上的 SVE 只有 128 位, 不比 NEON 快, 这些手机用 armv8.6_1。
pub const CPU_VARIANTS: &[&str] = &[
    "android_armv8.6_1",
    "android_armv8.2_2",
    "android_armv8.0_1",
];

/// 应用主库链接的 llama.cpp 动态库: APK 里缺了哪个, 应用启动就崩溃
pub const LINKED_LIBS: &[&str] = &["libllama.so", "libggml.so", "libggml-base.so", "libmtmd.so"];
