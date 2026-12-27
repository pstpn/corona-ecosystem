// Swift runner for a disposable iOS simulator. No capture or WebView required.
import CoreImage
import Foundation

@main struct ScreenMailboxChecks {
  final class Sample {
    let index: Int
    init(_ index: Int) { self.index = index }
  }

  static func checkCadence() {
    var camera = CaptureClock()
    // At 24 Hz, every other frame used to be rejected by an exact
    // callback deadline after even a millisecond of jitter.
    for ms in [0, 41, 84, 125, 168, 209] {
      precondition(camera.delay(at: Double(ms) / 1000, for: .camera) == 0)
    }
    precondition(camera.delay(at: 0.21, for: .camera) > 0)
    precondition(camera.delay(at: 55, for: .camera) == 0)
    precondition(camera.delay(at: 55.001, for: .camera) > 0)
    precondition(camera.delay(at: 0, for: .camera) == 0)
    // A faster source cannot spend the allowance once per frame.
    for rate in [24, 30, 60, 120] {
      var gate = CaptureClock()
      var admitted = 0
      for i in 0..<(rate * 60) {
        let time = (1000 * Double(i) / Double(rate)).rounded() / 1000
        if gate.delay(at: time, for: .camera) == 0 { admitted += 1 }
      }
      precondition(admitted == 24 * 60)
      var compact = 0
      for i in 0..<(rate * 60) {
        let time = 60 + (1000 * Double(i) / Double(rate)).rounded() / 1000
        if gate.delay(at: time, for: .camera, compactCamera: true) == 0 { compact += 1 }
      }
      precondition(compact == 12 * 60)
      precondition(gate.delay(at: 120, for: .camera) == 0)
      precondition(gate.delay(at: 120.041, for: .camera) == 0)
    }
    let encoder = CameraFrameEncoder()
    for (width, height, compact, expected) in [
      (640, 480, true, 2), (480, 640, true, 2), (640, 480, false, 1),
      (641, 480, true, 1), (240, 320, true, 1),
    ] {
      let rect = CGRect(x: 0, y: 0, width: width, height: height)
      let pixels = CIImage(color: CIColor(red: 0.4, green: 0.2, blue: 0.1)).cropped(to: rect)
      let encoded = encoder.encode(pixels, compact: compact)
      precondition(encoded.reduction == expected)
      let data = Data(base64Encoded: encoded.jpeg!)!
      let restored = CIImage(data: data)!
      precondition(Int(restored.extent.width) * encoded.reduction == width)
      precondition(Int(restored.extent.height) * encoded.reduction == height)
    }
    var screen = CaptureClock()
    precondition(screen.delay(at: 1000, for: .screen) == 0)
    precondition(screen.delay(at: 1000, for: .screen) > 0.08)
    let remaining = screen.delay(at: 1000.083, for: .screen)
    precondition(remaining > 0 && remaining < 0.001)
    precondition(screen.delay(at: 1000.084, for: .screen) == 0)
    precondition(screen.delay(at: 1030, for: .screen) == 0)
    precondition(screen.delay(at: 1030.001, for: .screen) > 0.08)
    print("Camera timestamps, frame limits and screen deadlines passed")
  }

  static func main() {
    checkCadence()
    var frames = ScreenMailbox<Sample>()
    var reservations = 0
    var accepting = false
    var generation = 0
    var timers: [Double] = []
    func reserve() -> CaptureSlot {
      guard accepting else { return .busy }
      reservations += 1
      accepting = false
      return .ready(generation)
    }
    func schedule(_ delay: Double) { timers.append(delay) }
    precondition(frames.take(reserve: reserve, schedule: schedule) == nil)
    frames.put(Sample(0))
    accepting = true
    let first = frames.take(reserve: reserve, schedule: schedule)
    precondition(first?.0.index == 0 && first?.1 == 0)
    // The bridge is slow. An arbitrary number of changes must retain only
    // the most recent unencoded sample and never start a second delivery.
    weak var old: Sample?
    for i in 1...4096 {
      let sample = Sample(i)
      frames.put(sample)
      precondition(old == nil)
      old = sample
      precondition(frames.take(reserve: reserve, schedule: schedule) == nil)
    }
    precondition(reservations == 1 && old?.index == 4096)
    // Discard protected content while the earlier decode is still busy.
    frames.clear()
    precondition(old == nil)
    generation += 2
    frames.put(Sample(4097))
    precondition(frames.take(reserve: reserve, schedule: schedule) == nil)
    // The document stays static. Only the ACK wakes the queue again.
    accepting = true
    let resumed = frames.take(reserve: reserve, schedule: schedule)
    precondition(resumed?.0.index == 4097 && resumed?.1 == generation)
    accepting = true
    precondition(frames.take(reserve: reserve, schedule: schedule) == nil)
    precondition(accepting && reservations == 2)
    // A changed frame can also arrive a few milliseconds early. One wakeup
    // must suffice for all replacements, even with no later screen activity.
    frames.put(Sample(50))
    precondition(frames.take(reserve: { .wait(0.06) }, schedule: schedule) == nil)
    frames.put(Sample(51))
    precondition(frames.take(reserve: { .wait(0.02) }, schedule: schedule) == nil)
    precondition(timers == [0.06])
    frames.wake()
    let last = frames.take(reserve: reserve, schedule: schedule)
    precondition(last?.0.index == 51 && reservations == 3)
    accepting = true
    do {
      let final = Sample(4098)
      frames.put(final)
      old = final
    }
    frames.close()
    precondition(old == nil)
    frames.put(Sample(4099))
    precondition(frames.take(reserve: reserve, schedule: schedule) == nil && reservations == 3)
    print("Display mailbox coalescing, privacy clear, static resume and stop passed")
  }
}
