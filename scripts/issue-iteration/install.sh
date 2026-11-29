#!/usr/bin/env bash
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd)
worker="$HOME/.local/share/lightread-issue-iteration"
units="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
install -d "$worker" "$units"
install -m 644 "$src/consume.py" "$src/prompt.md" "$worker/"
install -m 644 "$src"/lightread-issue-iteration.{service,timer} "$units/"
systemctl --user daemon-reload
systemctl --user enable --now lightread-issue-iteration.timer
