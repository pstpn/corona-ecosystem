import AVFoundation
import PhotosUI
import QuickLookThumbnailing
import SwiftUI
import UniformTypeIdentifiers

private let glide = Animation.timingCurve(0.16, 0.88, 0.25, 1, duration: CoronaStyle.transition)

// MARK: - Attachments

extension AttachmentFile: Transferable {
  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .image) { try AttachmentFile(source: $0.file) }
    FileRepresentation(importedContentType: .movie) { try AttachmentFile(source: $0.file) }
  }

  static func capture(_ image: UIImage) async throws -> AttachmentFile {
    try Task.checkCancellation()
    guard let data = image.jpegData(compressionQuality: 0.9) else {
      throw AppIssue("Couldn’t open this file. Choose another.")
    }
    return try AttachmentFile(photo: data)
  }
}

// The ticket belongs to this sheet and destination. A late permission result,
// encoder callback or audio route change must never revive a cancelled recording.
@MainActor @Observable private final class VoiceCapture: NSObject, AVAudioRecorderDelegate {
  enum State { case idle, requesting, authorized, starting, recording, finishing }
  private(set) var state = State.idle
  var prepared: AttachmentFile?
  var issue: String?
  private var recorder: AVAudioRecorder?
  private var source: VoiceCaptureFile?
  private var work: Task<Void, Never>?
  private var ticket: UUID?
  var elapsed: TimeInterval { recorder?.currentTime ?? 0 }

  func start(for request: Hub.UploadRequest, in hub: Hub) {
    guard state == .idle, request.fromChat else { return }
    let id = UUID()
    ticket = id
    state = .requesting
    issue = nil
    work = Task { [weak self] in
      guard let self, canRecord(id, request, hub) else { return }
      let granted = await AVAudioApplication.requestRecordPermission()
      guard ticket == id else { return }
      guard granted else { return cancel("Microphone unavailable. Check access and try again.") }
      work = nil
      state = .authorized
    }
  }

  // The permission prompt can deactivate this window even while another
  // window is active. Only the original scene can continue with capture.
  func begin(for request: Hub.UploadRequest, in hub: Hub) {
    guard state == .authorized, let id = ticket, canRecord(id, request, hub) else { return }
    state = .starting
    work = Task { [weak self] in
      guard let self, canRecord(id, request, hub) else { return }
      do {
        try await SpokenAudioSession.shared.activate(id, recording: true)
        guard canRecord(id, request, hub) else {
          await SpokenAudioSession.shared.release(id)
          return
        }
        let source = try VoiceCaptureFile()
        let recorder = try AVAudioRecorder(
          url: source.url,
          settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
            AVEncoderBitRateKey: 64_000, AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
          ])
        self.source = source
        self.recorder = recorder
        recorder.delegate = self
        guard recorder.record(forDuration: VoiceCaptureFile.stopAfter) else {
          return cancel("Microphone unavailable. Check access and try again.")
        }
        state = .recording
        work = nil
      } catch {
        if ticket == id { cancel("Recording failed. Try again.") }
      }
    }
  }

  private func canRecord(_ id: UUID, _ request: Hub.UploadRequest, _ hub: Hub) -> Bool {
    guard ticket == id else { return false }
    guard hub.attachment?.id == request.id, hub.uploadTarget == request.target, !Task.isCancelled
    else {
      cancel()
      return false
    }
    guard hub.call == nil, hub.incoming == nil else {
      cancel("Finish the call before recording.")
      return false
    }
    return true
  }

  func stop() {
    guard state == .recording, let source, let id = ticket else { return }
    recorder?.delegate = nil
    recorder?.stop()
    recorder = nil
    self.source = nil
    state = .finishing
    work = Task { [weak self] in
      await SpokenAudioSession.shared.release(id)
      do {
        let result = try await source.checked()
        guard let self, ticket == id, !Task.isCancelled else { return }
        prepared = result
        state = .idle
        ticket = nil
        work = nil
      } catch {
        guard let self, ticket == id else { return }
        cancel()
        issue = (error as? AppIssue)?.errorDescription ?? localCopy("Recording failed. Try again.")
      }
    }
  }

  func cancel(_ message: String? = nil) {
    work?.cancel()
    work = nil
    recorder?.delegate = nil
    recorder?.stop()
    recorder = nil
    source = nil
    prepared = nil
    if let id = ticket { Task { await SpokenAudioSession.shared.release(id) } }
    ticket = nil
    state = .idle
    issue = message.map { localCopy($0) }
  }

  nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
    Task { @MainActor [weak self] in
      guard let self, self.recorder === recorder else { return }
      if flag { stop() } else { cancel("Recording failed. Try again.") }
    }
  }

  nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
    Task { @MainActor [weak self] in
      guard let self, self.recorder === recorder else { return }
      cancel("Recording failed. Try again.")
    }
  }
}

struct AttachmentPanel: View {
  private struct Selection: Identifiable {
    enum Source {
      case photos(PhotosPickerItem)
      case document(URL)
      case camera
      case image(UIImage)
    }
    let id = UUID()
    let source: Source
  }

  @EnvironmentObject private var h: Hub
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @State private var item: PhotosPickerItem?
  @State private var files = false
  @State private var camera = false
  @State private var selection: Selection?
  @State private var file: AttachmentFile?
  @State private var issue: String?
  @State private var sending = false
  @State private var recording = false
  @State private var microphone = VoiceCapture()
  @State private var preview = RecordingPlayer()
  @State private var sourcesVisible = false
  @State private var sourceHeight: CGFloat = 216
  let request: Hub.UploadRequest

  private var hasCamera: Bool {
    #if targetEnvironment(macCatalyst)
      return false
    #else
      return h.call == nil && UIImagePickerController.isSourceTypeAvailable(.camera)
    #endif
  }
  private var detents: Set<PresentationDetent> {
    if type.isAccessibilitySize { return [.large] }
    if file != nil || recording || issue != nil || type > .xLarge { return [.medium, .large] }
    return [.height(sourceHeight), .large]
  }
  private var active: Bool { h.attachment?.id == request.id && h.uploadTarget == request.target }
  private var calling: Bool { h.call != nil || h.incoming != nil }
  private var canSend: Bool { active && !h.busy && (!recording || !calling) }
  private var problem: String? {
    if recording && calling { return localCopy("Finish the call before recording.") }
    return issue ?? microphone.issue
  }
  private var reveal: Animation? {
    reduced || phase != .active ? nil : .timingCurve(0.19, 0.85, 0.25, 1, duration: 0.238)
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: CoronaStyle.gap) {
          Text(request.destination).font(.headline).fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(.isHeader)
          ZStack(alignment: .topLeading) {
            if let file {
              if UTType(filenameExtension: file.url.pathExtension)?.conforms(to: .audio) == true
                || ["m4a", "aac", "ogg", "oga", "opus", "weba", "flac"].contains(file.url.pathExtension.lowercased())
              {
                VStack(spacing: CoronaStyle.gap) {
                  AudioAttachment(file: file, sending: sending, audio: preview)
                  if file.voice && !sending {
                    Button(localCopy("Record again"), systemImage: "arrow.counterclockwise") { reset(toRecorder: true) }
                      .disabled(calling || !active).accessibilityIdentifier("voice.again")
                    discardRecording
                  }
                }.transition(AttachmentEntry(distance: 18))
              } else {
                AttachmentPreview(file: file, sending: sending).transition(AttachmentEntry(distance: 18))
              }
            } else if recording {
              recorder.transition(AttachmentEntry(distance: 9))
            } else if selection != nil {
              ProgressView(localCopy("Loading…")).frame(maxWidth: .infinity, minHeight: 94)
            } else {
              sources.transition(AttachmentEntry(distance: 9))
            }
          }
          .animation(reveal, value: file?.url)
          if let issue = problem {
            Text(issue).font(.subheadline).foregroundStyle(Color.bloom).fixedSize(horizontal: false, vertical: true)
          }
        }
        .frame(maxWidth: 560, alignment: .leading).padding(.horizontal, CoronaStyle.inset)
        .padding(.vertical, CoronaStyle.gap).frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) {
          $0.size.height.rounded(.up)
        } action: { height in
          if file == nil && !recording && selection == nil && issue == nil {
            sourceHeight = min(340, max(210, height + 58))
          }
        }
      }
      .background(Color.coal)
      .navigationTitle(localCopy(request.fromChat ? "Attach file" : "Upload")).navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if (file != nil || recording) && !sending {
          ToolbarItem(placement: .topBarLeading) {
            Button(localCopy("Back"), systemImage: "chevron.left") {
              reset()
            }
            .accessibilityIdentifier("attachment.back")
          }
        }
        ToolbarItem(placement: .topBarTrailing) {
          Button(localCopy("Cancel")) {
            reset()
            if h.attachment?.id == request.id { h.attachment = nil }
          }.keyboardShortcut(.cancelAction)
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if file != nil {
          Group {
            if sending {
              ProgressView().accessibilityLabel(localCopy("Loading…"))
                .frame(maxWidth: .infinity, minHeight: 52)
            } else {
              Primary(localCopy(request.fromChat ? "Send" : "Upload"), system: "arrow.up") {
                guard canSend, !sending else { return }
                preview.stop()
                issue = nil
                sending = true
              }
              .disabled(!canSend)
              .accessibilityIdentifier("confirmAttachment")
            }
          }
          .frame(maxWidth: 560).padding(.horizontal, CoronaStyle.inset)
          .padding(.vertical, CoronaStyle.compact).frame(maxWidth: .infinity).background(Color.coal)
        }
      }
    }
    .presentationDetents(detents).presentationDragIndicator(.visible)
    .onChange(of: item) { _, value in
      if let value {
        item = nil
        choose(.photos(value))
      }
    }
    .fileImporter(isPresented: $files, allowedContentTypes: [.item]) { result in
      switch result {
      case .success(let url): choose(.document(url))
      case .failure(let error):
        if (error as? CocoaError)?.code != .userCancelled { show(error) }
      }
    }
    #if !targetEnvironment(macCatalyst)
      .fullScreenCover(isPresented: $camera) {
        AttachmentCamera { image in
          camera = false
          if let image { choose(.image(image)) }
        }.ignoresSafeArea()
      }
    #endif
    .task(id: selection?.id) {
      if let selection { await prepare(selection) }
    }
    .task(id: sending) {
      guard sending, let file, active else { return }
      defer { sending = false }
      do {
        try await h.upload(file, for: request)
      } catch {
        guard active, !Task.isCancelled else { return }
        if (error as? URLError)?.code == .userAuthenticationRequired {
          h.report(error)
        } else {
          issue = error.localizedDescription
        }
      }
    }
    .onChange(of: h.uploadTarget) { _, target in
      if h.attachment?.id == request.id && target != request.target {
        h.attachment = nil
        if h.session?.token == request.target.token && !sending {
          h.error = localCopy("The destination changed. Choose the file again.")
        }
      }
    }
    .onChange(of: problem) {
      if let problem { AccessibilityNotification.Announcement(problem).post() }
    }
    .onChange(of: microphone.prepared?.url) {
      guard let result = microphone.prepared else { return }
      microphone.prepared = nil
      if active && recording && !calling && phase == .active { file = result }
    }
    .onChange(of: !active || calling) { _, stop in
      if stop { microphone.cancel() }
      if !active { file = nil }
    }
    .onChange(of: phase == .active && microphone.state == .authorized) { _, ready in
      if ready { microphone.begin(for: request, in: h) }
    }
    .onChange(of: phase) { _, phase in
      if phase == .background || (phase != .active && [.starting, .recording].contains(microphone.state)) {
        microphone.cancel()
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { event in
      if microphone.state != .idle && microphone.state != .finishing,
        event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
      {
        microphone.cancel("Recording failed. Try again.")
      }
    }
    .onDisappear {
      microphone.cancel()
      preview.stop()
    }
  }

  private func reset(toRecorder: Bool = false) {
    preview.stop()
    microphone.cancel()
    recording = toRecorder
    issue = nil
    file = nil
  }

  private func startRecording() {
    guard recording, request.fromChat, active, !sending, !calling, phase == .active else { return }
    preview.stop()
    file = nil
    issue = nil
    microphone.start(for: request, in: h)
  }

  private var discardRecording: some View {
    Button(localCopy("Discard recording"), systemImage: "trash", role: .destructive) { reset() }
      .buttonStyle(TouchFeedback(rays: false)).foregroundStyle(Color.bloom)
      .accessibilityIdentifier("voice.discard")
  }

  private var recorder: some View {
    VStack(spacing: CoronaStyle.gap) {
      switch microphone.state {
      case .idle:
        Text(localCopy("Record voice message")).font(.headline)
        Primary(localCopy("Start recording"), system: "mic.fill") { startRecording() }
          .disabled(calling || !active).accessibilityIdentifier("voice.start")
      case .requesting, .authorized, .starting, .finishing:
        ProgressView(localCopy("Loading…")).frame(minHeight: 52)
      case .recording:
        TimelineView(.periodic(from: .now, by: 1)) { _ in
          Label(localCopy("Recording…") + " " + recordingTime(microphone.elapsed), systemImage: "record.circle")
            .font(.headline.monospacedDigit()).foregroundStyle(Color.bloom)
        }
        Primary(localCopy("Stop recording"), system: "stop.fill") { microphone.stop() }
          .accessibilityIdentifier("voice.stop")
        discardRecording
      }
    }
    .frame(maxWidth: .infinity)
  }

  private var sources: some View {
    Group {
      if type.isAccessibilitySize {
        VStack(spacing: 4) { choices(tiled: false) }
      } else {
        AttachmentTiles { choices(tiled: true) }
      }
    }
    .padding(6)
    .background(Color(red: 26 / 255, green: 30 / 255, blue: 39 / 255), in: RoundedRectangle(cornerRadius: 18))
    .buttonStyle(TouchFeedback()).disabled(!active)
    .scaleEffect(sourcesVisible || reduced ? 1 : 0.93)
    .offset(y: sourcesVisible || reduced ? 0 : 9)
    .opacity(sourcesVisible || reduced ? 1 : 0.28)
    .animation(reveal, value: sourcesVisible)
    .onAppear { sourcesVisible = true }
  }

  @ViewBuilder private func choices(tiled: Bool) -> some View {
    PhotosPicker(selection: $item, matching: .any(of: [.images, .videos]), preferredItemEncoding: .compatible) {
      source("Photos and videos", icon: "photo.on.rectangle", color: .lagoon, tiled: tiled)
    }
    Button {
      files = true
    } label: {
      source("Files", icon: "folder", color: .fern, tiled: tiled)
    }
    if request.fromChat {
      Button {
        guard active && selection == nil && file == nil else { return }
        issue = nil
        recording = true
      } label: {
        source("Voice message", icon: "mic", color: .bloom, tiled: tiled)
      }
      .accessibilityIdentifier("attachment.voice")
    }
    if hasCamera {
      Button {
        choose(.camera)
      } label: {
        source("Camera", icon: "camera", color: .iris, tiled: tiled)
      }
    }
  }

  private func source(_ title: String, icon: String, color: Color, tiled: Bool) -> some View {
    HStack(spacing: tiled ? 5 : 12) {
      Image(systemName: icon).font(.body).foregroundStyle(color).accessibilityHidden(true)
      Text(localCopy(title)).font(.subheadline.weight(.semibold))
        .foregroundStyle(Color.coronaPearl).minimumScaleFactor(tiled ? 0.82 : 1)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, tiled ? 0 : 10)
    .frame(maxWidth: .infinity, minHeight: 46, alignment: tiled ? .center : .leading)
    .contentShape(Rectangle())
  }

  private func choose(_ source: Selection.Source) {
    guard active, selection == nil, file == nil else { return }
    issue = nil
    selection = Selection(source: source)
  }

  private func prepare(_ choice: Selection) async {
    defer { if selection?.id == choice.id { selection = nil } }
    guard active, !Task.isCancelled else { return }
    do {
      let prepared: AttachmentFile
      switch choice.source {
      case .photos(let value):
        guard let transfer = try await value.loadTransferable(type: AttachmentFile.self) else {
          throw AppIssue("Couldn’t open this file. Choose another.")
        }
        prepared = transfer
      case .document(let url): prepared = try await AttachmentFile.document(url)
      case .image(let image): prepared = try await AttachmentFile.capture(image)
      case .camera:
        guard hasCamera, await AVCaptureDevice.requestAccess(for: .video) else {
          throw AppIssue("Allow camera access in Settings or choose a photo.")
        }
        if !Task.isCancelled && active && hasCamera { camera = true }
        return
      }
      guard active, selection?.id == choice.id, !Task.isCancelled else { return }
      file = prepared
    } catch {
      if active && !Task.isCancelled { show(error) }
    }
  }

  private func show(_ error: Error) {
    issue = (error as? AppIssue)?.errorDescription ?? localCopy("Couldn’t open this file. Choose another.")
  }
}

private struct AttachmentEntry: Transition {
  let distance: CGFloat
  func body(content: Content, phase: TransitionPhase) -> some View {
    content
      .opacity(phase.isIdentity ? 1 : 0.28)
      .scaleEffect(phase.isIdentity ? 1 : 0.93)
      .offset(y: phase.isIdentity ? 0 : distance)
  }
}

// Keep the sources side by side and let localized labels wrap independently.
struct AttachmentTiles: Layout {
  static func minimumWidth(count: Int, label: CGFloat, gap: CGFloat) -> CGFloat {
    CGFloat(count) * max(96, label) + CGFloat(max(0, count - 1)) * gap
  }

  private func columns(for count: Int, width: CGFloat) -> Int {
    // A phone with a camera offers four actions in chat. Keep them in
    // adjacent pairs when a single row would cut through the labels.
    count == 4 && width < Self.minimumWidth(count: count, label: 96, gap: 4) ? 2 : count
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard !subviews.isEmpty else { return .zero }
    let ideal = Self.minimumWidth(count: subviews.count, label: 96, gap: 4)
    let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? ideal
    let columns = columns(for: subviews.count, width: width)
    let rows = CGFloat(subviews.count / columns)
    let slot = (width + 4) / CGFloat(columns) - 4
    let target = ProposedViewSize(width: max(CoronaStyle.minimumTarget, slot), height: nil)
    let height = subviews.map { $0.sizeThatFits(target).height }.max() ?? 0
    return CGSize(width: width, height: (height + 4) * rows - 4)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard !subviews.isEmpty else { return }
    let gap: CGFloat = 4
    let columns = columns(for: subviews.count, width: bounds.width)
    let width = (bounds.width + gap) / CGFloat(columns) - gap
    let height = (bounds.height + gap) / CGFloat(subviews.count / columns) - gap
    for (index, view) in subviews.enumerated() {
      let x = bounds.minX + CGFloat(index % columns) * (width + gap)
      let y = bounds.minY + CGFloat(index / columns) * (height + gap)
      view.place(
        at: CGPoint(x: x, y: y + height / 2), anchor: .leading,
        proposal: ProposedViewSize(width: width, height: height))
    }
  }
}

private struct AttachmentPreview: View {
  let file: AttachmentFile
  let sending: Bool
  @EnvironmentObject private var hub: Hub
  @Environment(\.displayScale) private var scale
  @State private var thumbnail: UIImage?
  @State private var media = RecordingPlayer()
  private var video: Bool {
    UTType(filenameExtension: file.url.pathExtension)?.conforms(to: .movie) == true
      || ["webm", "mov", "mp4", "m4v"].contains(file.url.pathExtension.lowercased())
  }

  var body: some View {
    VStack(spacing: CoronaStyle.gap) {
      if video {
        FilmAttachment(source: .selection(file), audio: media)
          .id(file.url).disabled(sending).recordingSession(media)
      } else {
        Group {
          if let thumbnail {
            Image(uiImage: thumbnail).resizable().scaledToFit().accessibilityHidden(true)
          } else {
            Image(systemName: "doc.fill").font(.largeTitle).foregroundStyle(Color.quiet)
              .accessibilityHidden(true)
          }
        }
        .containerRelativeFrame(.vertical) { height, _ in max(72, min(240, height * 0.50)) }
        .clipShape(RoundedRectangle(cornerRadius: CoronaStyle.radius))
      }
      VStack(spacing: 4) {
        Text(file.name).font(.headline).fixedSize(horizontal: false, vertical: true)
        Text(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))
          .font(.subheadline).foregroundStyle(Color.quiet)
      }
      .multilineTextAlignment(.center).accessibilityElement(children: .combine)
    }
    .frame(maxWidth: .infinity)
    .task(id: file.url) {
      let url = file.url
      if video {
        if media.film.source == nil && !sending { media.openVideo(.selection(file), in: hub) }
      } else {
        let request = QLThumbnailGenerator.Request(
          fileAt: url, size: CGSize(width: 520, height: 360), scale: scale, representationTypes: .thumbnail)
        let result = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request)
        if !Task.isCancelled { thumbnail = result?.uiImage }
      }
    }
    .onChange(of: sending) { _, value in if value { media.stop() } }
  }
}

#if !targetEnvironment(macCatalyst)
  private struct AttachmentCamera: UIViewControllerRepresentable {
    let finish: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish: finish) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
      let camera = UIImagePickerController()
      camera.sourceType = .camera
      camera.mediaTypes = [UTType.image.identifier]
      camera.cameraCaptureMode = .photo
      camera.delegate = context.coordinator
      return camera
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    @MainActor final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
      private let finish: (UIImage?) -> Void
      init(finish: @escaping (UIImage?) -> Void) { self.finish = finish }
      func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { finish(nil) }
      func imagePickerController(
        _ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
      ) {
        finish(info[.originalImage] as? UIImage)
      }
    }
  }
#endif

// MARK: - Message drafts

// Keep drafts in this session only. A late response can update its own draft
// even if the user has switched rooms or started writing another message.
@MainActor @Observable final class MessageDraft {
  struct Delivery: Identifiable {
    let id: String
    let original: String
    let quote: Post?
    var version: Int
    var failure: String?
    var missingQuote = false
    var body: String { original.trimmingCharacters(in: .whitespacesAndNewlines) }
    var target: Int { quote?.id ?? 0 }
  }

  struct Edit: Identifiable {
    let id = UUID()
    let post: Post
    var text: String
    var saving = false
    var blocked = false
    var issue: String?
  }

  private struct SavedEdit: Decodable {
    let ok: Bool
    let edited: Double?
  }

  @ObservationIgnored private var edits = 0
  @ObservationIgnored private var departures: [String: Date] = [:]
  static let flightDuration: TimeInterval = 0.232

  // The pending row and its confirmed replacement share a single flight.
  func departure(for client: String?) -> Date? {
    guard let client, let start = departures[client], Date.now.timeIntervalSince(start) < Self.flightDuration
    else { return nil }
    return start
  }
  var text = "" {
    didSet { if text != oldValue { changed() } }
  }
  var reply: Post? {
    didSet {
      if reply?.id != oldValue?.id {
        changed()
        replyUnavailable = false
      }
    }
  }
  private(set) var replyUnavailable = false
  private(set) var editing: Edit?
  private(set) var outbox: [Delivery] = []
  private(set) var submissions = 0
  private(set) var restored: Delivery?
  private var validation: UUID?
  var checking: Bool { validation != nil }
  var sending: Bool { checking || outbox.contains { $0.failure == nil } }
  var hasContent: Bool { !text.isEmpty || reply != nil || editing != nil || !outbox.isEmpty || checking }

  // The text field stays mounted. An edit uses its own buffer, so cancelling
  // or saving cannot overwrite an unsent message or detach its quote.
  var input: String {
    get { editing?.text ?? text }
    set {
      if editing != nil {
        guard editing?.saving != true else { return }
        editing?.text = newValue
        if editing?.blocked == false { editing?.issue = nil }
      } else {
        text = newValue
      }
    }
  }

  private func changed() {
    edits += 1
    validation = nil
    restored = nil
  }

  func beginEdit(_ post: Post, in hub: Hub) {
    guard hub.draft === self, hub.chatVisible, hub.canSend, editing == nil, !checking,
      let current = hub.messages.first(where: { $0.id == post.id }), current.editable(by: hub.me, paused: hub.paused)
    else { return }
    editing = Edit(post: current, text: current.text)
  }

  func cancelEdit() {
    guard editing?.saving != true else { return }
    editing = nil
  }

  func observeEdit(_ post: Post) {
    guard let edit = editing, !edit.saving, post.id == edit.post.id,
      post.edited != edit.post.edited || post.text != edit.post.text
    else { return }
    editing?.issue = localCopy("Message changed. Reopen it to edit.")
    editing?.blocked = true
  }

  func saveEdit(in hub: Hub) {
    guard let edit = editing, !edit.saving, !edit.blocked, hub.chatVisible, hub.canSend,
      hub.draft === self, edit.post.editable(by: hub.me, paused: hub.paused)
    else { return }
    let body = edit.text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !body.isEmpty, body.unicodeScalars.count <= 8000, body != edit.post.text,
      let previous = Int64(exactly: edit.post.edited ?? 0)
    else { return }
    let path = hub.base + "/messages/\(edit.post.id)"
    let screen = hub.screenRevision
    let client = hub.api
    editing?.saving = true
    editing?.issue = nil
    hub.run { [self] in
      defer { if editing?.id == edit.id { editing?.saving = false } }
      guard hub.screenRevision == screen, hub.chatVisible, hub.canSend, hub.draft === self, editing?.id == edit.id
      else { return }
      let saved: SavedEdit
      do {
        saved = try await client.fetch(path, "PATCH", ["text": body, "previousEdit": previous])
        guard saved.ok else { throw URLError(.badServerResponse) }
      } catch {
        guard editing?.id == edit.id else { return }
        if (error as? URLError)?.code == .userAuthenticationRequired { throw error }
        let status = (error as? AppIssue)?.status
        if status == 404 {
          markRemoved(edit.post.id)
        } else if status == 409 {
          editing?.issue = localCopy("Message changed. Reopen it to edit.")
          editing?.blocked = true
          if hub.draft === self { try? await hub.refreshPost(edit.post.id) }
        } else {
          editing?.issue = localCopy("Couldn’t save changes.")
        }
        return
      }
      if editing?.id == edit.id { editing = nil }
      guard hub.draft === self else { return }
      if let version = saved.edited {
        hub.acceptEdit(edit.post.id, text: body, edited: version)
      } else {
        try await hub.refreshPost(edit.post.id)
      }
    }
  }

  func markRemoved(_ id: Int) {
    if reply?.id == id { replyUnavailable = true }
    if editing?.post.id == id {
      editing?.issue = localCopy("Message was removed.")
      editing?.blocked = true
    }
  }

  // Absence only proves deletion within the range actually returned.
  func reconcile(_ page: Page, through end: Int? = nil) {
    for id in [reply?.id, editing?.post.id].compactMap({ $0 }) where id <= (end ?? Int.max) {
      if let current = page.messages.first(where: { $0.id == id }) {
        if reply?.id == id && !replyUnavailable { reply = current }
        observeEdit(current)
      } else if !page.more || id >= (page.messages.first?.id ?? Int.max) {
        markRemoved(id)
      }
    }
  }

  func matches(_ post: Post, member: Int) -> Bool {
    guard post.user == member, let client = post.client, !client.isEmpty else { return false }
    return restored?.id == client || outbox.contains { $0.id == client }
  }

  func receive(_ messages: [Post], member: Int) {
    guard !outbox.isEmpty || restored != nil else { return }
    for message in messages where matches(message, member: member) {
      if let key = message.client { confirm(key) }
    }
  }

  private func confirm(_ key: String) {
    if let item = restored, item.id == key {
      restored = nil
      if edits == item.version {
        text = ""
        reply = nil
      }
    }
    guard let index = outbox.firstIndex(where: { $0.id == key }) else { return }
    let item = outbox.remove(at: index)
    if edits == item.version { reply = nil }
  }

  func send(in hub: Hub, didSend: @escaping () -> Void = {}) {
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !checking, editing == nil, !replyUnavailable, !body.isEmpty, body.unicodeScalars.count <= 8000,
      hub.chatVisible, hub.canSend, hub.draft === self
    else { return }
    let item = Delivery(id: restored?.id ?? UUID().uuidString, original: text, quote: reply, version: edits)
    guard item.target > 0 else {
      enqueue(item, in: hub, didSend: didSend)
      return
    }
    guard item.target < Int.max else { return markRemoved(item.target) }
    let ticket = UUID()
    validation = ticket
    let screen = hub.screenRevision
    let channel = hub.channel
    let client = hub.api
    hub.run { [self] in
      defer { if validation == ticket { validation = nil } }
      let page: Page
      do {
        page = try await client.fetch(channel + "/messages?after=\(item.target - 1)&before=\(item.target + 1)")
      } catch {
        guard validation == ticket else { return }
        if (error as? URLError)?.code == .userAuthenticationRequired { throw error }
        restored = item
        return
      }
      guard validation == ticket, hub.screenRevision == screen, hub.chatVisible, hub.canSend,
        hub.channel == channel, hub.draft === self, hub.session?.token == client.token, edits == item.version
      else { return }
      guard !replyUnavailable, page.messages.first?.id == item.target else { return markRemoved(item.target) }
      enqueue(item, in: hub, didSend: didSend)
    }
  }

  private func enqueue(_ item: Delivery, in hub: Hub, didSend: @escaping () -> Void) {
    text = ""
    let start = Date.now
    departures = departures.filter { start.timeIntervalSince($0.value) < Self.flightDuration }
    departures[item.id] = start
    var queued = item
    queued.version = edits
    outbox.append(queued)
    submissions += 1
    transmit(queued, in: hub, didSend: didSend)
  }

  func retry(_ item: Delivery, in hub: Hub, didSend: @escaping () -> Void = {}) {
    guard hub.chatVisible, hub.canSend, hub.draft === self,
      let index = outbox.firstIndex(where: { $0.id == item.id && $0.failure != nil && !$0.missingQuote })
    else { return }
    outbox[index].failure = nil
    transmit(outbox[index], in: hub, didSend: didSend)
  }

  func dismissFailure(_ item: Delivery) {
    outbox.removeAll { $0.id == item.id && $0.failure != nil }
  }

  private func failed(_ item: Delivery, missingQuote: Bool = false) {
    guard let index = outbox.firstIndex(where: { $0.id == item.id }) else { return }
    if edits == item.version && text.isEmpty {
      var original = outbox.remove(at: index)
      text = item.original
      original.version = edits
      if missingQuote { markRemoved(item.target) } else { restored = original }
    } else {
      outbox[index].missingQuote = missingQuote
      outbox[index].failure = localCopy(missingQuote ? "Original message deleted" : "Delivery not confirmed")
    }
  }

  private func transmit(_ item: Delivery, in hub: Hub, didSend: @escaping () -> Void) {
    let screen = hub.screenRevision
    let channel = hub.channel
    let client = hub.api
    let member = hub.me
    hub.run { [self] in
      guard hub.screenRevision == screen, hub.chatVisible, hub.canSend, hub.channel == channel, hub.draft === self,
        hub.session?.token == client.token
      else { return failed(item) }
      guard outbox.contains(where: { $0.id == item.id }) else { return }
      let post: Post
      do {
        post = try await client.fetch(
          channel + "/messages", "POST", ["text": item.body, "reply": item.target, "client": item.id])
        guard post.id > 0, post.user == member, post.client == nil || post.client == item.id else {
          throw URLError(.badServerResponse)
        }
      } catch {
        if (error as? URLError)?.code == .userAuthenticationRequired { throw error }
        let removed =
          item.target > 0 && (error as? AppIssue)?.errorDescription == localCopy("That reply is no longer available.")
        failed(item, missingQuote: removed)
        return
      }
      // A watch event may have settled this request before the HTTP reply.
      let waiting = outbox.contains { $0.id == item.id }
      confirm(item.id)
      guard hub.draft === self, hub.channel == channel, hub.session?.token == client.token else { return }
      if waiting { hub.acceptSent(post) }
      if hub.chatVisible && hub.screenRevision == screen {
        didSend()
        if waiting && hub.historyEnd == nil { try await hub.refreshChat(.newer) }
      }
    }
  }
}

struct EditBounce<Trigger: Equatable>: ViewModifier {
  let trigger: Trigger
  let enabled: Bool

  func body(content: Content) -> some View {
    content.keyframeAnimator(initialValue: CGFloat(1), trigger: trigger) { view, progress in
      let rise = min(1, progress / 0.64)
      let settle = max(0, (progress - 0.64) / 0.36)
      view
        .scaleEffect(enabled ? 0.9 + 0.125 * rise - 0.025 * settle : 1, anchor: UnitPoint(x: 0.9, y: 0.8))
        .opacity(enabled ? 0.4 + 0.6 * rise : 1)
    } keyframes: { _ in
      KeyframeTrack(\.self) {
        if enabled {
          MoveKeyframe(0)
          LinearKeyframe(1, duration: 0.303, timingCurve: .easeOut)
        } else {
          MoveKeyframe(1)
        }
      }
    }
  }
}

private struct ReplyReveal: Transition {
  let compact: Bool

  func body(content: Content, phase: TransitionPhase) -> some View {
    let extent: CGFloat = phase.isIdentity ? 1 : 0.08
    content
      .opacity(phase.isIdentity ? 1 : 0)
      .offset(y: phase.isIdentity || compact ? 0 : 5)
      .mask {
        Rectangle().scaleEffect(x: compact ? extent : 1, y: compact ? 1 : extent, anchor: .bottomLeading)
      }
  }
}

private struct ArrowReveal: Transition {
  func body(content: Content, phase: TransitionPhase) -> some View {
    content
      .opacity(phase.isIdentity ? 1 : 0)
      .rotationEffect(.degrees(phase == .willAppear ? -27 : 0))
      .scaleEffect(phase.isIdentity ? 1 : phase == .willAppear ? 0.64 : 0.9)
      .offset(y: phase == .didDisappear ? -5 : 0)
  }
}

struct MessageComposer: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var phase
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type
  @Bindable var draft: MessageDraft
  var focus: FocusState<Bool>.Binding

  private var compact: Bool { height == .compact && focus.wrappedValue }
  private var motion: Bool { !reduceMotion && phase == .active && h.chatVisible }
  private var editing: Bool { draft.editing != nil }
  private var busy: Bool { draft.checking || draft.editing?.saving == true }
  private var retrying: Bool { !editing && draft.restored != nil && !draft.replyUnavailable }
  private var lines: Int {
    if compact { return 1 }
    let plain = draft.reply == nil && !editing
    if type.isAccessibilitySize { return plain ? 2 : 1 }
    return plain ? 5 : 3
  }
  private var warning: String? {
    if draft.input.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars.count > 8000 {
      return localCopy("Write a message up to 8,000 characters.")
    }
    if let edit = draft.editing { return edit.issue }
    return retrying ? localCopy("Delivery not confirmed") : nil
  }

  var body: some View {
    VStack(spacing: 4) {
      if h.paused {
        Button {
          h.sheet = .members
        } label: {
          Label(localCopy("Conversation paused"), systemImage: "pause.circle")
            .font(.subheadline).foregroundStyle(Color.quiet)
            .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
        }
        .accessibilityHint(localCopy("Members and settings"))
      } else {
        if let warning {
          Text(warning).font(.footnote.weight(.medium)).foregroundStyle(Color.bloom)
            .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, CoronaStyle.gap)
        }
        entry.disabled(h.current == nil)
      }
    }
    .frame(maxWidth: 720).padding(.horizontal, 16).padding(.vertical, compact ? 4 : CoronaStyle.compact)
    .frame(maxWidth: .infinity).background(Color.coal)
    .onChange(of: warning) {
      if let warning, h.chatVisible { AccessibilityNotification.Announcement(warning).post() }
    }
    .onChange(of: draft.editing?.saving) { previous, current in
      if previous == true && current != true && h.chatVisible && phase == .active { focus.wrappedValue = true }
    }
    .onChange(of: draft.replyUnavailable) { _, unavailable in
      if unavailable && !editing {
        AccessibilityNotification.Announcement(localCopy("Cancel the reply to send your text.")).post()
      }
    }
  }

  private var entry: some View {
    let value = draft.input.trimmingCharacters(in: .whitespacesAndNewlines)
    let showAction = editing || !value.isEmpty || busy
    let blocked =
      busy || value.isEmpty || value.unicodeScalars.count > 8000 || !h.canSend
      || (editing ? draft.editing?.blocked == true || value == draft.editing?.post.text : draft.replyUnavailable)
    let layout = compact ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
    return layout {
      if let edit = draft.editing {
        editPreview(edit)
          .frame(maxWidth: compact ? 184 : .infinity)
          .transition(.identity)
      } else if let reply = draft.reply {
        replyPreview(reply)
          .frame(maxWidth: compact ? (type.isAccessibilitySize ? 220 : 184) : .infinity)
          .id(reply.id)
          .transition(ReplyReveal(compact: compact))
      }
      HStack(alignment: .bottom, spacing: 4) {
        if compact { hideKeyboard }
        if !editing {
          Button(action: h.chooseAttachment) {
            Image(systemName: "plus").font(.title3.weight(.medium))
              .rotationEffect(.degrees(!reduceMotion && h.attachment?.fromChat == true ? 45 : 0))
              .animation(reduceMotion ? nil : .easeOut(duration: CoronaStyle.response), value: h.attachment?.id)
              .frame(width: CoronaStyle.minimumTarget, height: CoronaStyle.minimumTarget)
          }
          .buttonStyle(TouchFeedback()).foregroundStyle(Color.lagoon)
          .disabled(h.busy || !h.canSend).accessibilityLabel(localCopy("Attach file"))
        }
        TextField(
          localCopy("Message"), text: $draft.input,
          prompt: Text(localCopy("Message")).foregroundStyle(Color.quiet), axis: .vertical
        )
        .accessibilityLabel(localCopy(editing ? "Edit message" : "Message"))
        .textFieldStyle(.plain).tint(Color.lagoon).font(.body).foregroundStyle(Color.coronaPearl)
        .lineLimit(1...lines).focused(focus)
        .padding(.leading, editing && !compact ? CoronaStyle.gap : 0)
        .padding(.vertical, CoronaStyle.compact).frame(minHeight: CoronaStyle.minimumTarget)
        .disabled(draft.editing?.saving == true)
        if showAction && focus.wrappedValue && !compact {
          hideKeyboard
        }
        if showAction || (focus.wrappedValue && !compact) {
          trailingAction(submit: showAction, blocked: blocked)
        }
      }
      .padding(.horizontal, 4)
      .padding(.trailing, focus.wrappedValue || showAction ? 0 : CoronaStyle.gap)
    }
    .padding(.vertical, compact ? 0 : 5)
    .background(ChatPalette.input, in: RoundedRectangle(cornerRadius: compact ? 22 : 27, style: .continuous))
    .modifier(EditBounce(trigger: draft.editing?.id, enabled: motion && editing))
    .animation(motion ? glide : nil, value: draft.reply?.id)
  }

  private func editPreview(_ edit: MessageDraft.Edit) -> some View {
    HStack(spacing: CoronaStyle.compact) {
      Label(localCopy("Edit message"), systemImage: "pencil")
        .font(.subheadline.weight(.semibold)).foregroundStyle(Color.lagoon)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button {
        draft.cancelEdit()
        focus.wrappedValue = true
      } label: {
        Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Color.quiet)
          .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
          .contentShape(Rectangle())
      }
      .keyboardShortcut(.cancelAction).accessibilityLabel(localCopy("Cancel edit"))
      .disabled(edit.saving)
    }
    .padding(.leading, CoronaStyle.gap)
  }

  private func trailingAction(submit: Bool, blocked: Bool) -> some View {
    let label = !submit ? "Hide keyboard" : editing ? "Save" : retrying ? "Retry" : "Send message"
    return Button {
      if !submit {
        focus.wrappedValue = false
      } else if editing {
        draft.saveEdit(in: h)
      } else {
        draft.send(in: h)
      }
    } label: {
      ZStack {
        if submit {
          Group {
            if busy && phase == .active {
              ProgressView().tint(ChatPalette.ink)
            } else if retrying {
              Text(localCopy("Retry")).font(.subheadline.weight(.semibold)).padding(.horizontal, CoronaStyle.gap)
            } else {
              Image(systemName: editing ? "checkmark" : "arrow.up").font(.body.bold())
            }
          }
          .frame(minWidth: 38, minHeight: 38)
          .foregroundStyle(ChatPalette.ink)
          .background(blocked ? Color.quiet : ChatPalette.sent, in: Capsule())
          .transition(ArrowReveal())
        } else {
          Image(systemName: "keyboard.chevron.compact.down").foregroundStyle(Color.quiet).transition(.opacity)
        }
      }
      .animation(motion ? glide : nil, value: submit)
      .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
      .contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback(rays: submit))
    .accessibilityLabel(localCopy(label))
    .disabled(submit && blocked)
  }

  private var hideKeyboard: some View {
    Button {
      focus.wrappedValue = false
    } label: {
      Image(systemName: "keyboard.chevron.compact.down").foregroundStyle(Color.quiet)
        .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
        .contentShape(Rectangle())
    }.accessibilityLabel(localCopy("Hide keyboard"))
  }

  private func replyPreview(_ reply: Post) -> some View {
    HStack(spacing: CoronaStyle.compact) {
      VStack(alignment: .leading, spacing: 2) {
        if draft.replyUnavailable {
          Text(compact || type.isAccessibilitySize ? localCopy("Deleted") : localCopy("Original message deleted"))
            .font(.subheadline.weight(.semibold))
            .lineLimit(2).minimumScaleFactor(0.75)
            .accessibilityLabel(localCopy("Original message deleted"))
            .foregroundStyle(Color.bloom)
          if !compact && !type.isAccessibilitySize {
            Text(localCopy("Cancel the reply to send your text.")).font(.footnote).foregroundStyle(Color.quiet)
          }
        } else {
          let preview = reply.text.isEmpty ? localCopy("Attachment") : reply.text
          Label(h.direct ? preview : reply.name, systemImage: "arrowshape.turn.up.left.fill")
            .accessibilityLabel(localCopy("Reply to") + " " + reply.name)
            .lineLimit(1).font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.lagoon)
          if !h.direct && !type.isAccessibilitySize && !compact {
            Text(preview)
              .font(.subheadline).lineLimit(1).foregroundStyle(Color.quiet)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      Button {
        draft.reply = nil
        focus.wrappedValue = true
      } label: {
        Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(Color.quiet)
          .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
          .contentShape(Rectangle())
      }
      .keyboardShortcut(.cancelAction)
      .accessibilityLabel(localCopy("Cancel reply"))
      .accessibilityHint(draft.replyUnavailable ? localCopy("Cancel the reply to send your text.") : "")
    }
    .padding(.leading, CoronaStyle.gap).padding(.top, compact ? 0 : 4)
  }
}
