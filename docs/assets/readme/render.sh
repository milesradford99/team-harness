#!/usr/bin/env bash
# Renders scenes.html into hero-*.gif and notes-*.png. Needs Chrome, ffmpeg and the Noto Sans fonts (with CJK).
#   CHROME=/path/to/chrome docs/assets/readme/render.sh
set -euo pipefail
cd "$(dirname "$0")"
chrome=${CHROME:-google-chrome}
for tool in "$chrome" ffmpeg; do
  command -v "$tool" > /dev/null || { echo "$tool not found" >&2; exit 1; }
done
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

shot() { # scene,language,theme,step  size  file
  "$chrome" --headless --hide-scrollbars --force-device-scale-factor=2 --window-size="$2" --screenshot="$3" \
    "file://$PWD/scenes.html#$1" 2>/dev/null
}

# How long each step stays, in seconds.
holds=(1.6 1.4 1.0 3.0 1.6 2.6 0.7 1.4 5.0)

for lang in en zh; do
  shot "notes,$lang,light" 560,540 "$PWD/notes-$lang.png"
  for theme in light dark; do
    list="$tmp/$lang-$theme.txt"
    : > "$list"
    for i in "${!holds[@]}"; do
      for part in "$i.4 0.07" "$i.75 0.07" "$((i + 1)) ${holds[$i]}"; do
        read -r step seconds <<< "$part"
        file="$tmp/$lang-$theme-$step.png"
        shot "hero,$lang,$theme,$step" 880,610 "$file"
        printf "file '%s'\nduration %s\n" "$file" "$seconds" >> "$list"
      done
    done
    # The last frame is listed twice; otherwise ffmpeg ignores how long it stays.
    printf "file '%s'\n" "$file" >> "$list"
    ffmpeg -y -loglevel error -f concat -safe 0 -i "$list" -fps_mode vfr \
      -vf 'split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle' \
      "hero-$lang-$theme.gif"
  done
done
