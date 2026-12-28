#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest="${1:-$PWD/dist}/Corona.app"
if [[ -e "$dest" || -L "$dest" ]]; then
  printf 'Choose an empty output directory. Found %s\n' "$dest" >&2
  exit 1
fi
out="$dest/Contents"
mkdir -p "$out/MacOS" "$out/Resources"
cp mac/Info.plist "$out/Info.plist"
plutil -replace CFBundleShortVersionString -string "$(awk '$1 == "CORONA_VERSION" {print $3}' release/version.properties)" "$out/Info.plist"
plutil -replace CFBundleVersion -string "$(awk '$1 == "CORONA_BUILD" {print $3}' release/version.properties)" "$out/Info.plist"
mkdir -p "$out/Resources/ru.lproj"
cp ios/Corona/ru.lproj/Localizable.strings "$out/Resources/ru.lproj/"
cp LICENSE "$out/Resources/license"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
sources=(mac/Host.swift mac/HostView.swift mac/HostVerification.swift ios/Corona/Glow.swift)
for arch in arm64 amd64; do
  cpu="$arch"
  if [[ "$arch" = amd64 ]]; then cpu=x86_64; fi
  CGO_ENABLED=0 GOOS=darwin GOARCH=$arch go build -buildvcs=false -trimpath -ldflags="-s -w" -o "$temp/server-$arch" .
  swiftc -parse-as-library -O -file-prefix-map "$PWD"=. -target "$cpu-apple-macosx14.0" \
    "${sources[@]}" -o "$temp/host-$arch"
done
lipo -create "$temp/server-arm64" "$temp/server-amd64" -output "$out/MacOS/corona-server"
lipo -create "$temp/host-arm64" "$temp/host-amd64" -output "$out/MacOS/Corona"
iconset="$temp/Corona.iconset"
mkdir -p "$iconset"
for n in 16 32 128 256 512;do
  sips -z "$n" "$n" web/assets/app-1024.png --out "$iconset/icon_${n}x${n}.png" >/dev/null
  sips -z "$((n*2))" "$((n*2))" web/assets/app-1024.png --out "$iconset/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$out/Resources/Corona.icns"
cp docs/notice.txt "$out/Resources/notice.txt"
identity="${DEVELOPER_ID_APPLICATION:--}"
stamp=()
if [[ "$identity" != "-" ]];then stamp=(--options runtime --timestamp);fi
codesign --force --sign "$identity" ${stamp[@]+"${stamp[@]}"} "$out/MacOS/corona-server"
codesign --force --sign "$identity" ${stamp[@]+"${stamp[@]}"} "$dest"
codesign --verify --deep --strict "$dest"
printf '%s\n' "$dest"
