#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest="${1:-$PWD/dist}"
mkdir -p "$dest"
dest=$(cd "$dest" && pwd)
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT

# Keep host data and previous packages outside each clean build directory.
export COPYFILE_DISABLE=1
options=(-buildvcs=false -trimpath -ldflags="-s -w")
CGO_ENABLED=0 go build "${options[@]}" -o "$temp/corona" .
"$temp/corona" manual > "$temp/corona-guide.html"
"$temp/corona" openapi > "$temp/openapi.json"
cp "$temp/corona-guide.html" "$temp/openapi.json" "$dest/"
for target in darwin-arm64 darwin-amd64 linux-amd64 linux-arm64 windows-amd64 windows-arm64; do
  system=${target%-*}
  arch=${target#*-}
  ext=""
  if [[ "$system" = "windows" ]]; then ext=".exe"; fi
  name="corona-$target"
  folder="$temp/$name"
  mkdir "$folder"
  GOOS=$system GOARCH=$arch CGO_ENABLED=0 go build "${options[@]}" -o "$folder/corona$ext" .
  cp LICENSE "$folder/license"
  cp docs/notice.txt "$temp/corona-guide.html" "$temp/openapi.json" "$folder/"
  if [[ "$system" = "linux" ]]; then
    mkdir "$folder/deploy"
    cp deploy/corona.service deploy/install.sh "$folder/deploy/"
    chmod 755 "$folder/deploy/install.sh"
  fi
  if [[ "$system" = "windows" ]]; then
    cp scripts/start.bat "$folder/"
  else
    cp scripts/start.sh "$folder/"
    chmod 755 "$folder/start.sh"
  fi
  (cd "$temp" && zip -q -X -r "$name.zip" "$name")
  mv "$temp/$name.zip" "$dest/$name.zip"
  echo "Packaged $target"
done
