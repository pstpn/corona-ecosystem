import SwiftUI

enum TranscriptState: Equatable {
  case progress
  case text(String, language: String, hint: String)
  case problem(String)

  var working: Bool {
    if case .progress = self { return true }
    return false
  }

  static func message(_ code: String) -> String {
    let key =
      switch code {
      case "unsupported": "This device cannot run offline transcription."
      case "network": "Speech pack unavailable. Check your connection."
      case "checksum": "The speech pack failed verification."
      case "storage": "Couldn’t save the pack. Check free space on this device."
      case "silent": "No speech detected."
      case "noTrack": "No audio track in this video."
      case "format": "This audio format cannot be decoded."
      case "long": "Choose a recording up to 10 minutes long."
      case "file": "Couldn’t load the recording."
      default: "Couldn’t transcribe this recording."
      }
    return localCopy(key)
  }
}

// One owner per conversation. Only the visible recording observes the play
// head. The rest of the history stays out of the playback update loop.
@MainActor @Observable final class VoiceNotes {
  // The destination belongs to the conversation. The originating row can
  // be recycled or removed while the pack is being installed.
  struct Request: Identifiable {
    let id = UUID()
    let file: SharedFile
    let post, screen: Int
    let channel, token, hint: String

    @MainActor func matches(_ hub: Hub) -> Bool {
      hub.session?.token == token && hub.channel == channel
        && hub.messages.contains { $0.id == post && $0.file == file.id }
        && hub.group?.files.contains(file) == true
    }
  }

  let engine = SpeechEngine()
  private var saved: [Int: TranscriptState] = [:]
  private(set) var visible: [Int: TranscriptState] = [:]
  private var processing: Request?
  var setup: Request?
  let audio = RecordingPlayer()
  private(set) var reveal: TranscriptReveal?

  func close() {
    stop()
    engine.close()
    processing = nil
    setup = nil
    reveal = nil
    saved.removeAll()
    visible.removeAll()
  }

  func remove(_ id: Int) {
    if audio.film.source?.id == id { audio.film.close() }
    if setup?.file.id == id { setup = nil }
    if audio.current == id || audio.loading == id || audio.failed == id { stop() }
    if processing?.file.id == id {
      engine.cancel()
      processing = nil
    }
    if reveal?.file == id { reveal = nil }
    saved[id] = nil
    visible[id] = nil
  }

  func removeMissing(in hub: Hub) {
    var tracked = Set(visible.keys).union(saved.keys)
    if let processing { tracked.insert(processing.file.id) }
    if let setup { tracked.insert(setup.file.id) }
    if let id = audio.film.source?.id { tracked.insert(id) }
    let remaining = Set(hub.messages.compactMap(\.file)).intersection(hub.group?.files.map(\.id) ?? [])
    for id in tracked.subtracting(remaining) { remove(id) }
  }

  func cancelVideo(_ id: Int) {
    guard processing?.file.id == id, processing?.file.video == true else { return }
    engine.cancel()
    processing = nil
    visible[id] = nil
  }

  func stop() { audio.stop() }

  func play(_ file: SharedFile, in hub: Hub) {
    guard hub.chatVisible else { return }
    audio.play(file, in: hub)
  }

  func toggle(_ file: SharedFile, post: Int, in hub: Hub) {
    if visible[file.id] != nil || processing?.file.id == file.id {
      if processing?.file.id == file.id {
        engine.cancel()
        processing = nil
      }
      visible[file.id] = nil
    } else if let result = saved[file.id] {
      if case .text(let text, _, _) = result { reveal = TranscriptReveal(file: file.id, text: text) }
      visible[file.id] = result
    } else if file.video && audio.film.clip(for: file.id) == nil {
      audio.openVideo(.shared(file), in: hub) { [weak self, weak hub] in
        guard let self, let hub, hub.chatVisible, hub.messages.contains(where: { $0.id == post && $0.file == file.id })
        else { return }
        self.transcribe(file, post: post, in: hub)
      }
    } else {
      transcribe(file, post: post, in: hub)
    }
  }

  func transcribe(_ file: SharedFile, post: Int, in hub: Hub, hint: String = "auto") {
    let request = Request(
      file: file, post: post, screen: hub.screenRevision, channel: hub.channel, token: hub.api.token, hint: hint)
    transcribe(request, in: hub)
  }

  func transcribe(_ request: Request, in hub: Hub) {
    guard hub.chatVisible, hub.screenRevision == request.screen, request.matches(hub), let space = hub.group?.space.id
    else { return }
    let id = request.file.id
    let activeClip = audio.film.clip(for: id)
    if let clip = activeClip, clip.audio == nil || clip.duration > 600 {
      visible[id] = .problem(clip.audio == nil ? "noTrack" : "long")
      return
    }
    if let processing { visible[processing.file.id] = nil }
    if case .problem = visible[id] { visible[id] = nil }
    let api = hub.api
    processing = request
    if request.file.video { visible[id] = .progress }
    // The engine checks its local pack before requesting any audio. Keep
    // the bubble unchanged until it actually starts reading this clip.
    let read: SpeechEngine.Reader = {
      if request.file.video {
        let clip: FilmClip
        if let activeClip {
          clip = activeClip
        } else {
          clip = try await FilmClip.open(.shared(request.file), space: space, service: api)
        }
        do {
          return try await clip.speech()
        } catch let error as SpeechEngine.ReaderError {
          throw error
        } catch {
          try Task.checkCancellation()
          throw SpeechEngine.ReaderError.format
        }
      }
      return try await api.recording(request.file, in: space)
    }
    engine.run(.transcribe, language: request.hint, reader: read) {
      [weak self, weak hub] event in
      guard let self, processing?.id == request.id else { return }
      guard let hub, request.matches(hub) else {
        remove(id)
        return
      }
      switch event.type {
      case "reading": visible[id] = .progress
      case "result":
        processing = nil
        let text = event.text ?? ""
        let result = TranscriptState.text(text, language: event.language ?? "", hint: request.hint)
        saved[id] = result
        reveal = TranscriptReveal(file: id, text: text)
        visible[id] = result
      case "error":
        processing = nil
        if event.code == "setup" {
          visible[id] = nil
          guard hub.chatVisible, hub.screenRevision == request.screen, !audio.film.expanded,
            hub.error == nil, hub.incoming == nil
          else { return }
          if audio.film.clip(for: id) != nil {
            audio.film.player?.pause()
            audio.film.awaitingPack = true
          } else {
            stop()
          }
          setup = request
        } else {
          visible[id] = .problem(event.code ?? "engine")
        }
      default: break
      }
    }
  }
}

// Keep the full, selectable text in its final layout. The first fourteen
// words have separate beats and the remaining groups overlap more closely.
struct TranscriptReveal {
  let file: Int
  let chunks: [String]
  let delays: [TimeInterval]
  let frames: [Date]
  let start: Date
  let duration: TimeInterval

  init(file: Int, text: String, start: Date = .now) {
    self.file = file
    self.start = start
    let words = text.split(whereSeparator: \.isWhitespace)
    let beat = min(88, 510 / Double(max(1, min(13, words.count - 1))))
    let quick = min(29, 550 / Double(max(1, words.count - 13)))
    let group = max(1, (words.count - 14 + 51) / 52)
    var pieces: [String] = []
    var onsets: [TimeInterval] = []
    var cursor = text.startIndex
    var index = 0
    repeat {
      let next = min(words.count, index + (index < 14 ? 1 : group))
      let boundary = next < words.count ? words[next].startIndex : text.endIndex
      let delay = 54 + Double(min(index, 13)) * beat + Double(max(0, index - 13)) * quick
      onsets.append(delay.rounded() / 1000)
      pieces.append(String(text[cursor..<boundary]))
      index = next
      cursor = boundary
    } while index < words.count
    chunks = pieces
    delays = onsets
    let seconds = (onsets.last ?? 0) + 0.205
    duration = seconds
    let ticks = Int(ceil(seconds * (words.count > 16 ? 30 : 60)))
    frames = (0...ticks).map { start.addingTimeInterval(seconds * Double($0) / Double(ticks)) }
  }

  func progress(_ index: Int, at date: Date) -> Double {
    min(1, max(0, (date.timeIntervalSince(start) - delays[index]) / 0.205))
  }

  func faded(at date: Date, ink: Color) -> AttributedString {
    var output = AttributedString()
    for (index, chunk) in chunks.enumerated() {
      var phrase = AttributedString(chunk)
      phrase.foregroundColor = ink.opacity(UnitCurve.easeOut.value(at: progress(index, at: date)))
      output.append(phrase)
    }
    return output
  }
}

// Change opacity after line breaking so the words never move surrounding rows.
@available(iOS 18, macOS 15, *)
private struct TranscriptInk: TextRenderer {
  private struct Piece: TextAttribute { let index: Int }
  let reveal: TranscriptReveal
  let date: Date

  static func marked(_ chunks: [String]) -> Text {
    chunks.enumerated().reduce(Text(verbatim: "")) { text, chunk in
      let word = Text(verbatim: chunk.element).customAttribute(Piece(index: chunk.offset))
      return Text("\(text)\(word)")
    }
  }

  func draw(layout: Text.Layout, in context: inout GraphicsContext) {
    for line in layout {
      for run in line {
        let progress = reveal.progress(run[Piece.self]?.index ?? 0, at: date)
        var ink = context
        ink.opacity *= UnitCurve.easeOut.value(at: progress)
        ink.draw(run)
      }
    }
  }
}

private struct TranscriptText: View {
  @Environment(\.recordingLayout) private var layout
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  let text: String
  let reveal: TranscriptReveal?

  var body: some View {
    Group {
      if !reduced, phase == .active, let reveal, Date.now.timeIntervalSince(reveal.start) < reveal.duration {
        if #available(iOS 18, macOS 15, *) {
          let marked = TranscriptInk.marked(reveal.chunks)
          TimelineView(.explicit(reveal.frames)) { tick in
            marked.textRenderer(TranscriptInk(reveal: reveal, date: tick.date))
          }
        } else {
          TimelineView(.explicit(reveal.frames)) { tick in
            Text(reveal.faded(at: tick.date, ink: layout.ink))
          }
        }
      } else {
        Text(text)
      }
    }
    .font(.body).foregroundStyle(layout.ink).lineLimit(nil).multilineTextAlignment(.leading)
    .textSelection(.enabled)
    .frame(maxWidth: .infinity, alignment: .leading)
    .fixedSize(horizontal: false, vertical: true)
    .accessibilityElement(children: .ignore).accessibilityLabel(text)
  }
}

struct TranscriptActions: View {
  @Environment(VoiceNotes.self) private var notes
  @EnvironmentObject private var hub: Hub
  let file: SharedFile
  let post: Int
  let copy: (String) -> Void

  var body: some View {
    switch notes.visible[file.id] {
    case .text(let text, let language, let hint):
      Button(localCopy("Copy transcript"), systemImage: "doc.on.doc") { copy(text) }
      languages(hint, detected: language)
      Button(localCopy("Retry"), systemImage: "arrow.clockwise") {
        notes.transcribe(file, post: post, in: hub, hint: hint)
      }
    case .problem(let code):
      if !["format", "long", "unsupported", "noTrack"].contains(code) {
        Button(localCopy("Retry"), systemImage: "arrow.clockwise") { notes.transcribe(file, post: post, in: hub) }
        languages("auto")
      }
    default: EmptyView()
    }
  }

  private func languages(_ hint: String, detected: String = "") -> some View {
    Menu(localCopy("Transcript language"), systemImage: "globe") {
      Picker(
        localCopy("Transcript language"),
        selection: Binding(
          get: { hint },
          set: { notes.transcribe(file, post: post, in: hub, hint: $0) })
      ) {
        Text(localCopy("Automatic") + (hint == "auto" && !detected.isEmpty ? " · " + detected.uppercased() : ""))
          .tag("auto")
        Text("Русский").tag("ru")
        Text("English").tag("en")
        Text("Українська").tag("uk")
      }
    }
  }
}

struct TranscriptBubble: View {
  @Environment(\.accessibilityReduceMotion) private var reduced
  let expanded: Bool

  private static let icon = Path { path in
    path.move(to: CGPoint(x: 7, y: 4))
    path.addLine(to: CGPoint(x: 17, y: 4))
    path.addQuadCurve(to: CGPoint(x: 21, y: 8), control: CGPoint(x: 21, y: 4))
    path.addLine(to: CGPoint(x: 21, y: 15))
    path.addQuadCurve(to: CGPoint(x: 17, y: 19), control: CGPoint(x: 21, y: 19))
    path.addLine(to: CGPoint(x: 9, y: 19))
    path.addLine(to: CGPoint(x: 4, y: 21))
    path.addLine(to: CGPoint(x: 4, y: 18))
    path.addQuadCurve(to: CGPoint(x: 3, y: 15), control: CGPoint(x: 3, y: 17))
    path.addLine(to: CGPoint(x: 3, y: 8))
    path.addQuadCurve(to: CGPoint(x: 7, y: 4), control: CGPoint(x: 3, y: 4))
    path.closeSubpath()
    path.move(to: CGPoint(x: 8, y: 10))
    path.addLine(to: CGPoint(x: 16, y: 10))
    path.move(to: CGPoint(x: 8, y: 14))
    path.addLine(to: CGPoint(x: 13, y: 14))
  }

  var body: some View {
    Self.icon.stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
      .frame(width: 24, height: 24)
      .overlay {
        Path { line in
          line.move(to: CGPoint(x: 4.375, y: 28))
          line.addLine(to: CGPoint(x: 19.625, y: 28))
        }
        .trim(from: expanded ? 0 : 0.5, to: expanded ? 1 : 0.5)
        .stroke(style: StrokeStyle(lineWidth: 1.75, lineCap: .round))
        .opacity(expanded ? 1 : 0)
        .animation(
          reduced ? nil : .timingCurve(CoronaStyle.recordingCurve, duration: CoronaStyle.transition), value: expanded)
      }
      .accessibilityHidden(true)
  }
}

struct VoiceNote<Actions: View>: View {
  @Environment(VoiceNotes.self) private var notes
  @EnvironmentObject private var hub: Hub
  let file: SharedFile
  let post: Int
  let actions: Actions

  init(file: SharedFile, post: Int, @ViewBuilder actions: () -> Actions = { EmptyView() }) {
    self.file = file
    self.post = post
    self.actions = actions()
  }

  private var state: TranscriptState? { notes.visible[file.id] }

  private var transcriptAction: String {
    localCopy(state == nil ? "Transcribe" : state?.working == true ? "Cancel" : "Hide transcript")
  }

  private func toggleTranscript() {
    notes.toggle(file, post: post, in: hub)
  }

  var body: some View {
    Group {
      if file.video {
        VStack(alignment: .leading, spacing: 0) {
          FilmAttachment(source: .shared(file), audio: notes.audio, transcript: state, speech: toggleTranscript)
          if let state, !state.working {
            transcript(state).fixedSize(horizontal: false, vertical: true).padding(.horizontal, 4)
          }
        }
        .frame(maxWidth: 560, alignment: .leading)
      } else {
        recording
      }
    }
    .onDisappear {
      if file.video && !notes.audio.film.presenting { notes.cancelVideo(file.id) }
      if !hub.messages.contains(where: { $0.file == file.id })
        || hub.group?.files.contains(where: { $0.id == file.id }) != true
      {
        notes.remove(file.id)
      }
    }
  }

  private var recording: some View {
    let layout = RecordingLayout(name: file.name, voice: file.voice == true)
    return RecordingCard(name: file.name, voice: file.voice == true) {
      RecordingControl(
        audio: notes.audio, id: file.id, name: file.name, details: file.bytes, sizeLabel: file.bytes,
        preview: file.audioPreview, action: { notes.play(file, in: hub) }
      ) {
        Button(transcriptAction, action: toggleTranscript)
        actions
      } accessory: {
        Button(action: toggleTranscript) {
          ZStack {
            let working = state?.working == true
            TranscriptBubble(expanded: state != nil && !working).opacity(working ? 0 : 1)
            if working {
              ProgressView().tint(layout.symbol)
            }
          }
          .foregroundStyle(layout.symbol)
          .frame(width: layout.isFile ? 46 : CoronaStyle.minimumTarget, height: 46)
        }
        .buttonStyle(TouchFeedback(rays: state == nil))
        .accessibilityLabel(transcriptAction)
        .accessibilityIdentifier("voice.transcribe")
      }
      .id(file.id)
      if let state, !state.working {
        transcript(state)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, layout.isFile ? 16 : 14).padding(.bottom, 8)
      }
    }
  }

  private func transcript(_ state: TranscriptState) -> some View {
    Menu {
      actions
    } label: {
      switch state {
      case .progress: EmptyView()
      case .problem(let code):
        Text(TranscriptState.message(code)).font(.subheadline)
          .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
      case .text(let text, _, _):
        TranscriptText(text: text, reveal: notes.reveal?.file == file.id ? notes.reveal : nil)
      }
    }
    .menuIndicator(.hidden).buttonStyle(TouchFeedback(rays: false))
    .accessibilityHint(localCopy("Message actions"))
  }
}
