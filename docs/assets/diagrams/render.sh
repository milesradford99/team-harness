#!/usr/bin/env bash
# Renders diagrams.html into <diagram>-<language>-<theme>.png. Needs Chrome and the Noto Sans fonts (with CJK).
#   CHROME=/path/to/chrome docs/assets/diagrams/render.sh
set -euo pipefail
cd "$(dirname "$0")"
chrome=${CHROME:-google-chrome}
command -v "$chrome" > /dev/null || { echo "$chrome not found" >&2; exit 1; }

for diagram in how:494 architecture:832 modules:676 security:698 isolation:524 commands:376 model:512 lifecycle:428 layers:452 storage:512; do # name:height, as returned in diagrams.html
  for lang in en zh; do
    for theme in light dark; do
      "$chrome" --headless --hide-scrollbars --force-device-scale-factor=2 --window-size="960,${diagram#*:}" \
        --screenshot="$PWD/${diagram%:*}-$lang-$theme.png" "file://$PWD/diagrams.html#${diagram%:*},$lang,$theme" 2> /dev/null
    done
  done
done
