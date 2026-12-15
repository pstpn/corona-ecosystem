#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
dest="${1:-$PWD/dist}"
mkdir -p "$dest"
for target in darwin-arm64 darwin-amd64 linux-amd64 linux-arm64 windows-amd64 windows-arm64;do
  system=${target%-*}
  arch=${target#*-}
  ext=""
  if [[ "$system" = "windows" ]];then ext=".exe";fi
  folder="$dest/corona-$target"
  mkdir -p "$folder"
  GOOS=$system GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o "$folder/corona$ext" .
  cp docs/NOTICE.txt docs/Server.md docs/Calls.md docs/Search.md docs/Sharing.md "$folder/"
  if [[ "$system" = "windows" ]];then
    cp scripts/Start.bat "$folder/"
  else
    cp scripts/start.sh "$folder/"
    chmod 755 "$folder/start.sh"
  fi
  (cd "$dest"; zip -q -r "corona-$target.zip" "corona-$target")
  echo "Packaged $target"
done
