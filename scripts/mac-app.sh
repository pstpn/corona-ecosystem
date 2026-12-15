#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest="${1:-$PWD/dist}/Corona.app"
out="$dest/Contents"
mkdir -p "$out/MacOS" "$out/Resources"
cp mac/Info.plist "$out/Info.plist"
CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$out/MacOS/corona-server" .
swiftc -parse-as-library -O -target "$(uname -m)-apple-macosx14.0" mac/Host.swift ios/Corona/Glow.swift -o "$out/MacOS/Corona"
iconset=$(mktemp -d)/Corona.iconset
mkdir -p "$iconset"
for n in 16 32 128 256 512;do
  sips -z "$n" "$n" web/assets/app-1024.png --out "$iconset/icon_${n}x${n}.png" >/dev/null
  sips -z "$((n*2))" "$((n*2))" web/assets/app-1024.png --out "$iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$out/Resources/Corona.icns"
if [[ -f docs/NOTICE.txt ]]; then cp docs/NOTICE.txt "$out/Resources/NOTICE.txt"; fi
codesign --force --sign - "$out/MacOS/corona-server"
codesign --force --sign - "$dest"
codesign --verify --deep --strict "$dest"
printf '%s\n' "$dest"
