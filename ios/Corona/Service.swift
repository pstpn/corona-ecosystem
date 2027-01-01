import Foundation
import Security

struct AppIssue: LocalizedError {
  let errorDescription: String?
  let status: Int?
  init(_ text: String, status: Int? = nil) {
    errorDescription = localCopy(text)
    self.status = status
  }
}

// A small envelope travels with a new recording so the recipient can see
// its shape without fetching audio. Only the player determines seek limits.
struct AudioPreview: Equatable, Sendable {
  let durationMs: Int
  let waveform: Data?
  static let count = 64

  init?(milliseconds: Int?, base64: String?) {
    guard let milliseconds, (1...Int(Int32.max)).contains(milliseconds) else { return nil }
    durationMs = milliseconds
    if let base64, base64.utf8.count == 88, let wave = Data(base64Encoded: base64),
      wave.count == Self.count, wave.base64EncodedString() == base64
    {
      waveform = wave
    } else {
      waveform = nil
    }
  }

  init?(duration: TimeInterval, levels: [CGFloat]) {
    guard duration > 0, duration <= Double(Int32.max) / 1000 else { return nil }
    durationMs = max(1, Int((duration * 1000).rounded()))
    guard !levels.isEmpty else {
      waveform = nil
      return
    }
    var bins = [CGFloat]()
    bins.reserveCapacity(Self.count)
    for i in 0..<Self.count {
      let start = i * levels.count / Self.count
      let end = ((i + 1) * levels.count + Self.count - 1) / Self.count
      var peak: CGFloat = 0
      var sum: CGFloat = 0
      for sample in levels[start..<end] {
        let value = sample.isFinite ? max(0, min(1, sample)) : 0
        peak = max(peak, value)
        sum += value
      }
      bins.append(peak * 0.58 + sum / CGFloat(end - start) * 0.42)
    }
    let maximum = bins.max() ?? 0
    waveform = Data(bins.map { maximum > 0 ? UInt8(($0 / maximum * 255).rounded()) : 0 })
  }

  var levels: [CGFloat] { waveform?.map { CGFloat($0) / 255 } ?? [] }
  var duration: TimeInterval { Double(durationMs) / 1000 }

  func apply(to request: inout URLRequest) {
    request.setValue(String(durationMs), forHTTPHeaderField: "X-Corona-Audio-Duration-Ms")
    if let waveform {
      request.setValue(waveform.base64EncodedString(), forHTTPHeaderField: "X-Corona-Audio-Waveform")
    }
  }
}

// Photos may remove its file when the transfer returns. Files may change in
// place. Keep a private, bounded snapshot until the preview and upload finish.
final class AttachmentFile: Sendable {
  static let limit = 64 * 1024 * 1024
  let url: URL
  let size: Int
  let voice: Bool
  let preview: AudioPreview?
  var name: String { url.lastPathComponent }
  private let folder: URL

  private init(
    name: String, size: Int, voice: Bool = false, preview: AudioPreview? = nil, write: (URL) throws -> Void
  ) throws {
    try Task.checkCancellation()
    guard (0...Self.limit).contains(size) else { throw AppIssue("Choose a file up to 64 MB.") }
    guard !["", ".", "..", "/"].contains(name), !name.contains("/"), name.unicodeScalars.count <= 200 else {
      throw AppIssue("Give the file a name up to 200 characters.")
    }
    let files = FileManager.default
    let directory = files.temporaryDirectory.appendingPathComponent(
      "Corona-Upload-" + UUID().uuidString, isDirectory: true)
    let target = directory.appendingPathComponent(name)
    try files.createDirectory(at: directory, withIntermediateDirectories: false)
    do {
      try write(target)
      try Task.checkCancellation()
      #if os(iOS)
        try files.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
      #endif
    } catch {
      try? files.removeItem(at: directory)
      throw error
    }
    folder = directory
    url = target
    self.size = size
    self.voice = voice
    self.preview = preview
  }

  convenience init(source: URL, voice: Bool = false, preview: AudioPreview? = nil) throws {
    let invalid = AppIssue("Couldn’t open this file. Choose another.")
    guard source.isFileURL else { throw invalid }
    // Providers can hand us a URL whose size was cached before coordination.
    var fresh = source
    fresh.removeAllCachedResourceValues()
    let info = try fresh.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey])
    guard info.isRegularFile == true, info.isSymbolicLink != true, let size = info.fileSize else { throw invalid }
    try self.init(name: voice ? "voice.m4a" : source.lastPathComponent, size: size, voice: voice, preview: preview) {
      target in
      let input = try FileHandle(forReadingFrom: source)
      defer { try? input.close() }
      guard FileManager.default.createFile(atPath: target.path, contents: nil) else { throw invalid }
      let output = try FileHandle(forWritingTo: target)
      defer { try? output.close() }
      var remaining = size
      while remaining > 0 {
        try Task.checkCancellation()
        guard let block = try input.read(upToCount: min(remaining, 256 * 1024)), !block.isEmpty else { throw invalid }
        try output.write(contentsOf: block)
        remaining -= block.count
      }
      guard (try input.read(upToCount: 1))?.isEmpty != false else { throw invalid }
    }
  }

  convenience init(photo: Data) throws {
    try self.init(name: "IMG_\(Int(Date().timeIntervalSince1970)).jpg", size: photo.count) { url in
      try photo.write(to: url)
    }
  }

  static func document(_ url: URL) async throws -> AttachmentFile {
    try Task.checkCancellation()
    let scope = url.startAccessingSecurityScopedResource()
    defer { if scope { url.stopAccessingSecurityScopedResource() } }
    // Skip coordination of an oversized cloud document when metadata is
    // already available. Validate the coordinated snapshot again below.
    var fresh = url
    fresh.removeAllCachedResourceValues()
    if let size = try? fresh.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > limit {
      throw AppIssue("Choose a file up to 64 MB.")
    }
    var error: NSError?
    var copy: Result<AttachmentFile, Error>?
    NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &error) { source in
      copy = Result { try AttachmentFile(source: source) }
    }
    if let error { throw error }
    guard let copy else { throw AppIssue("Couldn’t open this file. Choose another.") }
    return try copy.get()
  }

  deinit { try? FileManager.default.removeItem(at: folder) }
}

// MARK: - API responses

struct Health: Decodable {
  let name, version: String
  let localTest: String?
  let needsSetup, setupCodeRequired, demo: Bool
}
struct Member: Codable, Identifiable, Hashable {
  let id: Int
  let name, handle: String
}
struct Session: Codable {
  let origin, token: String
  let user: Member
}
struct SessionInfo: Decodable {
  let user: Member
  let token: String
}
struct Me: Decodable {
  let user: Member
  let spaces: [Space]
}
struct Space: Codable, Identifiable, Hashable {
  let id, owner, color, count: Int
  var unread: Int
  let peer, paused, pausedByMe: Int?
  let name, about: String
}
struct Room: Decodable, Identifiable {
  let id, latest: Int
  var unread: Int
  let name: String
}
struct SharedFile: Decodable, Identifiable, Equatable {
  let id, user, size: Int
  let name, mime: String
  var voice: Bool?
  var durationMs: Int?
  var waveform: String?
  var audioPreview: AudioPreview? { AudioPreview(milliseconds: durationMs, base64: waveform) }
  var image: Bool { ["image/jpeg", "image/png", "image/webp", "image/gif"].contains(mime) }
  var audio: Bool {
    let suffix = (name as NSString).pathExtension.lowercased()
    if mime.hasPrefix("video/") {
      return (mime == "video/mp4" && suffix == "m4a") || (mime == "video/webm" && suffix == "weba")
    }
    return mime.hasPrefix("audio/")
      || ["mp3", "wav", "m4a", "aac", "ogg", "oga", "opus", "weba", "flac"].contains(suffix)
  }
  var video: Bool {
    guard !audio, !image else { return false }
    if mime.hasPrefix("video/") { return true }
    let suffix = (name as NSString).pathExtension.lowercased()
    return mime == "application/octet-stream" && ["mp4", "mov", "m4v", "webm"].contains(suffix)
  }
  var bytes: String { ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file) }
}
struct Gathering: Decodable, Identifiable {
  let id, user: Int
  let room: Int?
  let title, location, details: String
  let start, end: Double
  var date: Date { Date(timeIntervalSince1970: start / 1000) }
  var finish: Date { Date(timeIntervalSince1970: end / 1000) }
}
struct RSVP: Decodable {
  let event, user: Int
  let status: String
}
struct SpaceContents: Decodable {
  var space: Space
  let members: [Member]
  var rooms: [Room]
  let files: [SharedFile]
  let events: [Gathering]
  let responses: [RSVP]
}
struct Reaction: Decodable {
  let emoji: String
  let user: Int
}
struct Post: Decodable, Identifiable {
  let id, user: Int
  let name, text: String
  let created: Double
  let edited: Double?
  let file, event, reply: Int?
  var replyText, replyName: String?
  let reactions: [Reaction]
  var source: String?
  var client: String?

  func editable(by member: Int, paused: Bool) -> Bool {
    !paused && user == member && source == nil && !text.isEmpty
  }

  func removable(by member: Int, owner: Bool) -> Bool {
    user == member || owner
  }
}

struct Page: Decodable {
  let messages: [Post]
  let more: Bool
}
struct NewID: Decodable { let id: Int }
struct InvitationPreview {
  let code: String
  let spaceID: Int
}

enum MessageTarget: Equatable {
  case searchResult(Int)
  case quote(Int)

  var id: Int {
    switch self {
    case .searchResult(let id), .quote(let id): return id
    }
  }
}

struct Ticket: Decodable { let invite: String }
struct Problem: Decodable { let error: String }
struct Change: Decodable {
  let kind: String
  let endedInvite: String?
  let space, room, actor, id: Int?
  let reaction: Bool?
}

// MARK: - Session storage

enum Credential {
  #if DEBUG && targetEnvironment(simulator)
    static let fixture = CommandLine.arguments.contains("--local-fixture")
  #else
    static let fixture = false
  #endif
  static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "org.pstpn.corona.session",
    kSecAttrAccount as String: fixture ? "test" : "current",
  ]
  static func get() -> Session? {
    if fixture && !CommandLine.arguments.contains("--resume-fixture") { clear() }
    var q = query
    q[kSecReturnData as String] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &item) == errSecSuccess, let saved = item as? Data
    else { return nil }
    return try? JSONDecoder().decode(Session.self, from: saved)
  }
  static func clear() { SecItemDelete(query as CFDictionary) }
  static func put(_ session: Session) throws {
    clear()
    var q = query
    q[kSecValueData as String] = try JSONEncoder().encode(session)
    q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else {
      throw AppIssue(localCopy("Could not save your session in Keychain."))
    }
  }
}

// MARK: - Pinned local connections and HTTP requests

final class RedirectGuard: NSObject, URLSessionTaskDelegate {
  let identity: String
  init(_ identity: String) { self.identity = identity }
  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard identity.hasPrefix("corona://") else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    let endpoint = challenge.protectionSpace
    guard endpoint.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let trust = endpoint.serverTrust, let expected = URLComponents(string: identity),
      endpoint.host == expected.host, endpoint.port == expected.port,
      let anchor = Service.anchor(expected),
      SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, endpoint.host as CFString))
        == errSecSuccess,
      SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
      SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
      SecTrustEvaluateWithError(trust, nil)
    else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    completionHandler(.useCredential, URLCredential(trust: trust))
  }
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
struct Service {
  let origin: String
  var token = ""
  static let pools = NSCache<NSString, URLSession>()
  static let networkLock = NSLock()
  var network: URLSession {
    Self.networkLock.lock()
    defer { Self.networkLock.unlock() }
    let key = origin as NSString
    if let instance = Self.pools.object(forKey: key) { return instance }
    let config = URLSessionConfiguration.ephemeral
    config.httpShouldSetCookies = false
    config.timeoutIntervalForRequest = 45
    config.timeoutIntervalForResource = 3600
    let session = URLSession(
      configuration: config, delegate: RedirectGuard(origin), delegateQueue: nil)
    Self.pools.countLimit = 6
    Self.pools.setObject(session, forKey: key)
    return session
  }
  static func anchor(_ parts: URLComponents) -> SecCertificate? {
    var encoded = String(parts.path.dropFirst()).replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    guard encoded.count < 3000 else { return nil }
    while !encoded.count.isMultiple(of: 4) { encoded += "=" }
    guard let data = Data(base64Encoded: encoded) else { return nil }
    return SecCertificateCreateWithData(nil, data as CFData)
  }
  var nearby: Bool { origin.hasPrefix("corona://") }
  var endpoint: String {
    guard nearby, var url = URLComponents(string: origin) else { return origin }
    url.path = ""
    url.scheme = "https"
    return url.string ?? ""
  }
  var invitationBase: String { nearby ? origin : origin + "/join" }
  static func address(_ raw: String) throws -> (String, String) {
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard var url = URLComponents(string: value.contains("://") ? value : "https://" + value),
      let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
      url.scheme == "https" || url.scheme == "corona"
        || (url.scheme == "http" && ["127.0.0.1", "localhost", "[::1]"].contains(host))
    else { throw AppIssue(localCopy("Use an HTTPS server address or a local test server.")) }
    let invite = url.fragment ?? ""
    if url.scheme == "corona" {
      let parts = host.split(separator: ".").compactMap { UInt8($0) }
      guard parts.count == 4, host == parts.map({ String($0) }).joined(separator: "."),
        parts[0] == 10 || parts[0] == 127 || parts[0] == 172 && (16...31).contains(parts[1])
          || parts[0] == 192 && parts[1] == 168,
        let port = url.port, (1...65535).contains(port), anchor(url) != nil
      else { throw AppIssue(localCopy("Check the pairing code. Copy the entire code from the host.")) }
    } else {
      url.path = ""
    }
    url.query = nil
    url.fragment = nil
    guard let origin = url.string else { throw AppIssue(localCopy("Check the server address.")) }
    return (origin, invite)
  }
  func previewInvitation(_ code: String) async throws -> InvitationPreview? {
    guard !code.isEmpty else { return nil }
    do {
      let space: NewID = try await fetch("/preview", "POST", ["invite": code])
      return InvitationPreview(code: code, spaceID: space.id)
    } catch let issue as AppIssue where issue.status == 404 {
      // A consumed link can still identify the server for returning members.
      return nil
    }
  }

  func request(_ path: String, _ method: String = "GET") throws -> URLRequest {
    guard let url = URL(string: endpoint + "/api/v1" + path) else {
      throw AppIssue(localCopy("Invalid address."))
    }
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.setValue("native", forHTTPHeaderField: "X-Corona-Client")
    if !token.isEmpty { req.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    return req
  }
  func raw(_ path: String, _ method: String = "GET", json: [String: Any]? = nil, bytes: Data? = nil)
    async throws -> Data
  {
    var req = try request(path, method)
    if let json {
      if path.hasSuffix("/call"), let action = json["action"] as? String {
        if action == "poll" { req.timeoutInterval = 18 }
        if action == "signal" { req.timeoutInterval = 7 }
      }
      req.httpBody = try JSONSerialization.data(withJSONObject: json)
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    if let bytes {
      req.httpBody = bytes
      req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
      req.timeoutInterval = 180
    }
    let (data, res) = try await network.data(for: req)
    return try checked(data, response: res)
  }
  func recording(_ file: SharedFile, in space: Int) async throws -> Data {
    guard file.audio, (1...AttachmentFile.limit).contains(file.size), space > 0, file.id > 0
    else { throw URLError(.badServerResponse) }
    let data = try await raw("/spaces/\(space)/files/\(file.id)?preview=1")
    try Task.checkCancellation()
    guard data.count == file.size else { throw URLError(.badServerResponse) }
    return data
  }
  func upload(_ path: String, from file: URL, preview: AudioPreview? = nil) async throws {
    var req = try request(path, "POST")
    req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    preview?.apply(to: &req)
    req.timeoutInterval = 180
    let (data, res) = try await network.upload(for: req, fromFile: file)
    _ = try checked(data, response: res)
  }
  private func checked(_ data: Data, response res: URLResponse) throws -> Data {
    guard let http = res as? HTTPURLResponse else { throw AppIssue(localCopy("Invalid response.")) }
    if !(200...299).contains(http.statusCode) {
      if http.statusCode == 401 && !token.isEmpty { throw URLError(.userAuthenticationRequired) }
      throw AppIssue(
        (try? JSONDecoder().decode(Problem.self, from: data))?.error
          ?? localCopy("The server could not complete this request."), status: http.statusCode)
    }
    return data
  }
  func fetch<T: Decodable>(_ path: String, _ method: String = "GET", _ json: [String: Any]? = nil)
    async throws -> T
  {
    try JSONDecoder().decode(T.self, from: try await raw(path, method, json: json))
  }
  func send(_ path: String, _ json: [String: Any] = [:], method: String = "POST") async throws {
    _ = try await raw(path, method, json: json)
  }
}
