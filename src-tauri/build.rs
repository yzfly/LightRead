#[path = "src/local_llm/android_libs.rs"]
#[allow(dead_code)]
mod android_libs;

fn main() {
    // 本机模型引擎 (src/local_llm) 进哪些包: 开了 local-llm 特性, 且目标是 macOS / Windows / Android。
    // Linux 桌面与 iOS 不带的原因见 src/local_llm/mod.rs; Cargo.toml 里 llama-cpp-2 的依赖表与这里保持一致。
    println!("cargo:rustc-check-cfg=cfg(llm_engine)");
    println!("cargo:rustc-check-cfg=cfg(qtts_engine)");
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    // ocr-rs 的外部静态 MNN 需要由应用补齐目标平台依赖。
    match target_os.as_str() {
        "android" => {
            println!("cargo:rustc-link-lib=static=c++abi");
            println!("cargo:rustc-link-lib=android");
        }
        "ios" => {
            for framework in [
                "Foundation",
                "CoreFoundation",
                "UIKit",
                "Metal",
                "MetalPerformanceShaders",
            ] {
                println!("cargo:rustc-link-lib=framework={framework}");
            }
            println!("cargo:rustc-link-lib=objc");
        }
        "macos" => println!("cargo:rustc-link-lib=framework=Foundation"),
        _ => {}
    }
    if std::env::var_os("CARGO_FEATURE_LOCAL_LLM").is_some()
        && matches!(target_os.as_str(), "macos" | "windows" | "android")
    {
        println!("cargo:rustc-cfg=llm_engine");
        // 本机语音引擎 (src/local_llm/qtts.rs, 运行时加载的动态库): Android 的 libqtts.so、Windows x64 的 qtts.dll、
        // Apple 芯片 Mac 的 libqtts.dylib (库由 scripts/build-qtts-*.mjs 编出, 随包分发)
        let target_arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
        if target_os == "android"
            || matches!(
                (target_os.as_str(), target_arch.as_str()),
                ("windows", "x86_64") | ("macos", "aarch64")
            )
        {
            println!("cargo:rustc-cfg=qtts_engine");
        }
        if target_os == "android" && target_arch == "aarch64" {
            copy_llama_android_libs();
        }
    }
    tauri_build::build()
}

/// Android 上 llama.cpp 是动态库 (Cargo.toml 的 dynamic-backends): 把它们放进 Gradle 工程的 jniLibs,
/// tauri android build 接着打包时一起进 APK。清单在 src/local_llm/android_libs.rs;
/// 打包后 scripts/build-android.mjs 查 APK 里齐不齐, 缺了不让出包 (主库链接的那几个缺了应用一启动就崩溃)。
/// 没有 gen/android (只是 cargo check / 单独编库) 时不放。
fn copy_llama_android_libs() {
    use std::path::{Path, PathBuf};
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let project = manifest.join("gen/android/app/src/main");
    println!("cargo:rerun-if-changed=src/local_llm/android_libs.rs");
    // 盯住放进去的库: 还没有 gen/android 或库被清掉时路径不存在, cargo 每次都重跑本脚本, 工程建好后的那次构建就会放进去
    println!(
        "cargo:rerun-if-changed={}",
        project.join("jniLibs/arm64-v8a/libllama.so").display()
    );
    if !project.is_dir() {
        return;
    }
    // llama-cpp-sys-2 (links = "llama") 给出的处理器后端目录; 主库链接的库在它旁边的 lib/
    let backends = PathBuf::from(
        std::env::var("DEP_LLAMA_BACKENDS_DIR")
            .expect("llama-cpp-sys-2 没有给出 backends_dir: Android 依赖表要开 dynamic-backends"),
    );
    let lib = backends
        .parent()
        .expect("backends dir has a parent")
        .join("lib");
    let dest = project.join("jniLibs/arm64-v8a");
    std::fs::create_dir_all(&dest).expect("create jniLibs");
    let strip = llvm_strip();
    let files = android_libs::LINKED_LIBS
        .iter()
        .map(|name| lib.join(name))
        .chain(
            android_libs::CPU_VARIANTS
                .iter()
                .map(|v| backends.join(format!("libggml-cpu-{v}.so"))),
        );
    for source in files {
        let name = source.file_name().expect("library file name").to_owned();
        let target = dest.join(&name);
        assert!(source.is_file(), "llama.cpp 没有编出 {}", source.display());
        // 目标被删了 (清理工程) 也要重新放: 对不存在的路径 cargo 每次都重跑本脚本
        println!("cargo:rerun-if-changed={}", source.display());
        println!("cargo:rerun-if-changed={}", target.display());
        // 去掉符号表 (llama.cpp 的 Release 版也留着, libllama.so 因此 35MB → 3.6MB); 没有 NDK 的 strip 时原样复制
        let stripped = strip.as_deref().is_some_and(|tool| {
            std::process::Command::new(tool)
                .arg("--strip-unneeded")
                .arg("-o")
                .arg(&target)
                .arg(&source)
                .status()
                .is_ok_and(|s| s.success())
        });
        if !stripped {
            std::fs::copy(&source, &target)
                .unwrap_or_else(|e| panic!("复制 {} 失败: {e}", source.display()));
        }
    }

    fn llvm_strip() -> Option<PathBuf> {
        let host = if cfg!(target_os = "macos") {
            "darwin-x86_64"
        } else if cfg!(target_os = "windows") {
            "windows-x86_64"
        } else {
            "linux-x86_64"
        };
        let exe = if cfg!(target_os = "windows") {
            "llvm-strip.exe"
        } else {
            "llvm-strip"
        };
        let in_ndk = |ndk: &Path| {
            ndk.join("toolchains/llvm/prebuilt")
                .join(host)
                .join("bin")
                .join(exe)
        };
        for var in [
            "ANDROID_NDK_HOME",
            "NDK_HOME",
            "ANDROID_NDK_ROOT",
            "ANDROID_NDK",
        ] {
            if let Some(ndk) = std::env::var_os(var) {
                let tool = in_ndk(Path::new(&ndk));
                if tool.is_file() {
                    return Some(tool);
                }
            }
        }
        // $ANDROID_HOME/ndk/<版本> 里取最新一版
        let sdk =
            std::env::var_os("ANDROID_HOME").or_else(|| std::env::var_os("ANDROID_SDK_ROOT"))?;
        let mut versions: Vec<PathBuf> = std::fs::read_dir(Path::new(&sdk).join("ndk"))
            .ok()?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .collect();
        versions.sort_by_key(|p| {
            p.file_name().map(|n| {
                n.to_string_lossy()
                    .split('.')
                    .map(|x| x.parse::<u64>().unwrap_or(0))
                    .collect::<Vec<_>>()
            })
        });
        versions
            .iter()
            .rev()
            .map(|ndk| in_ndk(ndk))
            .find(|t| t.is_file())
    }
}
