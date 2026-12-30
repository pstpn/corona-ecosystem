#!/bin/bash
# Two local clients exercise the iOS transport on an isolated Bonjour service.
set -euo pipefail
cd "$(dirname "$0")/.."
export T=$(mktemp -d)
trap 'rm -rf -- "$T"' EXIT
export TMPDIR="$T/"
python3 - <<'PY'
from pathlib import Path
import os,secrets
s=Path('ios/Corona/NearbyCinema.swift').read_text()
lib=s[s.index('struct CinemaTick {'):s.index('// Only playback state uses Bluetooth.')].replace('"_corona-film._tcp"', '"_cf-'+secrets.token_hex(4)+'._tcp"')
p=Path(os.environ['T'])/'check.swift'
p.write_text('''import Foundation
import AVFoundation
import UniformTypeIdentifiers
import Combine
import Network
import Security
func localCopy(_ text:String)->String{text}
private class CinemaBluetooth {
 init(room:CinemaRoom){}
 func join(_ code:String){}
 func stop(){}
 func start(){}
 func send(_ bytes:Data){}
}
private struct CinemaFile {
 let url:URL
 init(source:URL,fileExtension:String?=nil)throws {
   url=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString+"."+(fileExtension ?? source.pathExtension))
   try FileManager.default.copyItem(at:source,to:url)
 }
 func discard(){try? FileManager.default.removeItem(at:url)}
}
''' +lib+'''
extension CinemaRoom {
  var bytesRead: Int64 { stream?.received ?? 0 }
  func interrupt() { if let link { lost(link) } }
}
@main struct Check {
 @MainActor static func main() async throws {
  let a=CinemaRoom(), b=CinemaRoom()
  defer { a.stop();b.stop() }
  let url=URL(fileURLWithPath:CommandLine.arguments[1])
  let size=try url.resourceValues(forKeys:[.fileSizeKey]).fileSize!
  await a.prepare(try CinemaFile(source:url))
  precondition(a.stage == .preview)
  // Cancelling setup must not immediately advertise a new session or force
  // the host to choose and copy the same movie again.
  let preview=a.player
  a.start(host:true,bluetooth:false)
  b.start(host:false,bluetooth:false)
  a.cancelWaiting()
  b.cancelWaiting()
  precondition(a.stage == .preview && preview != nil && a.player === preview && a.invitationText == nil)
  precondition(b.stage == .choose && b.player == nil && b.viewerPlayer == nil)
  a.start(host:true,bluetooth:false)
  b.start(host:false,bluetooth:false)
  let ticket = CinemaTicket(number:"123456")!
  precondition(CinemaTicket(ticket.text)?.key == ticket.key)
  precondition(CinemaTicket(ticket.text + "0") == nil && CinemaTicket("corona://join/bad") == nil)
  precondition(CinemaTicket(number:"123456")!.key != ticket.key)
  let header = try CinemaWire.header(ext:"mov",size:5_000_000_000)
  let meta = try CinemaWire.metadata(header)
  precondition(meta.0 == "mov" && meta.1 == 5_000_000_000)
  precondition((try? CinemaWire.metadata(Data(repeating:0,count:10))) == nil)
  var refused=false
  var retried=false
  var last=""
  for _ in 0..<350 {
    try await Task.sleep(for:.milliseconds(100))
    let state=a.status+" / "+b.status
    if state != last {print(state);last=state}
    if b.stage == .search,let ticket=a.invitationText {b.scan(ticket)}
    if a.invitation==b.code {
      precondition(b.bytesRead == 0 && b.player == nil)
      precondition(b.viewerPlayer == nil)
      a.accept(refused)
      refused=true
    }
    if b.stage == .failed && refused && !retried {
      b.retryWiFi()
      retried=true
      continue
    }
    if a.stage == .playing && b.stage == .playing {
       precondition(retried)
       let player=b.player!
       precondition(b.viewerPlayer === player && a.viewerPlayer == nil)
       let target=(player.currentItem!.asset as! AVURLAsset).url
       precondition(!target.isFileURL && b.bytesRead > 0)
       print("Bytes at startup",b.bytesRead,"of",size)
       if size > 10_000_000 { precondition(b.bytesRead < size / 2) }
       try await Task.sleep(for:.seconds(2))
       let first=a.player!.currentTime().seconds,second=b.player!.currentTime().seconds
       print("Playback",first,second)
       a.player?.pause()
       try await Task.sleep(for:.milliseconds(750))
       precondition(b.player?.rate == 0)
       let position=player.currentTime().seconds
       b.interrupt()
       precondition(b.stage == .waiting && b.viewerPlayer === player)
       for _ in 0..<120 {
         try await Task.sleep(for:.milliseconds(100))
         if a.stage == .playing && b.stage == .playing {break}
       }
       precondition(b.player === player && a.stage == .playing && b.stage == .playing)
       precondition(b.viewerPlayer === player)
       precondition(abs(player.currentTime().seconds-position)<0.6)
       _ = await a.player?.seek(to:CMTime(seconds:7, preferredTimescale:600))
       try await Task.sleep(for:.seconds(2))
       precondition(abs(player.currentTime().seconds-7)<0.6)
       a.player?.play()
       try await Task.sleep(for:.milliseconds(800))
       let playingPosition=player.currentTime().seconds
       b.interrupt()
       precondition(b.stage == .waiting && b.viewerPlayer === player)
       for _ in 0..<120 {
         try await Task.sleep(for:.milliseconds(100))
         if a.stage == .playing && b.stage == .playing && player.currentTime().seconds > playingPosition + 0.4 {break}
       }
       precondition(player === b.player && player.currentTime().seconds > playingPosition + 0.4)
       precondition(b.stage == .playing && b.viewerPlayer === player)
       print("Rejoined while playing",player.currentTime().seconds)
       if first>0.5 && second>0.5 && abs(first-second)<0.6 {print("PASS");return}
       break
    }
    if a.stage == .failed || b.stage == .failed {break}
  }
  a.stop();b.stop();exit(1)
 }
}
''')
PY
xcrun swiftc -swift-version 5 -parse-as-library "$T/check.swift" -o "$T/check" > "$T/compile.log" 2>&1 || { grep ' error:' "$T/compile.log" |head -8;exit 1; }; "$T/check" "${TEST_CLIP:-$PWD/kit/eclipse.mp4}" > "$T/mp.log" 2>&1 || { tail -12 "$T/mp.log"|cut -c1-144;exit 1; };tail -10 "$T/mp.log" |cut -c1-144
