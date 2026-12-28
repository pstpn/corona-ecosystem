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
  var id: URL { url }
}

struct PhotoViewer: View {
  let photo: OpenPhoto
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduced
  @State private var image: UIImage?
  @State private var failed = false
  @State private var sharing = false
  @State private var zoomed = false
  @GestureState private var drag: CGFloat = 0

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Button {
          dismiss()
        } label: {
          Image(systemName: "xmark").frame(width: 48, height: 48)
        }
        .accessibilityLabel(localCopy("Close")).accessibilityIdentifier("closePhoto")
        Text(photo.url.lastPathComponent).font(.headline).lineLimit(1).truncationMode(.middle)
          .frame(maxWidth: .infinity)
        Button {
          sharing = true
        } label: {
          Image(systemName: "square.and.arrow.up").frame(width: 48, height: 48)
        }
        .accessibilityLabel(localCopy("Share")).accessibilityIdentifier("sharePhoto")
      }.buttonStyle(TouchFeedback()).padding(.horizontal, 8)
      ZStack {
        if let image {
          ZoomPhoto(image: image, name: photo.url.lastPathComponent, zoomed: $zoomed)
            .transition(.opacity)
        } else if failed {
          ContentUnavailableView(localCopy("Could not display this photo."), systemImage: "photo")
        } else {
          ProgressView().tint(.white)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .offset(y: reduced ? 0 : drag)
      .simultaneousGesture(
        DragGesture(minimumDistance: 14)
          .updating($drag) { value, offset, _ in
            if !zoomed && value.translation.height > abs(value.translation.width) {
              offset = value.translation.height
            }
          }
          .onEnded { value in
            if !zoomed && value.translation.height > 64 && value.predictedEndTranslation.height > 155
              && value.translation.height > abs(value.translation.width)
            {
              dismiss()
            }
          }
      )
    }
    .foregroundStyle(.white).background(Color.black.ignoresSafeArea())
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
}

private struct ZoomPhoto: UIViewRepresentable {
  let image: UIImage
  let name: String
  @Binding var zoomed: Bool
  func makeUIView(context: Context) -> PhotoScroll {
    let scroll = PhotoScroll(frame: .zero)
    scroll.picture.image = image
    scroll.picture.isAccessibilityElement = true
    scroll.picture.accessibilityLabel = name
    scroll.picture.accessibilityIdentifier = "openedPhoto"
    scroll.picture.accessibilityTraits = .image
    scroll.scaleChanged = { zoomed = $0 }
    return scroll
  }
  func updateUIView(_ scroll: PhotoScroll, context: Context) {}
}

// UIScrollView handles inertial movement and simultaneous pinch and pan on
// the display's own refresh cycle. SwiftUI only needs to know if a drag can dismiss.
private final class PhotoScroll: UIScrollView, UIScrollViewDelegate {
  let picture = UIImageView()
  var scaleChanged: ((Bool) -> Void)?
  private var previousSize = CGSize.zero
  private var enlarged = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    delegate = self
    showsVerticalScrollIndicator = false
    showsHorizontalScrollIndicator = false
    contentInsetAdjustmentBehavior = .never
    maximumZoomScale = 6
    addSubview(picture)
    let tap = UITapGestureRecognizer(target: self, action: #selector(toggleZoom(_:)))
    tap.numberOfTapsRequired = 2
    addGestureRecognizer(tap)
  }

  required init?(coder: NSCoder) { nil }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.size != previousSize, bounds.width > 0, bounds.height > 0,
      let size = picture.image?.size, size.width > 0, size.height > 0
    else { return }
    previousSize = bounds.size
    zoomScale = 1
    let fit = min(bounds.width / size.width, bounds.height / size.height)
    picture.frame = CGRect(x: 0, y: 0, width: size.width * fit, height: size.height * fit)
    contentSize = picture.frame.size
    centerPicture()
  }

  private func centerPicture() {
    let horizontal = max(0, (bounds.width - contentSize.width) * 0.5)
    let vertical = max(0, (bounds.height - contentSize.height) * 0.5)
    contentInset = UIEdgeInsets(top: vertical, left: horizontal, bottom: vertical, right: horizontal)
  }

  func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

  func scrollViewDidZoom(_ scrollView: UIScrollView) {
    centerPicture()
    let large = zoomScale > 1.01
    if large != enlarged {
      enlarged = large
      scaleChanged?(large)
    }
  }

  @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
    let animated = !UIAccessibility.isReduceMotionEnabled
    if enlarged {
      setZoomScale(1, animated: animated)
      return
    }
    let point = tap.location(in: picture)
    let w = bounds.width / 2.5
    let h = bounds.height / 2.5
    zoom(to: CGRect(x: point.x - w / 2, y: point.y - h / 2, width: w, height: h), animated: animated)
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
