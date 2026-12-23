#!/usr/bin/env bash
# 在独立模拟器验收首屏、场景连接时的文件交接和重启。只删除本次创建的设备。
set -euo pipefail
cd "$(dirname "$0")/../.."
runtime=${1:?用法: bash scripts/ios-sim/check-launch.sh com.apple.CoreSimulator.SimRuntime.iOS-27-3}
model=${2:-com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max}
app=src-tauri/gen/apple/build/arm64-sim/LightRead.app
bundle=com.yzfly.lightread
epub="${LIGHTREAD_CORPUS_DIR:-$HOME/.cache/lightread-format-corpus}/epub/Alice-epub3.epub"
[[ -d "$app" ]] || { echo '先运行 npm run ios:sim' >&2; exit 1; }
[[ -f "$epub" ]] || { echo '先运行 npm run corpus:fetch' >&2; exit 1; }

work=$(mktemp -d "${TMPDIR:-/tmp}/lightread-sim.XXXXXXXX")
device=''
cleanup() {
  if [[ -n "$device" ]]; then
    xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
    xcrun simctl delete "$device"
  fi
  rm -rf "$work"
}
trap cleanup EXIT
device=$(xcrun simctl create "LightRead-launch-$$" "$model" "$runtime")
xcrun simctl bootstatus "$device" -b >"$work/boot.log"
xcrun simctl install "$device" "$app"
data=$(xcrun simctl get_app_container "$device" "$bundle" data)
[[ -d "$data" ]]

launch() {
  local result pid
  result=$(xcrun simctl launch --terminate-running-process "$device" "$bundle")
  pid=${result##* }
  # simctl launch 在 UIKit 完成首个场景连接前就会返回 PID。
  sleep 10
  ps -p "$pid" -o comm= | grep -Fq '/LightRead.app/LightRead' || {
    echo "LightRead 启动后退出 ($runtime, $model)" >&2
    return 1
  }
}

expect_books() {
  local db count i
  for ((i=0; i<60; i++)); do
    db=$(find "$data" -name lightread.db -type f -print -quit)
    if [[ -n "$db" ]]; then
      count=$(sqlite3 -readonly "$db" 'select count(*) from books;' 2>/dev/null || true)
      if [[ "$count" == "$1" ]]; then
        echo "$2 通过，藏书 $count 本"
        return
      fi
    fi
    sleep 1
  done
  echo "$2 超时，预期 $1 本，实际 ${count:-未打开数据库}" >&2
  return 1
}

open_book() {
  local url
  url=$(node -p 'require("node:url").pathToFileURL(process.argv[1]).href' "$1")
  xcrun simctl openurl "$device" "$url"
}

launch
expect_books 0 首次启动
xcrun simctl terminate "$device" "$bundle"
open_book "$epub"
expect_books 1 冷启动打开EPUB
printf '第一章\n\n轻阅测试文本。\n' >"$work/sample.txt"
open_book "$work/sample.txt"
expect_books 2 运行中打开TXT
launch
expect_books 2 重启后书库
