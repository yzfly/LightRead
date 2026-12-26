#!/usr/bin/env bash
# 发版公开后, 把同一版本同时镜像到 CNB (国内首选) 和 GitCode (CNB 不可用时的后备)。
# 两边互不影响: 一边失败, 另一边照样传完; 都可以重复执行, 失败后原样重跑即可。
#
#   scripts/mirror-cn.sh vX.Y.Z app-vX.Y.Z
set -uo pipefail
cd "$(dirname "$0")/.."
[[ $# -gt 0 ]] || { echo "用法: scripts/mirror-cn.sh <vX.Y.Z|app-vX.Y.Z|ios-vX.Y.Z> …" >&2; exit 2; }
for tag in "$@"; do
  [[ $tag =~ ^(app-|ios-)?v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "不是版本标签: $tag" >&2; exit 2; }
done

failed=0
for tag in "$@"; do
  python3 scripts/mirror-cnb-cli.py "$tag" --publish > >(sed -u "s/^/[CNB $tag] /") 2>&1 & cnb=$!
  scripts/mirror-gitcode-cli.sh "$tag" > >(sed -u "s/^/[GitCode $tag] /") 2>&1 & gitcode=$!
  wait "$cnb" && echo "✓ CNB $tag" || { echo "✗ CNB $tag: 国内下载会自动改走 GitCode, 修好后重跑本脚本" >&2; failed=1; }
  wait "$gitcode" && echo "✓ GitCode $tag" || { echo "✗ GitCode $tag" >&2; failed=1; }
done
exit $failed
