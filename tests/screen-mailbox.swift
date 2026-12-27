// Swift runner for a disposable iOS simulator. No capture or WebView required.
@main struct ScreenMailboxChecks {
  final class Sample {
    let index: Int
    init(_ index: Int) { self.index = index }
  }

  static func main() {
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
