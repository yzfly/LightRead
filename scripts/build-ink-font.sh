#!/usr/bin/env bash
# Rebuilds src/assets/fonts/noto-serif-ink.woff2, the heading font of the desktop Ink interface (docs/design/ink.md):
# Noto Serif SC SemiBold (OFL) with only Latin, digits, punctuation and the characters of page titles.
# Run it after changing titles in src/i18n. Needs uv (downloads fonttools).
set -euo pipefail
cd "$(dirname "$0")/.."
url=https://github.com/notofonts/noto-cjk/raw/Serif2.003/Serif/SubsetOTF/SC/NotoSerifSC-SemiBold.otf
sha=517d9736136b3b4e9aea742a7e1acda1922aea91a4425bd8db79281934055bf5
source="${XDG_CACHE_HOME:-$HOME/.cache}/lightread-ui-font/NotoSerifSC-SemiBold.otf"
if [ ! -f "$source" ] || ! echo "$sha  $source" | sha256sum -c --status; then
  mkdir -p "$(dirname "$source")"
  curl -fL --retry 3 -o "$source" "$url"
  echo "$sha  $source" | sha256sum -c --quiet
fi
chars=$(mktemp)
trap 'rm -f "$chars"' EXIT
python3 - "$chars" <<'PY'
import re, sys
chars = {chr(c) for c in range(0x20, 0x7f)} | set('“”‘’「」『』《》〈〉（）【】、，。：；！？…—·～　')
text = open('src/i18n/zh.ts', encoding='utf8').read()
for key, value in re.findall(r"'([\w.]+)':\s*'([^'\n]*)'", text):
    if key.startswith(('nav.', 'app.name', 'settings.nav', 'manual.')) or key.lower().endswith('title'):
        chars |= set(value)
open(sys.argv[1], 'w', encoding='utf8').write(''.join(sorted(c for c in chars if c.isprintable())))
PY
uv tool run --from fonttools --with brotli pyftsubset "$source" \
  --text-file="$chars" --flavor=woff2 --layout-features='*' --output-file=src/assets/fonts/noto-serif-ink.woff2
ls -l src/assets/fonts/noto-serif-ink.woff2
