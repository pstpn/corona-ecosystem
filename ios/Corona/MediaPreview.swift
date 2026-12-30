import AVFoundation
import ImageIO
import SwiftUI
import UIKit
import WebKit

private let downloadPrefix = "Corona-Preview-"

// Share and the viewer own their local copies only while their sheets are open.
func prepareDownload(_ source: URL, name: String) throws -> URL {
  let safe = URL(fileURLWithPath: name).lastPathComponent
  guard !["", ".", "..", "/"].contains(safe) else { throw AppIssue("Check the file name.") }
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent(
    downloadPrefix + UUID().uuidString, isDirectory: true)
  let target = folder.appendingPathComponent(safe)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
  do {
    try FileManager.default.moveItem(at: source, to: target)
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
    return target
  } catch {
    removeDownload(target)
    throw error
  }
}

func removeDownload(_ file: URL) {
  let folder = file.deletingLastPathComponent()
  guard file.isFileURL, folder.lastPathComponent.hasPrefix(downloadPrefix),
    UUID(uuidString: String(folder.lastPathComponent.dropFirst(downloadPrefix.count))) != nil,
    folder.deletingLastPathComponent().standardizedFileURL.path
      == FileManager.default.temporaryDirectory.standardizedFileURL.path
  else { return }
  try? FileManager.default.removeItem(at: folder)
}

// A chat and Drive often show the same photo. Share one request, downsample
// off the UI thread, and discard this space's cache when membership changes.
@MainActor final class PhotoThumbnails {
  private let images = NSCache<NSString, UIImage>()
  private var pending = [String: Task<UIImage?, Never>]()
  private var generation = 0

  init() { images.totalCostLimit = 24 * 1024 * 1024 }

  func clear() {
    generation += 1
    images.removeAllObjects()
    for task in pending.values { task.cancel() }
    pending.removeAll()
  }

  func cached(_ id: Int, in base: String) -> UIImage? {
    images.object(forKey: (base + "/files/\(id)?preview=1") as NSString)
  }

  func load(_ id: Int, in base: String, from service: Service) async -> UIImage? {
    let path = base + "/files/\(id)?preview=1"
    if let image = images.object(forKey: path as NSString) { return image }
    if let task = pending[path] { return await task.value }
    let epoch = generation
    let task = Task.detached(priority: .userInitiated) { () -> UIImage? in
      guard let data = try? await service.raw(path), !Task.isCancelled,
        let source = CGImageSourceCreateWithData(data as CFData, nil)
      else { return nil }
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1024,
        kCGImageSourceShouldCacheImmediately: true,
      ]
      guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
        !Task.isCancelled
      else { return nil }
      return UIImage(cgImage: thumbnail)
    }
    pending[path] = task
    let image = await task.value
    guard generation == epoch else { return nil }
    pending[path] = nil
    if let image, let cg = image.cgImage {
      images.setObject(image, forKey: path as NSString, cost: cg.bytesPerRow * cg.height)
    }
    return image
  }
}

struct OpenPhoto: Identifiable {
  let url: URL
  let origin: Namespace.ID?
  let thumbnail: UIImage?
  let sourceFrame: CGRect
  var id: URL { url }
}

// On iOS 17 the viewer needs a snapshot of the source rect at touch-up.
// Scrolling updates only the rect, never the state of the enclosing row.
final class PhotoSource {
  var frame = CGRect.zero
}

extension View {
  @ViewBuilder func photoSource(_ namespace: Namespace.ID, location: PhotoSource) -> some View {
    if #available(iOS 18, *) {
      matchedTransitionSource(id: "photo", in: namespace) {
        $0.clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
      }
    } else {
      onGeometryChange(for: CGRect.self) {
        $0.frame(in: .global)
      } action: {
        location.frame = $0
      }
    }
  }
}

struct PhotoPull: Equatable {
  var distance: CGFloat = 0
  var blocked = false

  mutating func track(_ travel: CGSize, zoomed: Bool) {
    if zoomed || (distance == 0 && travel.height <= abs(travel.width)) { blocked = true }
    distance = blocked ? 0 : max(travel.height, 0)
  }

  func dismisses(height: CGFloat, velocity: CGFloat) -> Bool {
    !blocked && distance > 16 && velocity > -180
      && (distance > min(170, height * 0.32) || velocity > 630)
  }
}

struct PhotoViewer: View {
  let photo: OpenPhoto
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduced
  @State private var image: UIImage?
  @State private var failed = false
  @State private var sharing = false
  @State private var zoomed = false
  @State private var zoomCommand = 0
  @State private var expanded = false
  @State private var releaseDistance: CGFloat = 0
  @GestureState private var pull = PhotoPull()
  private var travel: CGFloat { max(releaseDistance, pull.distance) }

  @ViewBuilder var body: some View {
    if #available(iOS 18, *), let origin = photo.origin, !reduced {
      // The system transition owns the interactive return to the tapped
      // thumbnail. Never run the fallback pan at the same time.
      viewer
        .navigationTransition(.zoom(sourceID: "photo", in: origin))
        .interactiveDismissDisabled(zoomed)
    } else {
      viewer
        .presentationBackground(.clear)
        .interactiveDismissDisabled(zoomed)
    }
  }

  private var systemTransition: Bool {
    if #available(iOS 18, *) { return photo.origin != nil && !reduced }
    return false
  }

  private var viewer: some View {
    VStack(spacing: 0) {
      HStack(spacing: CoronaStyle.compact) {
        Button {
          dismiss()
        } label: {
          Image(systemName: "xmark").frame(width: 48, height: 48).contentShape(Rectangle())
        }
        .keyboardShortcut(.cancelAction)
        .buttonStyle(TouchFeedback(rays: false))
        .accessibilityLabel(localCopy("Close")).accessibilityIdentifier("closePhoto")
        Text(photo.url.lastPathComponent).font(.headline).lineLimit(1).truncationMode(.middle)
          .frame(maxWidth: .infinity, alignment: .leading)
        Button {
          zoomCommand += 1
        } label: {
          Image(systemName: zoomed ? "minus.magnifyingglass" : "plus.magnifyingglass")
            .frame(width: 48, height: 48).contentShape(Rectangle())
        }
        .disabled(image == nil)
        .accessibilityLabel(zoomed ? localCopy("Zoom out") : localCopy("Zoom in"))
        .buttonStyle(TouchFeedback(rays: !zoomed))
        .accessibilityIdentifier("zoomPhoto")
        Button {
          sharing = true
        } label: {
          Image(systemName: "square.and.arrow.up").frame(width: 48, height: 48).contentShape(Rectangle())
        }
        .accessibilityLabel(localCopy("Share")).accessibilityIdentifier("sharePhoto")
      }.buttonStyle(TouchFeedback()).padding(.horizontal, CoronaStyle.compact)
      GeometryReader { area in
        let photo =
          picture
          .frame(width: area.size.width, height: area.size.height)
          .clipped()
        if systemTransition {
          photo
        } else {
          let target = area.frame(in: .global)
          let source = photoOrigin(in: target)
          photo
            .clipShape(RoundedRectangle(cornerRadius: expanded || reduced ? 0 : 18))
            .scaleEffect(x: source.width / max(1, target.width), y: source.height / max(1, target.height))
            .offset(x: source.midX - target.midX, y: source.midY - target.midY + travel)
            .animation(reduced ? nil : .timingCurve(CoronaStyle.recordingCurve, duration: 0.248), value: expanded)
            .onAppear { expanded = true }
            .simultaneousGesture(
              DragGesture(minimumDistance: 12, coordinateSpace: .global)
                .updating($pull) { value, state, transaction in
                  transaction.animation = nil
                  state.track(value.translation, zoomed: zoomed)
                }
                .onEnded { value in
                  var end = pull
                  end.track(value.translation, zoomed: zoomed)
                  if end.dismisses(height: area.size.height, velocity: value.velocity.height) {
                    // GestureState resets on release. Hold the last position
                    // until the cover takes over so the photo never jumps up.
                    releaseDistance = end.distance
                    dismiss()
                  }
                })
        }
      }
    }
    .foregroundStyle(.white)
    .background(Color.black.opacity(1 - min(0.65, travel / 380)).ignoresSafeArea())
    .animation(travel == 0 && !reduced ? .smooth(duration: CoronaStyle.transition) : nil, value: travel)
    .accessibilityAction(.escape) { dismiss() }
    .sheet(isPresented: $sharing) { Share(url: photo.url, cleanup: false) }
    .task(id: photo.id) {
      let url = photo.url
      let picture = await Task.detached(priority: .userInitiated) { () -> UIImage? in
        // Constrain the decoded image size even if the original has enormous dimensions.
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
          kCGImageSourceCreateThumbnailFromImageAlways: true,
          kCGImageSourceCreateThumbnailWithTransform: true,
          kCGImageSourceThumbnailMaxPixelSize: 4096,
          kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let bitmap = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: bitmap)
      }.value
      guard !Task.isCancelled else { return }
      failed = picture == nil
      withAnimation(reduced ? nil : .easeOut(duration: 0.13)) { image = picture }
    }
  }

  private func photoOrigin(in target: CGRect) -> CGRect {
    let frame = photo.sourceFrame
    guard !reduced, !expanded, !frame.isEmpty, frame.intersects(target), photo.thumbnail != nil else { return target }
    return frame
  }

  @ViewBuilder private var picture: some View {
    if let image {
      ZoomPhoto(image: image, name: photo.url.lastPathComponent, command: zoomCommand, zoomed: $zoomed)
        .transition(.opacity)
    } else if failed {
      ContentUnavailableView(localCopy("Could not display this photo."), systemImage: "photo")
    } else if let thumbnail = photo.thumbnail {
      Image(uiImage: thumbnail).resizable().scaledToFit().accessibilityHidden(true)
    } else {
      ProgressView().tint(.white)
    }
  }
}

private struct ZoomPhoto: UIViewRepresentable {
  let image: UIImage
  let name: String
  let command: Int
  @Binding var zoomed: Bool

  func makeUIView(context: Context) -> PhotoScroll {
    let scroll = PhotoScroll(frame: .zero)
    scroll.picture.image = image
    scroll.picture.isAccessibilityElement = true
    scroll.picture.accessibilityLabel = name
    scroll.picture.accessibilityIdentifier = "openedPhoto"
    scroll.picture.accessibilityTraits = .image
    scroll.command = command
    scroll.scaleChanged = { value in Task { @MainActor in zoomed = value } }
    return scroll
  }
  func updateUIView(_ scroll: PhotoScroll, context: Context) {
    if scroll.command != command {
      scroll.command = command
      scroll.toggleZoom(at: scroll.convert(CGPoint(x: scroll.bounds.midX, y: scroll.bounds.midY), to: scroll.picture))
    }
  }
}

// Store the point under the center as a fraction of the original picture,
// independent of the fit scale and the view's current safe area.
struct PhotoFraming {
  let fit: CGFloat
  let zoom: CGFloat
  let offset: CGPoint

  init(image: CGSize, area: CGSize, relativeZoom: CGFloat, focus: CGPoint) {
    fit = min(area.width / image.width, area.height / image.height)
    zoom = fit * min(max(relativeZoom, 1), 6)
    func shift(_ fraction: CGFloat, _ length: CGFloat, _ visible: CGFloat) -> CGFloat {
      if length <= visible { return (length - visible) / 2 }
      return min(max(0, fraction * length - visible / 2), length - visible)
    }
    offset = CGPoint(
      x: shift(focus.x, image.width * zoom, area.width),
      y: shift(focus.y, image.height * zoom, area.height))
  }
}

private final class PhotoScroll: UIScrollView, UIScrollViewDelegate {
  let picture = UIImageView()
  var scaleChanged: ((Bool) -> Void)?
  var command = 0
  private var previousSize = CGSize.zero
  private var focus = CGPoint(x: 0.5, y: 0.5)
  private var framing = false
  private var enlarged = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    showsVerticalScrollIndicator = false
    showsHorizontalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    addSubview(picture)
    let tap = UITapGestureRecognizer(target: self, action: #selector(doubleTap(_:)))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard !framing, bounds.size != previousSize, bounds.width > 0, bounds.height > 0,
      let size = picture.image?.size, size.width > 0, size.height > 0
    else { return }
    framing = true
    let frame = PhotoFraming(
      image: size, area: bounds.size, relativeZoom: zoomScale / minimumZoomScale, focus: focus)
    if previousSize == .zero {
      picture.frame = CGRect(origin: .zero, size: size)
      contentSize = size
    }
    previousSize = bounds.size
    minimumZoomScale = min(minimumZoomScale, frame.fit)
    maximumZoomScale = frame.fit * 6
    minimumZoomScale = frame.fit
    setZoomScale(frame.zoom, animated: false)
    centerPicture()
    contentOffset = frame.offset
    framing = false
    publishZoom(frame.zoom > frame.fit * 1.01)
  }

  private func centerPicture() {
    let horizontal = max(0, (bounds.width - contentSize.width) * 0.5)
    let vertical = max(0, (bounds.height - contentSize.height) * 0.5)
    contentInset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard !framing, previousSize == bounds.size, contentSize.width > 0, contentSize.height > 0 else { return }
    focus = CGPoint(x: bounds.midX / contentSize.width, y: bounds.midY / contentSize.height)
  }

  private func publishZoom(_ value: Bool) {
    guard enlarged != value else { return }
    enlarged = value
    scaleChanged?(value)
  }

  func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
    if !framing { publishZoom(true) }
  }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    guard !framing else { return }
    centerPicture()
    publishZoom(isZooming || zoomScale > minimumZoomScale * 1.01)
  }

  func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
    if !framing { publishZoom(scale > minimumZoomScale * 1.01) }
  }

  @objc private func doubleTap(_ tap: UITapGestureRecognizer) {
    toggleZoom(at: tap.location(in: picture))
  }

  func toggleZoom(at point: CGPoint) {
    let animated = !UIAccessibility.isReduceMotionEnabled
    if enlarged {
      setZoomScale(minimumZoomScale, animated: animated)
      if !animated { publishZoom(false) }
      return
    }
    let scale = minimumZoomScale * 2.5
    let w = bounds.width / scale
    let h = bounds.height / scale
    zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: animated)
    if !animated { publishZoom(zoomScale > minimumZoomScale * 1.01) }
  }
}

// MARK: - Local video attachments

enum FilmSource {
  case shared(SharedFile)
  case selection(AttachmentFile)

  var id: Int {
    if case .shared(let file) = self { return file.id }
    return 0
  }

  var name: String {
    switch self {
    case .shared(let file): return file.name
    case .selection(let file): return file.name
    }
  }

  @MainActor func available(in hub: Hub) -> Bool {
    switch self {
    case .shared(let file): return hub.group?.files.contains(file) == true
    case .selection: return hub.attachment?.target == hub.uploadTarget && hub.attachment != nil
    }
  }
}

// Playback and transcription can share a private snapshot. Neither receives
// the authenticated request, and the last reader releases the temporary file.
private final class FilmCopy {
  let url: URL
  private let selection: AttachmentFile?

  init(_ source: FilmSource, space: Int, service: Service) async throws {
    try Task.checkCancellation()
    switch source {
    case .selection(let file):
      selection = file
      url = file.url
    case .shared(let file):
      guard !service.token.isEmpty, space > 0, file.id > 0, file.video, (1...AttachmentFile.limit).contains(file.size)
      else { throw URLError(.badServerResponse) }
      let request = try service.request("/spaces/\(space)/files/\(file.id)")
      let (download, response) = try await service.network.download(for: request)
      defer { try? FileManager.default.removeItem(at: download) }
      try Task.checkCancellation()
      guard let http = response as? HTTPURLResponse, http.url == request.url else { throw URLError(.badServerResponse) }
      if http.statusCode == 401 { throw URLError(.userAuthenticationRequired) }
      guard http.statusCode == 200, try download.resourceValues(forKeys: [.fileSizeKey]).fileSize == file.size
      else { throw URLError(.badServerResponse) }
      selection = nil
      url = try prepareDownload(download, name: file.name)
    }
  }

  deinit {
    if selection == nil { removeDownload(url) }
  }
}

struct FilmClip {
  private let copy: FilmCopy
  let asset: AVURLAsset
  let audio: AVAssetTrack?
  let duration: Double
  let aspect: CGFloat

  static func open(_ source: FilmSource, space: Int, service: Service) async throws -> Self {
    let copy = try await FilmCopy(source, space: space, service: service)
    let url = copy.url
    try Task.checkCancellation()
    guard url.isFileURL, let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
      (12...AttachmentFile.limit).contains(size)
    else { throw URLError(.badURL) }
    let input = try FileHandle(forReadingFrom: url)
    defer { try? input.close() }
    // A filename alone must never turn a playlist or reference into a media request.
    guard let header = try input.read(upToCount: 12), header.count == 12,
      ["ftyp", "moov", "mdat", "wide"].contains(String(decoding: header[4..<8], as: UTF8.self))
        || header.starts(with: [0x1a, 0x45, 0xdf, 0xa3])
    else { throw URLError(.cannotDecodeContentData) }
    let asset = AVURLAsset(
      url: url, options: [AVURLAssetReferenceRestrictionsKey: AVAssetReferenceRestrictions.forbidAll.rawValue])
    let (playable, length) = try await asset.load(.isPlayable, .duration)
    guard playable, length.seconds.isFinite, length.seconds > 0,
      let video = try await asset.loadTracks(withMediaType: .video).first
    else { throw URLError(.cannotDecodeContentData) }
    let (natural, transform) = try await video.load(.naturalSize, .preferredTransform)
    let dimensions = natural.applying(transform)
    let aspect = abs(dimensions.width / dimensions.height)
    let audio = try await asset.loadTracks(withMediaType: .audio).first
    try Task.checkCancellation()
    let ratio = aspect.isFinite && aspect > 0 ? aspect : 1
    return Self(copy: copy, asset: asset, audio: audio, duration: length.seconds, aspect: ratio)
  }

  // Convert just the selected audio track into bounded, mono 16 kHz PCM.
  // The speech engine requests it only after it has verified the local pack.
  func speech() async throws -> Data {
    try Task.checkCancellation()
    guard duration <= 600 else { throw SpeechEngine.ReaderError.long }
    guard let audio else { throw SpeechEngine.ReaderError.noTrack }
    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(
      track: audio,
      outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
        AVLinearPCMIsNonInterleaved: false,
      ])
    guard reader.canAdd(output) else { throw SpeechEngine.ReaderError.format }
    defer { if reader.status == .reading { reader.cancelReading() } }
    var wave = Data(count: 44)
    wave.reserveCapacity(44 + Int(duration * 32_000))
    func append(_ sample: CMSampleBuffer) throws {
      try Task.checkCancellation()
      guard let block = sample.dataBuffer, sample.numSamples > 0 else { return }
      let count = CMBlockBufferGetDataLength(block)
      guard count == sample.numSamples * 2 else { throw SpeechEngine.ReaderError.format }
      let offset = wave.count
      guard count <= 44 + 600 * 32_000 - offset else { throw SpeechEngine.ReaderError.long }
      wave.count += count
      let code = wave.withUnsafeMutableBytes { bytes in
        CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: count, destination: bytes.baseAddress! + offset)
      }
      guard code == noErr else { throw SpeechEngine.ReaderError.format }
    }
    if #available(iOS 26, macOS 26, *) {
      let provider = reader.outputProvider(for: output)
      try reader.start()
      while let buffer = try await provider.next() {
        try buffer.withUnsafeSampleBuffer { try append($0) }
      }
    } else {
      output.alwaysCopiesSampleData = false
      reader.add(output)
      guard reader.startReading() else { throw SpeechEngine.ReaderError.format }
      while let buffer = output.copyNextSampleBuffer() { try append(buffer) }
    }
    try Task.checkCancellation()
    guard reader.status == .completed else { throw SpeechEngine.ReaderError.format }
    guard wave.count > 44 else { throw SpeechEngine.ReaderError.silent }
    var header = Data("RIFF".utf8)
    func put<T: FixedWidthInteger>(_ n: T) {
      withUnsafeBytes(of: n.littleEndian) { header.append(contentsOf: $0) }
    }
    put(UInt32(wave.count - 8))
    header.append(contentsOf: "WAVEfmt ".utf8)
    put(UInt32(16))
    put(UInt16(1))
    put(UInt16(1))
    put(UInt32(16_000))
    put(UInt32(32_000))
    put(UInt16(2))
    put(UInt16(16))
    header.append(contentsOf: "data".utf8)
    put(UInt32(wave.count - 44))
    wave.replaceSubrange(0..<44, with: header)
    return wave
  }
}

// A screen owns one decoder. Moving to full screen reuses that same player.
@MainActor @Observable final class FilmPlayback {
  private(set) var source: FilmSource?
  private(set) var player: AVPlayer?
  private(set) var loading = false
  private(set) var failed = false
  private(set) var running = false
  private(set) var target: Double?
  var expanded = false
  var awaitingPack = false
  var presenting: Bool { expanded || awaitingPack }
  private var clip: FilmClip?
  private var work: Task<Void, Never>?
  private var playback: NSKeyValueObservation?
  private var status: NSKeyValueObservation?

  func clip(for id: Int) -> FilmClip? { source?.id == id ? clip : nil }

  func open(_ source: FilmSource, in hub: Hub, autoplay: Bool, ready: (() -> Void)?) {
    let service = hub.api
    let screen = hub.screenRevision
    let space = hub.group?.space.id ?? 0
    self.source = source
    loading = true
    work = Task { [weak self, weak hub] in
      do {
        let clip = try await FilmClip.open(source, space: space, service: service)
        try Task.checkCancellation()
        guard let self, let hub, hub.screenRevision == screen, hub.session?.token == service.token,
          hub.group?.space.id == space, source.available(in: hub), hub.call == nil, hub.incoming == nil
        else {
          self?.close()
          return
        }
        install(clip)
        if autoplay { toggle() }
        ready?()
      } catch {
        guard !Task.isCancelled, let self else { return }
        loading = false
        failed = true
        if (error as? URLError)?.code == .userAuthenticationRequired, hub?.session?.token == service.token {
          hub?.report(error)
        }
      }
    }
  }

  private func install(_ clip: FilmClip) {
    self.clip = clip
    loading = false
    let item = AVPlayerItem(asset: clip.asset)
    let player = AVPlayer(playerItem: item)
    self.player = player
    playback = player.observe(\.timeControlStatus, options: [.initial, .new]) { [weak self] player, _ in
      Task { @MainActor in
        guard let self, self.player === player else { return }
        self.running = player.timeControlStatus == .playing
      }
    }
    status = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
      Task { @MainActor in
        guard let self, self.player?.currentItem === item, item.status == .failed else { return }
        self.releasePlayer()
        self.failed = true
        self.expanded = false
      }
    }
  }

  func toggle() {
    guard let player, let clip else { return }
    if player.timeControlStatus != .paused || player.rate != 0 {
      player.pause()
    } else {
      if player.currentTime().seconds >= clip.duration - 0.001 { seek(0) }
      player.play()
    }
  }

  func seek(_ seconds: Double) {
    guard let player, let clip, seconds.isFinite else { return }
    let position = max(0, min(seconds, clip.duration))
    target = position
    player.seek(to: CMTime(seconds: position, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) {
      [weak self, weak player] _ in
      Task { @MainActor in
        guard let self, self.player === player, self.target == position else { return }
        self.target = nil
      }
    }
  }

  private func releasePlayer() {
    status = nil
    playback = nil
    player?.pause()
    player?.currentItem?.cancelPendingSeeks()
    player?.replaceCurrentItem(with: nil)
    player = nil
    clip = nil
    running = false
    target = nil
  }

  func close() {
    work?.cancel()
    work = nil
    releasePlayer()
    expanded = false
    awaitingPack = false
    failed = false
    loading = false
    source = nil
  }
}

private struct FilmPicture: UIViewRepresentable {
  final class Surface: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
    var display: AVPlayerLayer { layer as! AVPlayerLayer }
  }

  let player: AVPlayer

  func makeUIView(context: Context) -> Surface {
    let view = Surface()
    view.display.videoGravity = .resizeAspect
    return view
  }

  func updateUIView(_ view: Surface, context: Context) {
    if view.display.player !== player { view.display.player = player }
  }

  static func dismantleUIView(_ view: Surface, coordinator: ()) { view.display.player = nil }
}

private struct FilmTimeline: View {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @State private var scrub: RecordingScrub?
  let film: FilmPlayback
  let duration: Double
  private let tint = Color(red: 215 / 255, green: 233 / 255, blue: 1)

  private var position: Double {
    let seconds = film.target ?? film.player?.currentTime().seconds ?? 0
    return seconds.isFinite ? min(duration, max(0, seconds)) : 0
  }

  private func step(forward: Bool) {
    guard scrub == nil else { return }
    let distance = min(5, duration / 10)
    film.seek(position + (forward ? distance : -distance))
  }

  private func slider(_ fraction: CGFloat, timing: String) -> some View {
    GeometryReader { area in
      let width = max(0, area.size.width - 11)
      let x = width * fraction
      ZStack(alignment: .leading) {
        Capsule().fill(.white.opacity(0.33)).frame(height: 4)
        Capsule().fill(tint).frame(width: x + 5.5, height: 4)
        Circle().fill(tint).frame(width: 11, height: 11).offset(x: x)
      }
      .frame(maxHeight: .infinity).contentShape(Rectangle())
      .overlay {
        RecordingSeek(preview: $scrub) { film.seek($0 * duration) }
          .accessibilityHidden(true)
      }
      .preference(key: RecordingSeekBounds.self, value: area.frame(in: .named("recordingRow")))
    }
    .frame(minWidth: 44, minHeight: 44)
    .focusable()
    .onKeyPress(keys: [.leftArrow, .downArrow, .rightArrow, .upArrow, .home, .end]) { key in
      guard scrub == nil else { return .ignored }
      switch key.key {
      case .home: film.seek(0)
      case .end: film.seek(duration)
      default: step(forward: key.key == .rightArrow || key.key == .upArrow)
      }
      return .handled
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(localCopy("Video position")).accessibilityValue(timing)
    .accessibilityAdjustableAction { step(forward: $0 == .increment) }
    .accessibilityIdentifier("video.position")
  }

  var body: some View {
    GeometryReader { area in
      let clock = min(104, max(38, area.size.width - 49))
      let rate = reduced ? 15 : min(60, max(15, ceil(Double(area.size.width - clock) / duration)))
      let paused = !film.running || scrub != nil || phase != .active
      TimelineView(.animation(minimumInterval: 1 / rate, paused: paused)) { _ in
        let fraction = scrub?.fraction ?? position / duration
        let total = max(1, duration.rounded())
        let elapsed = recordingTime(fraction == 1 ? total : fraction * duration)
        let timing = elapsed + " / " + recordingTime(total)
        HStack(spacing: 5) {
          slider(fraction, timing: timing)
          ViewThatFits(in: .horizontal) {
            Text(timing).fixedSize()
            Text(elapsed).lineLimit(1).minimumScaleFactor(0.5)
          }
          .font(.footnote.weight(.semibold).monospacedDigit())
          .frame(maxWidth: clock).accessibilityHidden(true)
        }
      }
    }
    .frame(height: 46).onDisappear { scrub = nil }
  }
}

struct FilmAttachment: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.scenePhase) private var phase
  @State private var width: CGFloat = 340
  @State private var requestSpeech = false
  let source: FilmSource
  let audio: RecordingPlayer
  var transcript: TranscriptState?
  var speech: (() -> Void)?

  private var film: FilmPlayback { audio.film }
  private var current: Bool { film.source?.id == source.id }
  private var loading: Bool { current && film.loading }
  private var running: Bool { current && film.running }
  private var clip: FilmClip? { film.clip(for: source.id) }
  private var fullScreen: Binding<Bool> {
    Binding(get: { current && film.expanded }, set: { if current { film.expanded = $0 } })
  }

  private func toggle() {
    if loading {
      film.close()
    } else if clip != nil {
      film.toggle()
    } else {
      audio.openVideo(source, in: hub, autoplay: true)
    }
  }

  private func enlarge() {
    if clip != nil {
      film.expanded.toggle()
    } else {
      audio.openVideo(source, in: hub) { [weak film] in film?.expanded = true }
    }
  }

  private var speechLabel: String {
    localCopy(transcript == nil ? "Transcribe" : transcript?.working == true ? "Cancel" : "Hide transcript")
  }

  private func controls(full: Bool) -> some View {
    HStack(spacing: 4) {
      Button(action: toggle) {
        PlaybackGlyph(running: running, loading: loading, ink: .white)
      }
      .buttonStyle(PlaybackFeedback())
      .accessibilityLabel(localCopy(loading ? "Cancel" : running ? "Pause video" : "Play video"))
      .accessibilityValue(source.name).accessibilityIdentifier("video.play")
      if let clip {
        FilmTimeline(film: film, duration: clip.duration)
      } else {
        Capsule().fill(.white.opacity(0.33)).frame(height: 4).accessibilityHidden(true)
      }
      if let speech {
        Button {
          if full {
            requestSpeech = true
            film.expanded = false
          } else {
            speech()
          }
        } label: {
          ZStack {
            if transcript?.working == true {
              ProgressView().tint(Color.white)
            } else {
              TranscriptBubble(expanded: transcript != nil)
            }
          }
          .frame(width: 46, height: 46)
        }
        .buttonStyle(TouchFeedback(rays: transcript == nil)).disabled(loading)
        .accessibilityLabel(speechLabel).accessibilityValue(source.name).accessibilityIdentifier("video.transcribe")
      }
      Button(action: enlarge) {
        Image(systemName: full ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
          .font(.body.weight(.medium)).frame(width: 46, height: 46)
      }
      .buttonStyle(TouchFeedback(rays: !full)).disabled(loading)
      .accessibilityLabel(localCopy(full ? "Exit full screen" : "Full screen"))
      .accessibilityValue(source.name)
      .accessibilityIdentifier("video.fullscreen")
    }
    .foregroundStyle(.white)
    .padding(.horizontal, 6).padding(.bottom, 6).padding(.top, 26)
    .background(
      LinearGradient(
        colors: [.clear, .black.opacity(0.8), .black.opacity(0.95)], startPoint: .top, endPoint: .bottom)
    )
    .disabled(hub.call != nil || hub.incoming != nil)
  }

  private func stage(full: Bool) -> some View {
    ZStack {
      Color(red: 5 / 255, green: 6 / 255, blue: 9 / 255)
      if current, let player = film.player {
        if full || !film.expanded {
          FilmPicture(player: player).allowsHitTesting(false).accessibilityHidden(true)
        }
      } else {
        Button {
          audio.openVideo(source, in: hub)
        } label: {
          VStack(spacing: 6) {
            Image(systemName: "video").font(.title2)
            Text(current && film.failed ? localCopy("Preview unavailable") : source.name)
              .font(.subheadline.weight(.medium)).lineLimit(2).truncationMode(.middle)
          }
          .padding(.horizontal, 14).frame(minWidth: 48, minHeight: 52).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(localCopy(current && film.failed ? "Retry" : "Open file"))
        .accessibilityValue(source.name).accessibilityIdentifier("video.open")
        .disabled(loading || hub.call != nil || hub.incoming != nil)
        .padding(.bottom, 42).foregroundStyle(Color.coronaPearl)
      }
    }
    .overlay(alignment: .bottom) { controls(full: full) }
  }

  var body: some View {
    stage(full: false)
      .frame(height: min(460, max(174, width / (clip?.aspect ?? (16 / 9)))))
      .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
      .onGeometryChange(for: CGFloat.self) {
        $0.size.width
      } action: {
        width = $0
      }
      .fullScreenCover(
        isPresented: fullScreen,
        onDismiss: {
          defer { requestSpeech = false }
          if requestSpeech && current && hub.chatVisible && source.available(in: hub) { speech?() }
        }
      ) {
        stage(full: true)
          .background(Color.black.ignoresSafeArea()).statusBarHidden()
          .accessibilityAction(.escape) { film.expanded = false }
          .onKeyPress(.escape) {
            film.expanded = false
            return .handled
          }
          .onChange(of: !source.available(in: hub) || hub.incoming != nil || hub.call != nil) { _, stop in
            if stop { film.close() }
          }
      }
      .onChange(of: phase) { _, phase in if phase != .active && current { film.close() } }
      .onDisappear { if current && !film.presenting { film.close() } }
  }
}

// MARK: - Call video ranges

struct MovieInfo: Equatable, Sendable {
  static let block = 512 * 1024
  static let driveLimit = 64 * 1024 * 1024
  let size: Int
  let mime: String

  init?(size: Int, mime: String) {
    guard (1...((1 << 53) - 1)).contains(size),
      ["video/mp4", "video/webm", "video/quicktime"].contains(mime)
    else { return nil }
    self.size = size
    self.mime = mime
  }

  func accepts(offset: Int, limit: Int) -> Bool {
    offset >= 0 && offset < size && offset.isMultiple(of: Self.block) && limit == min(Self.block, size - offset)
  }
}

// Only an explicit sharing selection can create this handle. Positional
// reads let local playback and an upload use the same open file concurrently.
final class SharedMovie: Sendable {
  let info: MovieInfo
  private let file: FileHandle
  private let scope: URL?
  private let modified: timespec

  init?(_ source: URL) {
    guard source.isFileURL else { return nil }
    let scoped = source.startAccessingSecurityScopedResource()
    var keep = false
    defer { if scoped && !keep { source.stopAccessingSecurityScopedResource() } }
    let fd = source.withUnsafeFileSystemRepresentation { name in
      name.map { Darwin.open($0, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK) } ?? -1
    }
    guard fd >= 0 else { return nil }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var attributes = stat()
    guard fstat(fd, &attributes) == 0, attributes.st_mode & S_IFMT == S_IFREG, attributes.st_size >= 12 else {
      return nil
    }
    var header = [UInt8](repeating: 0, count: 12)
    guard pread(fd, &header, 12, 0) == 12 else { return nil }
    let mime: String
    switch source.pathExtension.lowercased() {
    case "mov", "mp4", "m4v":
      guard header[4..<8].elementsEqual("ftyp".utf8) else { return nil }
      mime = source.pathExtension.lowercased() == "mov" ? "video/quicktime" : "video/mp4"
    case "webm":
      guard header.starts(with: [0x1a, 0x45, 0xdf, 0xa3]) else { return nil }
      mime = "video/webm"
    default: return nil
    }
    guard let info = MovieInfo(size: Int(attributes.st_size), mime: mime) else { return nil }
    self.info = info
    file = handle
    modified = attributes.st_mtimespec
    scope = scoped ? source : nil
    keep = true
  }

  deinit {
    try? file.close()
    scope?.stopAccessingSecurityScopedResource()
  }

  private func unchanged() -> Bool {
    var attributes = stat()
    return fstat(file.fileDescriptor, &attributes) == 0 && attributes.st_size == info.size
      && modified.tv_sec == attributes.st_mtimespec.tv_sec && modified.tv_nsec == attributes.st_mtimespec.tv_nsec
  }

  func read(at offset: Int) async throws -> Data {
    try Task.checkCancellation()
    guard (0..<info.size).contains(offset), offset.isMultiple(of: MovieInfo.block), unchanged() else {
      throw URLError(.cannotOpenFile)
    }
    let count = min(MovieInfo.block, info.size - offset)
    var data = Data(count: count)
    let bytes = data.withUnsafeMutableBytes { pread(file.fileDescriptor, $0.baseAddress, count, off_t(offset)) }
    guard bytes == count, unchanged() else { throw URLError(.cannotDecodeRawData) }
    try Task.checkCancellation()
    return data
  }
}

// Bound the body even when a server ignores Range or sends a chunked
// response. The session's existing trust and redirect delegate still applies.
private final class MovieResponse: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private let limit: Int
  private var body = Data()
  private let result = AsyncThrowingStream<(Data, HTTPURLResponse), Error>.makeStream()

  init(limit: Int) { self.limit = limit }

  func load(_ request: URLRequest, using network: URLSession) async throws -> (Data, HTTPURLResponse) {
    try Task.checkCancellation()
    let task = network.dataTask(with: request)
    task.delegate = self
    defer { task.cancel() }
    task.resume()
    for try await value in result.stream { return value }
    throw CancellationError()
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void
  ) {
    guard let http = response as? HTTPURLResponse, http.statusCode == 206,
      http.url == dataTask.originalRequest?.url, http.expectedContentLength <= limit
    else { return completionHandler(.cancel) }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard data.count <= limit - body.count else { return dataTask.cancel() }
    body.append(data)
  }

  func urlSession(
    _ session: URLSession, dataTask: URLSessionDataTask, willCacheResponse proposedResponse: CachedURLResponse,
    completionHandler: @escaping @Sendable (CachedURLResponse?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard error == nil, let response = task.response as? HTTPURLResponse else {
      return result.continuation.finish(throwing: error ?? URLError(.badServerResponse))
    }
    result.continuation.yield((body, response))
    result.continuation.finish()
  }
}

struct MovieBlock: Sendable {
  let offset: Int
  let info: MovieInfo
  let data: Data

  static func fetch(
    _ service: Service, path: String, expected: MovieInfo?, offset: Int, limit: Int = MovieInfo.block
  ) async throws -> Self {
    let invalid = URLError(.badServerResponse)
    let maximum = expected?.size ?? MovieInfo.driveLimit
    guard !service.token.isEmpty, (0..<maximum).contains(offset), (1...MovieInfo.block).contains(limit) else {
      throw invalid
    }
    let last = min(maximum, offset + limit) - 1
    var request = try service.request(path)
    request.cachePolicy = .reloadIgnoringLocalCacheData
    request.setValue("bytes=\(offset)-\(last)", forHTTPHeaderField: "Range")
    request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
    let (data, http) = try await MovieResponse(limit: limit).load(request, using: service.network)
    guard http.statusCode == 206, http.url == request.url, let mime = http.mimeType,
      (http.value(forHTTPHeaderField: "Content-Encoding") ?? "identity") == "identity",
      let range = http.value(forHTTPHeaderField: "Content-Range"),
      let size = range.split(separator: "/").last, let total = Int(size), total > offset, total <= maximum,
      let info = MovieInfo(size: total, mime: mime), expected.map({ $0 == info }) ?? (mime != "video/quicktime")
    else { throw invalid }
    let end = min(total - 1, last)
    guard range == "bytes \(offset)-\(end)/\(total)", data.count == end - offset + 1,
      http.expectedContentLength == -1 || http.expectedContentLength == data.count
    else { throw invalid }
    return Self(offset: offset, info: info, data: data)
  }
}

// WebKit reads the MP4 index and individual samples in many tiny, overlapping
// ranges. Keep at most four aligned blocks and coalesce concurrent misses.
@MainActor final class MoviePlayback {
  let url = "corona-movie://room/" + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
  private(set) var info: MovieInfo?
  private let fetch: (Int) async throws -> MovieBlock
  private var cache = [MovieBlock]()
  private var pending = [Int: Task<MovieBlock, Error>]()
  private var capacityWaiters = [CheckedContinuation<Void, Never>]()
  private var released = false

  init(file: SharedMovie) {
    info = file.info
    fetch = { offset in MovieBlock(offset: offset, info: file.info, data: try await file.read(at: offset)) }
  }

  init(service: Service, path: String, expected: MovieInfo?) {
    info = expected
    fetch = { offset in try await MovieBlock.fetch(service, path: path, expected: expected, offset: offset) }
  }

  func release() {
    released = true
    for job in pending.values { job.cancel() }
    pending.removeAll()
    cache.removeAll()
    wakeReaders()
  }

  private func wakeReaders() {
    let readers = capacityWaiters
    capacityWaiters.removeAll()
    for reader in readers { reader.resume() }
  }

  private func begin(_ offset: Int) -> Task<MovieBlock, Error> {
    let job = Task {
      defer {
        pending[offset] = nil
        wakeReaders()
      }
      try Task.checkCancellation()
      let block = try await fetch(offset)
      try Task.checkCancellation()
      guard !released, info == nil || info == block.info else { throw URLError(.badServerResponse) }
      info = block.info
      if cache.count == 4 { cache.removeFirst() }
      cache.append(block)
      return block
    }
    pending[offset] = job
    return job
  }

  func block(at position: Int, through end: Int = 0) async throws -> MovieBlock {
    let offset = position - position % MovieInfo.block
    while !released && !Task.isCancelled {
      if let index = cache.firstIndex(where: { $0.offset == offset }) {
        let block = cache.remove(at: index)
        cache.append(block)
        return block
      }
      if pending[offset] == nil && pending.count >= 4 {
        // A seek can overlap outstanding requests. Wait for a slot instead
        // of failing the entire playback when WebKit asks for a fifth range.
        await withCheckedContinuation { capacityWaiters.append($0) }
        continue
      }
      let job = pending[offset] ?? begin(offset)
      // Overlap one network round trip, strictly within the requested range.
      // Leave capacity for an index at the end of a MOV or a user seek.
      let next = offset + MovieInfo.block
      if next < end, pending.count < 2, capacityWaiters.isEmpty, pending[next] == nil,
        !cache.contains(where: { $0.offset == next })
      {
        _ = begin(next)
      }
      return try await job.value
    }
    throw CancellationError()
  }
}

@MainActor final class MovieScheme: NSObject, WKURLSchemeHandler {
  weak var browser: WKWebView?
  private(set) var current: MoviePlayback?
  private var requests = [ObjectIdentifier: Task<Void, Never>]()

  func replace(with playback: MoviePlayback?) {
    guard current !== playback else { return }
    current?.release()
    current = playback
  }

  // Return a half-open range for a single closed, open-ended or suffix request.
  static func range(_ header: String?, total: Int) -> Range<Int>? {
    guard total > 0 else { return nil }
    guard let header else { return 0..<total }
    guard header.lowercased().hasPrefix("bytes=") else { return nil }
    let pair = header.dropFirst(6).split(separator: "-", omittingEmptySubsequences: false)
    guard pair.count == 2, pair.allSatisfy({ $0.utf8.allSatisfy { (48...57).contains($0) } }) else { return nil }
    if pair[0].isEmpty {
      guard let suffix = Int(pair[1]), suffix > 0 else { return nil }
      return max(0, total - suffix)..<total
    }
    guard let start = Int(pair[0]), start < total else { return nil }
    if pair[1].isEmpty { return start..<total }
    guard let end = Int(pair[1]), end >= start else { return nil }
    return start..<(min(end, total - 1) + 1)
  }

  func webView(_ view: WKWebView, start task: WKURLSchemeTask) {
    let request = task.request
    guard view === browser, let playback = current, let url = request.url, url.absoluteString == playback.url,
      request.httpMethod == "GET" || request.httpMethod == "HEAD", requests.count < 16
    else { return task.didFailWithError(URLError(.unsupportedURL)) }
    let key = ObjectIdentifier(task as AnyObject)
    requests[key] = Task {
      defer { if !Task.isCancelled { requests[key] = nil } }
      do {
        guard !Task.isCancelled, playback === current else { throw CancellationError() }
        if playback.info == nil { _ = try await playback.block(at: 0) }
        guard !Task.isCancelled, playback === current, let info = playback.info else { throw CancellationError() }
        let raw = request.value(forHTTPHeaderField: "Range")
        let bytes = Self.range(raw, total: info.size)
        var headers = [
          "Content-Type": info.mime, "Accept-Ranges": "bytes", "Content-Length": String(bytes?.count ?? 0),
          "Cache-Control": "no-store",
        ]
        if let origin = view.url?.host { headers["Access-Control-Allow-Origin"] = "https://" + origin }
        if let bytes, raw != nil {
          headers["Content-Range"] = "bytes \(bytes.lowerBound)-\(bytes.upperBound - 1)/\(info.size)"
        } else if bytes == nil {
          headers["Content-Range"] = "bytes */\(info.size)"
        }
        let status = bytes == nil ? 416 : raw == nil ? 200 : 206
        guard
          let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
        else { throw URLError(.badServerResponse) }
        task.didReceive(response)
        if let bytes, request.httpMethod != "HEAD" {
          var offset = bytes.lowerBound
          while offset < bytes.upperBound {
            try Task.checkCancellation()
            let block = try await playback.block(at: offset, through: bytes.upperBound)
            guard !Task.isCancelled, playback === current else { throw CancellationError() }
            let start = offset - block.offset
            let count = min(block.data.count - start, bytes.upperBound - offset)
            guard count > 0 else { throw URLError(.badServerResponse) }
            task.didReceive(block.data.subdata(in: start..<(start + count)))
            offset += count
            if offset < bytes.upperBound { await Task.yield() }
          }
        }
        if !Task.isCancelled { task.didFinish() }
      } catch {
        if !Task.isCancelled { task.didFailWithError(URLError(.cannotLoadFromNetwork)) }
      }
    }
  }

  func webView(_ view: WKWebView, stop task: WKURLSchemeTask) {
    // All callbacks and cancellation are serialized on the main actor.
    requests.removeValue(forKey: ObjectIdentifier(task as AnyObject))?.cancel()
  }
}
