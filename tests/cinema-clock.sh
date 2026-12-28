#!/bin/bash
# Exercise the exact Foundation-only clock used by the iOS app.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
{
  echo 'import Foundation'
  sed -n '/^struct CinemaTick {/,/^}/p' ios/Corona/NearbyCinema.swift
  cat <<'SWIFT'
let packet = Data([1, 1, 0, 0, 4, 226, 0, 0, 35, 40])
precondition(CinemaTick(position: 1.25, duration: 9, playing: true)?.data == packet)
let tick = CinemaTick(packet)!
precondition(tick.position == 1.25 && tick.duration == 9 && tick.playing)
precondition(CinemaTick(Data(packet.dropLast())) == nil)
precondition(CinemaTick(Data([1, 2]) + packet.dropFirst(2)) == nil)
precondition(CinemaTick(position: .nan, duration: 5, playing: false) == nil)
precondition(CinemaTick(position: 3, duration: 2, playing: true) == nil)
precondition(CinemaTick(position: 3, duration: 604801, playing: true) == nil)
print("Cinema clock passed")
SWIFT
} > "$temp/main.swift"
xcrun swift "$temp/main.swift"
