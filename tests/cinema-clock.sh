#!/bin/bash
# Exercise the exact Foundation-only clock used by the iOS app.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
{
  echo 'import Foundation'
  echo 'import CoreGraphics'
  sed -n '/^struct CinemaTick {/,/^}/p' ios/Corona/NearbyCinema.swift
  sed -n '/^struct CinemaViewport {/,/^}/p' ios/Corona/NearbyCinema.swift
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
for (area, top, left, bottom, right) in [
  (CGSize(width: 393, height: 759), 59.0, 0.0, 34.0, 0.0),
  (CGSize(width: 734, height: 372), 0.0, 59.0, 21.0, 59.0),
  (CGSize(width: 790, height: 372), 0.0, 62.0, 21.0, 0.0),
  (CGSize(width: 790, height: 372), 0.0, 0.0, 21.0, 62.0)
] {
  let full = CinemaViewport(area: area, top: top, leading: left, bottom: bottom, trailing: right, expanded: true)
  precondition(full.controls == area)
  precondition(left + (area.width - full.size.width)/2 + full.offset.width == 0)
  precondition(top + (area.height - full.size.height)/2 + full.offset.height == 0)
  precondition(full.size.width == 852 || full.size.height == 852)
  let small = CinemaViewport(area: area, top: top, leading: left, bottom: bottom, trailing: right, expanded: false)
  precondition(small.offset == .zero && small.size.width < area.width && small.size.height < area.height)
}
print("Viewer portrait and landscape bounds passed")
SWIFT
} > "$temp/main.swift"
xcrun swift "$temp/main.swift"
