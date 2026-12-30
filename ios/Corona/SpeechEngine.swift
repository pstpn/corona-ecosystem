import AVFoundation
import Foundation
import WebKit

// The native client is the only code that can choose or fetch an attachment.
// The isolated worker shares the verified model cache across chats. A page
// owns one job and never receives a server address, bearer token or file ID.
@MainActor final class SpeechEngine: NSObject, WKNavigationDelegate {
  enum Operation: String {
    case status, install, forget, transcribe
  }
  struct Event: Decodable {
    let id: Int
    let type: String
    var percent: Int?
    var language, text, code: String?
  }

  typealias Reader = () async throws -> Data
  enum ReaderError: String, Error { case noTrack, format, long, silent }
  private struct Job {
    let id: Int
    let language: String
    let operation: Operation
    var reader: Reader?
    let receive: @MainActor (Event) -> Void
  }

  private final class Receiver: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    weak var owner: SpeechEngine?

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
      owner?.handle(message)
    }
    func userContentController(
      _ controller: WKUserContentController, didReceive message: WKScriptMessage,
      replyHandler: @escaping (Any?, String?) -> Void
    ) {
      guard let owner, owner.trusts(message), let job = owner.current,
        let fields = message.body as? [String: Any], fields["id"] as? Int == job.id,
        let request = PackStorage.Request(fields), request.method != "put" || job.operation == .install,
        request.method == "clear" || request.method == "count"
          ? job.operation == .forget : job.operation != .transcribe || job.reader != nil
      else { return replyHandler(nil, "Unavailable") }
      Task {
        do {
          let reply = try await PackStorage.shared.perform(request)
          switch reply {
          case .string(let text): replyHandler(text, nil)
          case .number(let value): replyHandler(value, nil)
          }
        } catch { replyHandler(nil, "Unavailable") }
      }
    }
  }

  private static let address = URL(string: "https://speech.corona.invalid/")
  private var view: WKWebView?
  private var opening = false
  private var ready = false
  private var serial = 0
  private var current: Job?
  private var transfer: Task<Void, Never>?
  private var timer: Task<Void, Never>?

  // Avoid reading, encoding or concatenating the runtime on the UI thread.
  nonisolated static func bundle(_ resources: Bundle = .main) async throws -> String {
    func file(_ name: String) throws -> Data {
      guard let url = resources.url(forResource: name, withExtension: nil, subdirectory: "speech")
      else { throw CocoaError(.fileNoSuchFile) }
      return try Data(contentsOf: url, options: .mappedIfSafe)
    }
    func text(_ name: String) throws -> String { String(decoding: try file(name), as: UTF8.self) }
    return try text("native.html")
      .replacingOccurrences(of: "/* BUNDLED_CLIENT */", with: text("client.js"))
      .replacingOccurrences(of: "/* BUNDLED_BRIDGE */", with: text("bridge.js"))
      .replacingOccurrences(of: "BUNDLED_WORKER", with: text("worker.js"))
      .replacingOccurrences(of: "BUNDLED_WASM", with: file("tinyasr.wasm").base64EncodedString())
  }

  func run(
    _ operation: Operation, language: String = "auto", reader: Reader? = nil,
    receive: @escaping @MainActor (Event) -> Void
  ) {
    cancel()
    serial += 1
    current = Job(id: serial, language: language, operation: operation, reader: reader, receive: receive)
    armTimer()
    if ready {
      start()
      return
    }
    let id = serial
    transfer = Task { [weak self] in
      do {
        let html = try await Self.bundle()
        guard let self, !Task.isCancelled, self.current?.id == id else { return }
        let config = WKWebViewConfiguration()
        // There is no visible web page. Only run while the foreground chat
        // owns the request, even though the view has no window.
        config.preferences.inactiveSchedulingPolicy = .none
        let receiver = Receiver()
        receiver.owner = self
        config.userContentController.add(receiver, name: "speech")
        config.userContentController.addScriptMessageHandler(receiver, contentWorld: .page, name: "speechPack")
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let browser = WKWebView(frame: .zero, configuration: config)
        browser.navigationDelegate = self
        self.view = browser
        self.opening = true
        browser.loadHTMLString(html, baseURL: Self.address)
      } catch {
        if self?.current?.id == id { self?.fail("engine") }
      }
    }
  }

  private func start() {
    guard let job = current, let view else { return }
    let args: [String: Any] = [
      "id": job.id, "language": job.language, "operation": job.operation.rawValue,
    ]
    view.callAsyncJavaScript(
      "window.coronaSpeech.begin(id,language,operation)", arguments: args, in: nil, in: .page
    ) { [weak self] result in
      if case .failure = result, self?.current?.id == job.id { self?.fail("engine") }
    }
  }

  // A detached WebKit page can wait indefinitely for loadedmetadata. Ask
  // the platform for the duration without opening an output audio session.
  private nonisolated static func duration(_ data: Data) async -> Double {
    guard let seconds = try? AVAudioPlayer(data: data).duration, seconds.isFinite, seconds > 0 else { return 0 }
    return seconds
  }

  private func trusts(_ message: WKScriptMessage) -> Bool {
    let origin = message.frameInfo.securityOrigin
    return view != nil && message.webView === view && message.frameInfo.isMainFrame
      && origin.protocol == "https" && origin.host == Self.address?.host && (origin.port == 0 || origin.port == 443)
  }

  private func handle(_ message: WKScriptMessage) {
    guard trusts(message),
      let json = message.body as? String, json.utf8.count <= 256 * 1024,
      let event = try? JSONDecoder().decode(Event.self, from: Data(json.utf8))
    else { return }
    if event.type == "ready" && event.id == 0 && !ready {
      ready = true
      start()
      return
    }
    guard ready, let job = current, job.id == event.id else { return }
    armTimer()
    switch event.type {
    case "read":
      guard job.operation == .transcribe, let reader = job.reader else { return }
      current?.reader = nil
      transfer = Task { [weak self] in
        do {
          let sample = try await reader()
          guard (1...AttachmentFile.limit).contains(sample.count) else { throw URLError(.badServerResponse) }
          let seconds = await Self.duration(sample)
          guard self?.current?.id == job.id else { return }
          if seconds > 600 {
            self?.fail("long")
            return
          }
          // Await consumption of each block to bound the number of copies in IPC.
          let step = 128 * 1024
          for offset in stride(from: 0, to: sample.count, by: step) {
            try Task.checkCancellation()
            let data = sample[offset..<min(offset + step, sample.count)]
            try await self?.feed(job.id, data.base64EncodedString())
          }
          try await self?.feed(job.id, "", seconds: seconds)
        } catch {
          if self?.current?.id == job.id { self?.fail((error as? ReaderError)?.rawValue ?? "file") }
        }
      }
    case "result", "error", "cleared", "installed", "missing":
      finish()
      job.receive(event)
    case "preparing", "download", "reading", "recognizing":
      job.receive(event)
    default: break
    }
  }

  private func feed(_ id: Int, _ data: String, seconds: Double = 0) async throws {
    guard let view, current?.id == id else { throw CancellationError() }
    let accepted = try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Bool, Error>) in
      view.callAsyncJavaScript(
        "return window.coronaSpeech.feed(id,data,seconds)", arguments: ["id": id, "data": data, "seconds": seconds],
        in: nil, in: .page
      ) { result in
        reply.resume(with: result.map { $0 as? Bool == true })
      }
    }
    guard accepted else { throw URLError(.cannotDecodeRawData) }
  }

  private func armTimer() {
    timer?.cancel()
    let id = current?.id
    timer = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(id == nil ? 45 : 95)) } catch { return }
      guard let self, self.current?.id == id else { return }
      if id == nil { self.close() } else { self.fail("engine") }
    }
  }

  private func finish() {
    current = nil
    transfer?.cancel()
    transfer = nil
    armTimer()
  }

  private func fail(_ code: String) {
    let job = current
    close()
    if let job { job.receive(Event(id: job.id, type: "error", code: code)) }
  }

  func cancel() {
    guard let job = current else { return }
    guard ready else {
      close()
      return
    }
    view?.evaluateJavaScript("window.coronaSpeech.cancel(\(job.id))", completionHandler: nil)
    finish()
  }

  func close() {
    timer?.cancel()
    timer = nil
    current = nil
    transfer?.cancel()
    transfer = nil
    ready = false
    opening = false
    view?.configuration.userContentController.removeScriptMessageHandler(forName: "speech")
    view?.configuration.userContentController.removeScriptMessageHandler(forName: "speechPack", contentWorld: .page)
    view?.navigationDelegate = nil
    view?.stopLoading()
    view = nil
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard view === webView, opening, action.targetFrame?.isMainFrame == true,
      action.navigationType == .other, !action.shouldPerformDownload,
      action.request.url == Self.address || action.request.url?.absoluteString == "about:blank"
    else { return decisionHandler(.cancel) }
    opening = false
    decisionHandler(.allow)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if view === webView { fail("engine") }
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    if view === webView { fail("engine") }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if view === webView { fail("engine") }
  }
}

// Only the three fixed, public speech assets live here. The worker verifies
// their complete SHA-256 digests before use, even after an interrupted write.
private actor PackStorage {
  static let shared = PackStorage()
  static let block = 384 * 1024
  private let folder = URL.cachesDirectory.appendingPathComponent("Corona-Speech-v1", isDirectory: true)
  private let files = FileManager.default

  struct Request: Sendable {
    let method, chunk: String
    let index, offset, size: Int

    init?(_ fields: [String: Any]) {
      guard let operation = fields["method"] as? String, let data = fields["chunk"] as? String,
        let slot = fields["index"] as? Int, let cursor = fields["offset"] as? Int,
        let length = fields["size"] as? Int, data.utf8.count <= 4 * PackStorage.block / 3
      else { return nil }
      method = operation
      chunk = data
      index = slot
      offset = cursor
      size = length
    }
  }

  enum Value: Sendable {
    case string(String)
    case number(Int)
  }

  func perform(_ request: Request) throws -> Value {
    if request.method == "clear" || request.method == "count" {
      if !files.fileExists(atPath: folder.path) { return .number(0) }
      if request.method == "clear" {
        try files.removeItem(at: folder)
        return .number(0)
      }
      return .number(try files.contentsOfDirectory(atPath: folder.path).count)
    }
    guard (0..<3).contains(request.index), (1...40_000_000).contains(request.size),
      (0..<request.size).contains(request.offset), request.offset.isMultiple(of: Self.block)
    else { throw CocoaError(.fileReadCorruptFile) }
    let file = folder.appendingPathComponent("\(request.index).gz")
    let count = min(Self.block, request.size - request.offset)
    switch request.method {
    case "getKey":
      let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize
      return .number(size == request.size ? 1 : 0)
    case "get":
      let stream = try FileHandle(forReadingFrom: file)
      defer { try? stream.close() }
      try stream.seek(toOffset: UInt64(request.offset))
      guard let data = try stream.read(upToCount: count), data.count == count
      else { throw CocoaError(.fileReadCorruptFile) }
      return .string(data.base64EncodedString())
    case "put":
      guard let data = Data(base64Encoded: request.chunk), data.count == count
      else { throw CocoaError(.fileWriteUnknown) }
      if request.offset == 0 {
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        try data.write(to: file, options: .atomic)
      } else {
        let stream = try FileHandle(forWritingTo: file)
        defer { try? stream.close() }
        guard try stream.seekToEnd() == UInt64(request.offset) else { throw CocoaError(.fileWriteUnknown) }
        try stream.write(contentsOf: data)
      }
      return .number(1)
    default: throw CocoaError(.fileReadUnknown)
    }
  }
}
