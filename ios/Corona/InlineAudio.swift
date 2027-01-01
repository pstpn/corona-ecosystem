import AVFoundation
import Accelerate
import SwiftUI
import UniformTypeIdentifiers

extension Color {
  static let recordingSurface = Color(red: 27 / 255, green: 34 / 255, blue: 42 / 255)
  static let recordingInk = Color(red: 242 / 255, green: 245 / 255, blue: 252 / 255)
  static let recordingPlay = Color(red: 227 / 255, green: 242 / 255, blue: 1)
  static let recordingWave = Color(red: 146 / 255, green: 187 / 255, blue: 215 / 255)
  static let recordingText = Color(red: 217 / 255, green: 227 / 255, blue: 235 / 255)
}

extension CoronaStyle {
  static let recordingCurve = UnitCurve.bezier(
    startControlPoint: .init(x: 0.16, y: 0.88), endControlPoint: .init(x: 0.25, y: 1))
}

// A downloaded copy lives only as long as the player or export needs it.
// The attachment panel already owns a separate, bounded local snapshot.
private final class RecordingSource: Transferable {
  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .audio) { SentTransferredFile($0.url) }
  }

  let url: URL
  private let selection: AttachmentFile?

  init(_ file: AttachmentFile) {
    selection = file
    url = file.url
  }

  init(_ file: SharedFile, space: Int, api: Service) async throws {
    guard file.audio, (1...AttachmentFile.limit).contains(file.size), space > 0, file.id > 0 else {
      throw URLError(.badServerResponse)
    }
    let request = try api.request("/spaces/\(space)/files/\(file.id)?preview=1")
    let (source, response) = try await api.network.download(for: request)
    defer { try? FileManager.default.removeItem(at: source) }
    try Task.checkCancellation()
    guard (response as? HTTPURLResponse)?.statusCode == 200,
      try source.resourceValues(forKeys: [.fileSizeKey]).fileSize == file.size
    else { throw URLError(.badServerResponse) }
    selection = nil
    url = try prepareDownload(source, name: file.name)
  }

  deinit {
    if selection == nil { removeDownload(url) }
  }

  func open() async throws -> AVAudioPlayer {
    try Task.checkCancellation()
    let player = try AVAudioPlayer(contentsOf: url)
    guard player.duration.isFinite, player.duration > 0 else { throw URLError(.cannotDecodeRawData) }
    return player
  }

  // Read a bounded buffer off the main actor. Long or unsupported files
  // keep their normal seek bar without decoding a second full audio stream.
  func peaks() async throws -> [CGFloat] {
    let audio = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
    let format = audio.processingFormat
    let frames = audio.length
    guard frames > 0, (1...8).contains(format.channelCount),
      (1...192_000).contains(format.sampleRate), Double(frames) / format.sampleRate <= 600,
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8192),
      let channels = buffer.floatChannelData
    else { return [] }
    // Sample short windows before grouping them into the visible syllables.
    // A peak per large window would flatten the contrast on longer clips.
    let seconds = Double(frames) / format.sampleRate
    let windows = min(frames, max(384, min(2048, Int64(seconds * 32))))
    var levels: [CGFloat] = []
    levels.reserveCapacity(Int(windows))
    for window in 0..<windows {
      let end = ((window + 1) * frames + windows / 2) / windows
      var count = end - audio.framePosition
      var energy: Double = 0
      var samples = 0
      while count > 0 {
        try Task.checkCancellation()
        try audio.read(into: buffer, frameCount: AVAudioFrameCount(min(8192, count)))
        guard buffer.frameLength > 0 else { break }
        for index in 0..<Int(format.channelCount) {
          var squares: Float = 0
          vDSP_svesq(channels[index], 1, &squares, vDSP_Length(buffer.frameLength))
          if squares.isFinite { energy += Double(squares) }
        }
        samples += Int(buffer.frameLength) * Int(format.channelCount)
        count -= Int64(buffer.frameLength)
      }
      guard samples > 0 else { break }
      levels.append(pow(energy / Double(samples), 0.33))
    }
    guard let maximum = levels.max(), maximum > 0 else { return levels }
    return levels.map { $0 / maximum }
  }
}

// An unfinished recording and its validated attachment have separate lifetimes.
// Cancellation can remove the recorder while the decoder is still reading its file.
final class VoiceCaptureFile: Sendable {
  static let limit: TimeInterval = 600
  // Leave room for the encoder's final AAC packet and any priming frames.
  static let stopAfter = limit - 0.25
  let url: URL

  init() throws {
    let files = FileManager.default
    let folder = files.temporaryDirectory.appendingPathComponent("Corona-Voice-" + UUID().uuidString, isDirectory: true)
    #if os(iOS)
      let protection: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
    #else
      let protection: [FileAttributeKey: Any] = [:]
    #endif
    try files.createDirectory(at: folder, withIntermediateDirectories: false, attributes: protection)
    url = folder.appendingPathComponent("voice.m4a")
  }

  deinit {
    try? FileManager.default.removeItem(at: url.deletingLastPathComponent())
  }

  func checked(levels: [CGFloat] = []) async throws -> AttachmentFile {
    try Task.checkCancellation()
    let silent = AppIssue("No sound recorded. Try again.")
    let audio = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
    let format = audio.processingFormat
    let duration = Double(audio.length) / format.sampleRate
    guard duration.isFinite, duration <= Self.limit, format.channelCount == 1,
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8192),
      let channel = buffer.floatChannelData?[0]
    else { throw AppIssue("Recording failed. Try again.") }
    guard duration >= 0.1 else { throw silent }
    // Scan only until we find a non-silent sample. Never load a full recording in memory.
    while audio.framePosition < audio.length {
      try Task.checkCancellation()
      try audio.read(into: buffer, frameCount: buffer.frameCapacity)
      guard buffer.frameLength > 0 else { break }
      var peak: Float = 0
      vDSP_maxmgv(channel, 1, &peak, vDSP_Length(buffer.frameLength))
      if peak.isFinite, peak > 0.001 {
        return try AttachmentFile(source: url, voice: true, preview: AudioPreview(duration: duration, levels: levels))
      }
    }
    throw silent
  }
}

// Audio-session calls can block while iOS changes the output route. Serialize
// them off the main actor and never deactivate a newer clip, call or ringtone.
actor SpokenAudioSession {
  static let shared = SpokenAudioSession()
  private var owner: (id: UUID, category: AVAudioSession.Category, mode: AVAudioSession.Mode)?
  private var playing: AVAudioPlayer?

  func activate(_ ticket: UUID, recording: Bool = false) throws {
    try Task.checkCancellation()
    playing?.pause()
    playing = nil
    let session = AVAudioSession.sharedInstance()
    let category: AVAudioSession.Category = recording ? .record : .playback
    let mode: AVAudioSession.Mode = recording ? .default : .spokenAudio
    if session.category != category || session.mode != mode {
      try session.setCategory(category, mode: mode)
    }
    try session.setActive(true)
    owner = (ticket, category, mode)
  }

  func play(_ player: AVAudioPlayer, ticket: UUID) throws -> Bool {
    try activate(ticket)
    // AVAudioPlayer can also activate the route internally on the first play.
    guard !Task.isCancelled, player.play() else {
      release(ticket)
      return false
    }
    playing = player
    if Task.isCancelled {
      release(ticket)
      return false
    }
    return true
  }

  func release(_ ticket: UUID) {
    guard let owner, owner.id == ticket else { return }
    playing?.pause()
    playing = nil
    self.owner = nil
    let session = AVAudioSession.sharedInstance()
    if session.category == owner.category && session.mode == owner.mode {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }
  }
}

@MainActor final class SpokenPlayback {
  private var pending: Task<Void, Never>?
  private var ticket: UUID?
  var requested: Bool { ticket != nil }

  func start(_ player: AVAudioPlayer, completion: @escaping (Bool) -> Void) {
    let next = UUID()
    ticket = next
    pending = Task { [weak self, weak player] in
      do {
        guard let player else { return }
        let started = try await SpokenAudioSession.shared.play(player, ticket: next)
        guard !Task.isCancelled, let self, ticket == next else {
          await SpokenAudioSession.shared.release(next)
          return
        }
        pending = nil
        if !started { cancel() }
        completion(started)
      } catch {
        guard !Task.isCancelled, let self, ticket == next else { return }
        cancel()
        completion(false)
      }
    }
  }

  func cancel() {
    guard let ticket else { return }
    self.ticket = nil
    pending?.cancel()
    pending = nil
    Task { await SpokenAudioSession.shared.release(ticket) }
  }
}

@MainActor @Observable final class RecordingPlayer: NSObject, AVAudioPlayerDelegate {
  let film = FilmPlayback()
  private let playback = SpokenPlayback()
  private(set) var current: Int?
  private(set) var loading: Int?
  private(set) var failed: Int?
  private(set) var player: AVAudioPlayer?
  private(set) var running = false
  private(set) var levels: [CGFloat] = []
  fileprivate var export: RecordingSource?
  private var source: RecordingSource?
  private var work: Task<Void, Never>?

  func stop() {
    film.close()
    work?.cancel()
    work = nil
    player?.delegate = nil
    releaseSession()
    player = nil
    source = nil
    current = nil
    loading = nil
    failed = nil
    levels = []
  }

  func openVideo(_ source: FilmSource, in hub: Hub, autoplay: Bool = false, ready: (() -> Void)? = nil) {
    guard hub.call == nil, hub.incoming == nil, source.available(in: hub) else { return }
    stop()
    film.open(source, in: hub, autoplay: autoplay, ready: ready)
  }

  private func releaseSession() {
    running = false
    playback.cancel()
  }

  private func fail(_ id: Int) {
    stop()
    failed = id
    AccessibilityNotification.Announcement(localCopy("Couldn’t load the recording.")).post()
  }

  private func toggle(_ id: Int) {
    guard current == id, let player else { return }
    if playback.requested {
      releaseSession()
      return
    }
    playback.start(player) { [weak self] started in
      guard let self, current == id else { return }
      if started { running = true } else { fail(id) }
    }
  }

  nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
    Task { @MainActor [weak self] in
      guard let self, self.player === player, let id = current else { return }
      guard flag else { return fail(id) }
      player.currentTime = 0
      releaseSession()
    }
  }

  nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
    Task { @MainActor [weak self] in
      guard let self, self.player === player, let id = current else { return }
      fail(id)
    }
  }

  func play(_ file: SharedFile, in hub: Hub) {
    guard let space = hub.group?.space.id, hub.call == nil, hub.incoming == nil else { return }
    if current == file.id { return toggle(file.id) }
    if loading == file.id { return stop() }
    let api = hub.api
    let screen = hub.screenRevision
    load(file.id, autoplay: true) { [weak hub] in
      let clip = try await RecordingSource(file, space: space, api: api)
      guard let hub, hub.screenRevision == screen, hub.group?.space.id == space, hub.session?.token == api.token,
        hub.call == nil, hub.incoming == nil, hub.group?.files.contains(where: { $0.id == file.id }) == true
      else { throw CancellationError() }
      return clip
    }
  }

  func preview(_ file: AttachmentFile, autoplay: Bool = false) {
    if current == 0 { return toggle(0) }
    if loading == 0 { return stop() }
    load(0, autoplay: autoplay) { RecordingSource(file) }
  }

  // Sending never waits for a second decode of a large file.
  func previewMetadata(for file: AttachmentFile) -> AudioPreview? {
    guard current == 0, source?.url == file.url, let player else { return file.preview }
    if levels.isEmpty, let hint = file.preview { return hint }
    return AudioPreview(duration: player.duration, levels: levels)
  }

  private func load(_ id: Int, autoplay: Bool, fetch: @escaping @MainActor () async throws -> RecordingSource) {
    stop()
    loading = id
    work = Task { [weak self] in
      do {
        let clip = try await fetch()
        let sound = try await clip.open()
        try Task.checkCancellation()
        guard let self else { return }
        source = clip
        sound.delegate = self
        player = sound
        current = id
        loading = nil
        if autoplay { toggle(id) }
        if let peaks = try? await clip.peaks(), !Task.isCancelled, self.player === sound { levels = peaks }
      } catch {
        guard !Task.isCancelled else { return }
        if error is CancellationError { self?.stop() } else { self?.fail(id) }
      }
    }
  }

  func save(_ file: SharedFile, in hub: Hub) {
    guard let space = hub.group?.space.id else { return }
    if current == file.id, let source {
      export = source
      return
    }
    let screen = hub.screenRevision
    let api = hub.api
    hub.transfer {
      let clip = try await RecordingSource(file, space: space, api: api)
      guard hub.screenRevision == screen, hub.group?.space.id == space, hub.session?.token == api.token else { return }
      self.export = clip
    }
  }
}

// Keep one playback session per screen, even for recycled list rows.
private struct RecordingSession: ViewModifier {
  @EnvironmentObject private var hub: Hub
  @Environment(\.scenePhase) private var phase
  let audio: RecordingPlayer

  private var unavailable: Bool {
    if let source = audio.film.source { return !source.available(in: hub) }
    guard let id = audio.current ?? audio.loading, id > 0 else { return false }
    return hub.group?.files.contains { $0.id == id } != true
  }

  func body(content: Content) -> some View {
    content
      .environment(audio)
      .onDisappear { if !audio.film.presenting { audio.stop() } }
      .onChange(of: hub.screenRevision) { audio.stop() }
      .onChange(of: hub.session?.token) {
        audio.stop()
        audio.export = nil
      }
      .onChange(of: phase != .active || hub.incoming != nil || hub.call != nil || unavailable) { _, stop in
        if stop { audio.stop() }
      }
      .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in
        audio.stop()
      }
      .fileExporter(
        isPresented: Binding(get: { audio.export != nil }, set: { if !$0 { audio.export = nil } }),
        item: audio.export, defaultFilename: audio.export?.url.lastPathComponent
      ) { result in
        if case .failure(let error) = result { hub.report(error) }
      }
  }
}

extension View {
  func recordingSession(_ player: RecordingPlayer) -> some View { modifier(RecordingSession(audio: player)) }
}

struct RecordingActions: View {
  @EnvironmentObject private var hub: Hub
  let audio: RecordingPlayer
  let file: SharedFile

  var body: some View {
    Button(localCopy("Save file"), systemImage: "square.and.arrow.down") { audio.save(file, in: hub) }
    Button(localCopy("Share"), systemImage: "square.and.arrow.up") { hub.openFile(file, sharing: true) }
    Button(localCopy("Copy link"), systemImage: "link") {
      let api = hub.api
      guard !api.nearby, let origin = URL(string: api.endpoint), origin.scheme == "https",
        let host = origin.host, !["127.0.0.1", "localhost", "[::1]"].contains(host), let space = hub.group?.space.id
      else {
        hub.error = localCopy("Use a public HTTPS address to share links.")
        return
      }
      UIPasteboard.general.string = "\(api.endpoint)/drive?space=\(space)&file=\(file.id)"
      AccessibilityNotification.Announcement(localCopy("Copied")).post()
    }
  }
}

// The seek region opts out of the parent message’s swipe-to-reply gesture.
// Coordinates stay local so scrolling the chat does not invalidate the row.
struct RecordingSeekBounds: PreferenceKey {
  static let defaultValue = CGRect.zero
  static func reduce(value: inout CGRect, nextValue: () -> CGRect) { value = nextValue() }
}

// Integrate from the last visible point. Crossing the precision threshold
// or reversing at a clamped end must not pull the marker back to the finger.
struct RecordingScrub {
  private var lastX: CGFloat
  private(set) var fraction: CGFloat
  private(set) var precise = false

  init(x: CGFloat, width: CGFloat) {
    lastX = x
    fraction = min(1, max(0, x / max(1, width)))
  }

  mutating func update(x: CGFloat, dy: CGFloat, width: CGFloat) {
    let fine = abs(dy) > 24
    if fine == precise {
      let step = (x - lastX) / max(1, width) * (fine ? 0.2 : 1)
      fraction = min(1, max(0, fraction + step))
    }
    lastX = x
    precise = fine
  }
}

// Decide the axis before the list starts scrolling. Once captured, vertical
// travel controls precision and only the original touch adjusts the position.
struct RecordingSeek: UIViewRepresentable {
  @Binding var preview: RecordingScrub?
  let commit: (CGFloat) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> UIView {
    let view = UIView()
    let pan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.drag))
    pan.maximumNumberOfTouches = 1
    pan.delegate = context.coordinator
    let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tap))
    tap.delegate = context.coordinator
    tap.require(toFail: pan)
    view.addGestureRecognizer(pan)
    view.addGestureRecognizer(tap)
    return view
  }

  func updateUIView(_ view: UIView, context: Context) {
    context.coordinator.control = self
    view.isUserInteractionEnabled = context.environment.isEnabled
  }

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    var control: RecordingSeek
    init(_ control: RecordingSeek) { self.control = control }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
      gestureRecognizer.numberOfTouches == 0
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
      guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return true }
      let travel = pan.translation(in: pan.view)
      return abs(travel.x) > abs(travel.y)
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
    ) -> Bool {
      gestureRecognizer is UIPanGestureRecognizer && other === (other.view as? UIScrollView)?.panGestureRecognizer
    }

    @objc func tap(_ tap: UITapGestureRecognizer) {
      guard let view = tap.view else { return }
      control.commit(RecordingScrub(x: tap.location(in: view).x, width: view.bounds.width).fraction)
    }

    @objc func drag(_ pan: UIPanGestureRecognizer) {
      guard let view = pan.view, view.window != nil, view.isUserInteractionEnabled,
        pan.state == .began || pan.state == .changed || pan.state == .ended
      else {
        control.preview = nil
        return
      }
      guard pan.state == .began || control.preview != nil else { return }
      let width = view.bounds.width
      let x = pan.location(in: view).x
      var scrub = control.preview ?? RecordingScrub(x: x, width: width)
      scrub.update(x: x, dy: pan.translation(in: view).y, width: width)
      if pan.state == .ended {
        control.preview = nil
        control.commit(scrub.fraction)
      } else {
        control.preview = scrub
      }
    }
  }
}

func recordingTime(_ seconds: TimeInterval) -> String {
  String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
}

// An unnamed note keeps the compact voice controls. A named attachment
// needs room for its title and a separate, full-width seek target.
enum RecordingLayout {
  case voice
  case file(String)

  init(name: String, voice: Bool = false) {
    let title = (name as NSString).deletingPathExtension.trimmingCharacters(in: .whitespacesAndNewlines)
    self = voice || title.isEmpty ? .voice : .file(title)
  }

  var isFile: Bool { if case .file = self { return true } else { return false } }
  var ink: Color { isFile ? Color(red: 18 / 255, green: 42 / 255, blue: 58 / 255) : .recordingInk }
  var symbol: Color { isFile ? Color(red: 38 / 255, green: 76 / 255, blue: 100 / 255) : .recordingText }
  var wave: Color { isFile ? Color(red: 48 / 255, green: 86 / 255, blue: 115 / 255) : .recordingWave }
  var played: Color { isFile ? Color(red: 138 / 255, green: 67 / 255, blue: 25 / 255) : .white }
  var background: Color { isFile ? Color(red: 213 / 255, green: 231 / 255, blue: 242 / 255) : .recordingSurface }
  var plotHeight: CGFloat { isFile ? 45 : 38 }
  var trackHeight: CGFloat { isFile ? 53 : 48 }
}

extension EnvironmentValues {
  @Entry var recordingLayout = RecordingLayout.voice
}

private struct RecordingPosition: View {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  let player: AVAudioPlayer
  let running: Bool
  let bars: Path
  let width: CGFloat
  @State private var resting: TimeInterval?
  @State private var scrub: RecordingScrub?

  private func seek(_ seconds: TimeInterval) {
    player.currentTime = min(max(seconds, 0), player.duration)
    resting = player.currentTime
  }

  private func step(forward: Bool) {
    let seconds = min(5, player.duration / 10)
    seek(player.currentTime + (forward ? seconds : -seconds))
  }

  var body: some View {
    // Aim for one point of travel per frame on short clips.
    let rate = reduced ? 15 : min(60, max(15, ceil(Double(width) / player.duration)))
    let paused = !running || scrub != nil || phase != .active
    TimelineView(.animation(minimumInterval: 1 / rate, paused: paused)) { _ in
      let now = running ? player.currentTime : resting ?? player.currentTime
      let fraction = scrub?.fraction ?? max(0, min(1, now / player.duration))
      let total = max(1, player.duration.rounded())
      let elapsed = recordingTime(fraction == 1 ? total : fraction * player.duration)
      RecordingWaveform(bars: bars, fraction: fraction)
        .overlay(alignment: .top) {
          if let scrub {
            Text(elapsed + (scrub.precise ? " ⅕" : ""))
              .font(.caption.monospacedDigit().weight(.medium))
              .foregroundStyle(Color.recordingInk)
              .padding(.horizontal, 8).padding(.vertical, 3)
              .background(Color.coal, in: Capsule())
              .fixedSize().offset(y: -24)
              .allowsHitTesting(false).accessibilityHidden(true)
          }
        }
        .focusable()
        .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow, .home, .end]) { key in
          guard scrub == nil else { return .ignored }
          switch key.key {
          case .home: seek(0)
          case .end: seek(player.duration)
          default: step(forward: key.key == .rightArrow || key.key == .upArrow)
          }
          return .handled
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(localCopy("Recording position"))
        .accessibilityValue(elapsed + " / " + recordingTime(total))
        .accessibilityAdjustableAction { direction in
          if scrub == nil { step(forward: direction == .increment) }
        }
        .accessibilityIdentifier("audio.position")
    }
    .overlay {
      RecordingSeek(preview: $scrub) { seek($0 * player.duration) }.accessibilityHidden(true)
    }
    .onChange(of: running) { resting = nil }
    .onDisappear { scrub = nil }
  }
}

// Rebuild the bars only when the measurement or display size changes.
private struct RecordingEnvelope: Equatable {
  let levels: [CGFloat]
  let size: CGSize

  func bars() -> Path {
    var track = Path()
    guard !levels.isEmpty, size.width > 0, size.height > 0 else { return track }
    let count = max(1, Int(size.width / 6.4))
    let step = size.width / CGFloat(count)
    let width = min(step, max(3, step - 2.1))
    for i in 0..<count {
      let start = i * levels.count / count
      let end = ((i + 1) * levels.count + count - 1) / count
      let window = levels[start..<end]
      let mean = window.reduce(0, +) / CGFloat(window.count)
      let value = min(1, max(0, 0.42 * mean + 0.58 * (window.max() ?? 0)))
      let height = min(size.height, max(4, pow(value, 1.17) * size.height * 0.86))
      let radius = min(width, height) / 2
      let x = step * CGFloat(i) + min(1, step - width)
      track.addRoundedRect(
        in: CGRect(x: x, y: (size.height - height) / 2, width: width, height: height),
        cornerSize: CGSize(width: radius, height: radius))
    }
    return track
  }
}

private struct RecordingWaveform: View {
  @Environment(\.recordingLayout) private var layout
  let bars: Path
  let fraction: CGFloat?

  var body: some View {
    Canvas { context, size in
      let width = size.width
      let height = size.height
      guard width > 0 && height > 0 else { return }
      let position = fraction ?? 0
      let fill = GraphicsContext.Shading.linearGradient(
        Gradient(stops: [
          .init(color: layout.played, location: position), .init(color: layout.wave, location: position),
        ]), startPoint: .zero, endPoint: CGPoint(x: width, y: 0))
      if bars.isEmpty {
        // Legacy recordings have no envelope until the first play.
        var line = Path()
        line.move(to: CGPoint(x: 1, y: height / 2))
        line.addLine(to: CGPoint(x: width - 1, y: height / 2))
        context.stroke(line, with: fill, style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [1, 5]))
      } else {
        context.fill(bars, with: fill)
      }
      if let fraction {
        let left = max(0, min(width - 1.5, width * fraction - 0.75))
        let marker = CGRect(x: left, y: 0, width: 1.5, height: height)
        context.fill(Path(roundedRect: marker, cornerRadius: 0.75), with: .color(layout.played))
      }
    }
    .frame(height: layout.plotHeight)
    .frame(maxWidth: .infinity, minHeight: layout.trackHeight)
    .contentShape(Rectangle())
  }
}

private struct RecordingTrack: View {
  @Environment(\.recordingLayout) private var layout
  let player: AVAudioPlayer?
  let running: Bool
  let levels: [CGFloat]
  let action: () -> Void
  @State private var bars = Path()

  var body: some View {
    GeometryReader { area in
      let width = area.size.width
      let envelope = RecordingEnvelope(levels: levels, size: CGSize(width: width, height: layout.plotHeight))
      Group {
        if let player {
          RecordingPosition(player: player, running: running, bars: bars, width: width)
            .id(ObjectIdentifier(player))
        } else {
          RecordingWaveform(bars: bars, fraction: nil)
            .onTapGesture(perform: action).accessibilityHidden(true)
        }
      }
      .onChange(of: envelope, initial: true) { _, value in bars = value.bars() }
      .preference(key: RecordingSeekBounds.self, value: area.frame(in: .named("recordingRow")))
    }
    .frame(minWidth: CoronaStyle.minimumTarget, maxWidth: .infinity)
    .frame(height: layout.trackHeight)
    .padding(.horizontal, layout.isFile ? 1 : 6)
  }
}

// Only the symbol reacts to a press. The native button keeps its hit area.
extension EnvironmentValues {
  @Entry fileprivate var playbackPressed = false
}

struct PlaybackFeedback: PrimitiveButtonStyle {
  @Environment(\.isEnabled) private var enabled
  @GestureState private var pressed = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .environment(\.playbackPressed, enabled && pressed)
      .frame(minHeight: CoronaStyle.minimumTarget)
      .contentShape(Rectangle())
      .opacity(enabled ? 1 : 0.56)
      // The standard button can coalesce a quick second tap while the
      // symbol is changing. Each completed tap should reverse playback.
      .onTapGesture { if enabled { configuration.trigger() } }
      .simultaneousGesture(
        LongPressGesture(minimumDuration: .infinity)
          .updating($pressed) { value, state, _ in state = value }
      )
      .accessibilityRepresentation {
        Button(configuration).buttonStyle(.plain)
      }
  }
}

private struct PlaybackSymbol: Shape {
  let split: CGFloat

  // Matching vertices of the two halves, in percent of the 19 × 22 pt drawing area.
  private static let halves: [[(CGFloat, CGFloat, CGFloat, CGFloat)]] = [
    [
      (4, 11, 1, 13), (6, 6, 4, 8), (10, 4, 9, 6), (15, 5, 24, 6), (53, 24, 30, 10),
      (53, 76, 30, 90), (15, 95, 24, 94), (10, 96, 9, 94), (6, 94, 4, 92), (4, 89, 1, 87),
    ],
    [
      (50, 22, 64, 11), (92, 43, 69, 6), (97, 46, 85, 6), (98, 50, 90, 8), (97, 54, 93, 13),
      (92, 57, 93, 87), (50, 78, 89, 93), (50, 67, 84, 94), (50, 50, 69, 94), (50, 34, 64, 89),
    ],
  ]

  func path(in rect: CGRect) -> Path {
    var path = Path()
    let scale = min(rect.width, rect.height) / 28
    for half in Self.halves {
      for (index, vertex) in half.enumerated() {
        let (x, y, endX, endY) = vertex
        let point = CGPoint(
          x: rect.midX + scale * (-9 + 0.19 * (x + (endX - x) * split)),
          y: rect.midY + scale * (-11 + 0.22 * (y + (endY - y) * split)))
        if index == 0 { path.move(to: point) } else { path.addLine(to: point) }
      }
      path.closeSubpath()
    }
    return path
  }
}

struct PlaybackGlyph: View {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @Environment(\.isEnabled) private var enabled
  @Environment(\.playbackPressed) private var pressed
  @State private var presses = 0
  let running: Bool
  var loading = false
  var ink: Color = .recordingPlay

  private struct Frame {
    var split: CGFloat
    var scale: CGFloat = 1
  }

  @ViewBuilder private func symbol(_ frame: Frame) -> some View {
    if loading {
      ProgressView().tint(ink)
    } else {
      PlaybackSymbol(split: frame.split).fill(ink).frame(width: 28, height: 28)
        .scaleEffect(running ? frame.scale : 1)
    }
  }

  var body: some View {
    let settled = Frame(split: running ? 1 : 0)
    Group {
      if enabled && !reduced && phase == .active {
        // A new trigger starts at the displayed split, even mid-reversal.
        // Mounting an already playing row uses the settled frame.
        KeyframeAnimator(initialValue: settled, trigger: running) { frame in
          symbol(frame)
        } keyframes: { _ in
          KeyframeTrack(\.split) {
            LinearKeyframe(settled.split, duration: CoronaStyle.transition, timingCurve: CoronaStyle.recordingCurve)
          }
          KeyframeTrack(\.scale) {
            if running {
              LinearKeyframe(1.11, duration: 0.292 * 0.42, timingCurve: CoronaStyle.recordingCurve)
              LinearKeyframe(1, duration: 0.292 * 0.58, timingCurve: CoronaStyle.recordingCurve)
            } else {
              MoveKeyframe(1)
            }
          }
        }
        .keyframeAnimator(initialValue: CGFloat(1), trigger: presses) { view, progress in
          let compression = min(progress / 0.32, (1 - progress) / 0.68)
          view.scaleEffect(1 - 0.056 * compression)
        } keyframes: { _ in
          KeyframeTrack(\.self) {
            MoveKeyframe(0)
            LinearKeyframe(1, duration: 0.205, timingCurve: CoronaStyle.recordingCurve)
          }
        }
        .onChange(of: pressed) { if pressed { presses &+= 1 } }
      } else {
        symbol(settled).opacity(pressed ? 0.72 : 1)
      }
    }
    .frame(width: CoronaStyle.minimumTarget, height: 46)
    .allowsHitTesting(false).accessibilityHidden(true)
  }
}

// Keep just the measured duration and envelope when another row takes over.
// The audio and its temporary file stay with the single active player.
private struct RecordingMeasurement: Equatable {
  let duration: TimeInterval
  let levels: [CGFloat]
}

struct RecordingControl<Actions: View, Accessory: View>: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.recordingLayout) private var layout
  @Environment(\.dynamicTypeSize) private var type
  @ScaledMetric(relativeTo: .callout) private var timeWidth: CGFloat = 48
  @ScaledMetric(relativeTo: .headline) private var titleSize: CGFloat = 19
  @State private var measured: RecordingMeasurement?
  let audio: RecordingPlayer
  let id: Int
  let name, details: String
  let sizeLabel: String
  let preview: AudioPreview?
  let action: () -> Void
  @ViewBuilder let actions: Actions
  @ViewBuilder let accessory: Accessory

  private var busy: Bool { hub.call != nil || hub.incoming != nil }

  private func play(running: Bool) -> some View {
    let loading = audio.loading == id
    return Button(action: action) {
      PlaybackGlyph(
        running: running, loading: loading,
        ink: layout.isFile ? Color(red: 235 / 255, green: 249 / 255, blue: 1) : .recordingPlay
      )
      .frame(width: layout.isFile ? 49 : 44, height: layout.isFile ? 49 : 46)
      .background {
        if layout.isFile { Circle().fill(Color(red: 21 / 255, green: 40 / 255, blue: 56 / 255)) }
      }
    }
    .buttonStyle(PlaybackFeedback()).disabled(busy)
    .accessibilityLabel(localCopy(loading ? "Cancel" : running ? "Pause recording" : "Play recording"))
    .accessibilityValue(name)
    .accessibilityIdentifier("audio.play")
  }

  private func options(_ duration: String?) -> some View {
    Menu {
      Text(name.isEmpty ? details : name + " · " + details)
      Divider()
      actions
    } label: {
      Text(duration ?? sizeLabel)
        .font((layout.isFile ? Font.subheadline : .callout).weight(.semibold).monospacedDigit())
        .lineLimit(1).minimumScaleFactor(0.5)
        .frame(width: min(84, max(layout.isFile ? 52 : 48, timeWidth)), height: 48)
        .contentShape(Rectangle())
    }
    .menuIndicator(.hidden).buttonStyle(TouchFeedback())
    .accessibilityLabel(localCopy("Voice message options"))
    .accessibilityValue([duration, name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
    .accessibilityIdentifier("audio.options")
  }

  private func title(_ text: String) -> some View {
    Text(verbatim: text).font(.system(size: titleSize, weight: .semibold))
      .tracking(-0.035 * titleSize)
      .lineLimit(type.isAccessibilitySize ? nil : 1).truncationMode(.middle)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  var body: some View {
    let player = audio.current == id ? audio.player : nil
    let running = player != nil && audio.running
    let fallback = measured ?? preview.map { RecordingMeasurement(duration: $0.duration, levels: $0.levels) }
    let current = player.map {
      RecordingMeasurement(duration: $0.duration, levels: audio.levels.isEmpty ? fallback?.levels ?? [] : audio.levels)
    }
    let measurement = current ?? fallback
    let duration = measurement.map { recordingTime(max(1, $0.duration.rounded())) }
    let track = RecordingTrack(player: player, running: running, levels: measurement?.levels ?? [], action: action)
      .disabled(busy)
    VStack(alignment: .leading, spacing: 0) {
      switch layout {
      case .voice:
        HStack(spacing: 4) {
          play(running: running)
          options(duration)
          track
          accessory
        }
        .padding(.leading, 5).padding(.trailing, 10).frame(minHeight: 64)
      case .file(let name):
        VStack(alignment: .leading, spacing: 4) {
          if type.isAccessibilitySize { title(name) }
          HStack(spacing: 7) {
            if type.isAccessibilitySize { Spacer(minLength: 0) } else { title(name) }
            options(duration)
            accessory
            play(running: running)
          }
          track
        }
        .padding(.top, 13).padding(.horizontal, 15).padding(.bottom, 7)
      }
      if audio.failed == id {
        Text(localCopy("Couldn’t load the recording.")).font(.footnote)
          .foregroundStyle(layout.isFile ? layout.played : Color.bloom)
          .padding(.horizontal, 17).padding(.bottom, 12)
      }
    }
    .onChange(of: current, initial: true) { _, value in
      if let value { measured = value }
    }
  }
}

struct RecordingCard<Content: View>: View {
  let name: String
  var voice = false
  @ViewBuilder let content: Content

  var body: some View {
    let layout = RecordingLayout(name: name, voice: voice)
    VStack(alignment: .leading, spacing: 0) { content }
      .foregroundStyle(layout.ink)
      .environment(\.recordingLayout, layout)
      .background(layout.background, in: RoundedRectangle(cornerRadius: layout.isFile ? 23 : 32))
      .frame(maxWidth: layout.isFile ? .infinity : 356, alignment: .leading)
  }
}

struct AudioAttachment: View {
  let file: AttachmentFile
  var sending = false
  let audio: RecordingPlayer

  var body: some View {
    let details = ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file)
    RecordingCard(name: file.name, voice: file.voice) {
      RecordingControl(
        audio: audio, id: 0, name: file.name, details: details, sizeLabel: details, preview: file.preview,
        action: { audio.preview(file, autoplay: true) }
      ) {
        ShareLink(item: file.url) { Label(localCopy("Share"), systemImage: "square.and.arrow.up") }
      } accessory: {
        EmptyView()
      }
      .id(file.url)
    }
    .disabled(sending)
    .recordingSession(audio)
    .onChange(of: file.url, initial: true) {
      audio.stop()
      audio.preview(file)
    }
    .onChange(of: sending) { _, sending in if sending { audio.stop() } }
  }
}
