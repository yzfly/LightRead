#!/bin/bash
# 在 t9 上编 llm-bench: android (arm64) 或 host (x86_64 Linux)。
# 用法: build-android.sh <变体名> [GGML_CPU_ARM_ARCH]   例: build-android.sh v80   build-android.sh v82 armv8.2-a+dotprod
#       build-android.sh host
# 产物: out/llm-bench-<变体名>。FEATURES=batch,dynbackends 传给 cargo; 已在 heavy.lock 里时设 NOLOCK=1
set -euo pipefail
source ~/.cargo/env
here=$(cd "$(dirname "$0")" && pwd)
name=$1
arch=${2:-}
export PATH=$HOME/.local/bin:$PATH
lock=(flock /tmp/heavy.lock nice -n 10)
[ -n "${NOLOCK:-}" ] && lock=(nice -n 10)
feat=()
[ -n "${FEATURES:-}" ] && feat=(--features "$FEATURES")
crates=(--config 'source.crates-io.replace-with="rsproxy"' --config 'source.rsproxy.registry="sparse+https://rsproxy.cn/index/"')
mkdir -p "$here/out"
ndk=$HOME/android-sdk/ndk/$(ls "$HOME/android-sdk/ndk" | sort -V | tail -1)
# bindgen 要 libclang: 用 NDK 自带的那份 (宿主机的程序, 编哪个目标都能用)
export LIBCLANG_PATH=$(dirname "$(ls "$ndk"/toolchains/llvm/prebuilt/linux-x86_64/lib*/libclang.so* | head -1)")
if [ "$name" = host ]; then
  # NDK 的 libclang 找不到宿主机的编译器头文件 (stdbool.h): 指给它 NDK 自带的那份
  export BINDGEN_EXTRA_CLANG_ARGS="-I$(ls -d "$ndk"/toolchains/llvm/prebuilt/linux-x86_64/lib/clang/*/include | head -1)"
  CARGO_TARGET_DIR=$HOME/tokenssh-build/cache/llm-bench-target/host \
    "${lock[@]}" cargo build "${crates[@]}" "${feat[@]}" --manifest-path "$here/Cargo.toml" --release
  cp "$HOME/tokenssh-build/cache/llm-bench-target/host/release/llm-bench" "$here/out/llm-bench-host${SUFFIX:-}"
  exit 0
fi
bin=$ndk/toolchains/llvm/prebuilt/linux-x86_64/bin
export ANDROID_NDK=$ndk ANDROID_API_LEVEL=24
export CC_aarch64_linux_android=$bin/aarch64-linux-android24-clang
export CXX_aarch64_linux_android=$bin/aarch64-linux-android24-clang++
export AR_aarch64_linux_android=$bin/llvm-ar
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$CC_aarch64_linux_android
export CARGO_PROFILE_DEV_DEBUG=0
if [ -n "$arch" ]; then export GGML_CPU_ARM_ARCH=$arch; else unset GGML_CPU_ARM_ARCH || true; fi
CARGO_TARGET_DIR=$HOME/tokenssh-build/cache/llm-bench-target/$name \
  "${lock[@]}" cargo build "${crates[@]}" "${feat[@]}" --manifest-path "$here/Cargo.toml" --target aarch64-linux-android
cp "$HOME/tokenssh-build/cache/llm-bench-target/$name/aarch64-linux-android/debug/llm-bench" "$here/out/llm-bench-$name"
"$bin/llvm-strip" "$here/out/llm-bench-$name"
ls -la "$here/out/llm-bench-$name"
