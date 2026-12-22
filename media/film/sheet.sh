#!/bin/sh
# Stills of a part of a take, in rows of 4:
#   sheet.sh <take> <epoch ms or s> <seconds> <stills per second> <out.png>
cd "$(dirname "$0")/../takes" || exit 1
film=$(ls "$1.mkv" "$1.mp4" 2>/dev/null | head -1)
start=$(node -p "$2>1e9?($2-JSON.parse(require('fs').readFileSync('$1.film.json')).startedAt)/1000:$2")
rows=$(node -p "Math.ceil($3*$4/4)")
ffmpeg -v error -y -ss "$start" -i "$film" -t "$3" -vf "fps=$4,scale=640:-1,tile=4x$rows" -frames:v 1 "$5"
