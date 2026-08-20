#!/usr/bin/env bash
# Turn a screen recording into a README-sized GIF.
#
#   1. Cmd+Shift+5 -> "Record Selected Portion" -> drag round the sembl window
#   2. record ~10 seconds, stop from the menu bar
#   3. ./scripts/mov-to-gif.sh ~/Desktop/Screen\ Recording*.mov
#
# Uses gifski when present (much better quality), otherwise ffmpeg's palette.
set -euo pipefail
SRC="${1:?usage: mov-to-gif.sh <recording.mov> [out.gif] [width] [fps]}"
OUT="${2:-brand/demo.gif}"
WIDTH="${3:-1080}"
FPS="${4:-14}"

if command -v gifski >/dev/null 2>&1; then
  tmp=$(mktemp -d)
  ffmpeg -loglevel error -i "$SRC" -vf "fps=$FPS,scale=$WIDTH:-2:flags=lanczos" "$tmp/f%05d.png"
  gifski --quiet --fps "$FPS" --width "$WIDTH" --quality 90 -o "$OUT" "$tmp"/f*.png
  rm -rf "$tmp"
else
  # palettegen keeps the thin connector lines from being dithered away
  pal=$(mktemp -t semblpal).png
  ffmpeg -loglevel error -i "$SRC" -vf "fps=$FPS,scale=$WIDTH:-2:flags=lanczos,palettegen=max_colors=256:stats_mode=diff" -y "$pal"
  ffmpeg -loglevel error -i "$SRC" -i "$pal" \
    -lavfi "fps=$FPS,scale=$WIDTH:-2:flags=lanczos[x];[x][1:v]paletteuse=dither=none:diff_mode=rectangle" -y "$OUT"
  rm -f "$pal"
fi
printf 'wrote %s (%s)\n' "$OUT" "$(du -h "$OUT" | cut -f1)"
