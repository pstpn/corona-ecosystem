import Foundation
import Security
import SwiftUI

struct AppIssue: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = localCopy(text) }
}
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
  let id, owner, color, count, unread: Int
  let peer, paused, pausedByMe: Int?
  let name, about: String
}
struct Room: Decodable, Identifiable {
  let id, unread, latest: Int
  let name: String
}
struct SharedFile: Decodable, Identifiable {
  let id, user, size: Int
  let name, mime: String
  var image: Bool { ["image/jpeg", "image/png", "image/webp", "image/gif"].contains(mime) }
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
  let space: Space
  let members: [Member]
  let rooms: [Room]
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
  let file, event: Int?
  let replyText, replyName: String?
  let reactions: [Reaction]
}
struct Page: Decodable {
  let messages: [Post]
  let more: Bool
}
struct NewID: Decodable { let id: Int }
struct Ticket: Decodable { let invite: String }
struct Problem: Decodable { let error: String }
struct Change: Decodable {
  let kind: String
  let space, room: Int?
}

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
    if fixture { clear() }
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
      req.httpBody = try JSONSerialization.data(withJSONObject: json)
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    if let bytes {
      req.httpBody = bytes
      req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
      req.timeoutInterval = 180
    }
    let (data, res) = try await network.data(for: req)
    guard let http = res as? HTTPURLResponse else { throw AppIssue(localCopy("Invalid response.")) }
    if !(200...299).contains(http.statusCode) {
      if http.statusCode == 401 && !token.isEmpty { throw URLError(.userAuthenticationRequired) }
      throw AppIssue(
        (try? JSONDecoder().decode(Problem.self, from: data))?.error
          ?? localCopy("The server could not complete this request."))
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

@MainActor final class Hub: ObservableObject {
  @Published var session = Credential.get()
  @Published var groups: [Space] = []
  @Published var group: SpaceContents?
  @Published var room = 0
  @Published var messages: [Post] = []
  @Published var calls: [LiveRoom] = []
  @Published var call: CallDestination?
  @Published var find = false
  @Published var locate: Int?
  @Published var earlier = false
  @Published var tab = 0
  @Published var error: String?
  @Published var online = true
  @Published var sheet: Sheet?
  @Published var reply: Post?
  @Published var shareURL: URL?
  @Published var busy = false
  var revision = 0
  var chatRevision = 0
  private var lastGroupSync = Date.distantPast
  var needsGroupSync: Bool { !online || group == nil || Date().timeIntervalSince(lastGroupSync) > 30 }
  var api: Service { Service(origin: session?.origin ?? "", token: session?.token ?? "") }
  var base: String { "/spaces/\(group?.space.id ?? 0)" }
  var channel: String { "\(base)/rooms/\(room)" }
  var me: Int { session?.user.id ?? 0 }
  var owner: Bool { group?.space.owner == me }
  var direct: Bool { (group?.space.peer ?? 0) > 0 }
  var paused: Bool { group?.space.paused == 1 }
  var person: Member? { session?.user }
  var current: Room? { group?.rooms.first { $0.id == room } }
  var key: String { "selected-\(api.origin)-\(me)" }

  func report(_ e: Error) {
    if e is CancellationError || (e as? URLError)?.code == .cancelled { return }
    if (e as? URLError)?.code == .userAuthenticationRequired {
      forget()
      error = localCopy("Sign in again to continue.")
      return
    }
    error = e.localizedDescription
  }
  func run(_ body: @escaping @MainActor () async throws -> Void) {
    Task { do { try await body() } catch { report(error) } }
  }
  func signIn(_ origin: String, path: String, fields: [String: String]) async throws {
    let access: SessionInfo = try await Service(origin: origin).fetch(path, "POST", fields)
    let saved = Session(origin: origin, token: access.token, user: access.user)
    try Credential.put(saved)
    session = saved
  }
  func forget() {
    revision += 1
    chatRevision += 1
    Credential.clear()
    group = nil
    groups = []
    messages = []
    room = 0
    tab = 0
    reply = nil
    sheet = nil
    online = true
    session = nil
    calls = []
    call = nil
    find = false
    locate = nil
  }
  func logout() {
    let client = api
    forget()
    Task { try? await client.send("/logout") }
  }
  func reload(_ selected: Int? = nil) async throws {
    revision += 1
    let ticket = revision
    let result: Me = try await api.fetch("/me")
    guard revision == ticket, session != nil else { return }
    groups = result.spaces
    let preferred = selected ?? group?.space.id ?? UserDefaults.standard.integer(forKey: key)
    guard let target = groups.first(where: { $0.id == preferred }) ?? groups.first else {
      group = nil
      calls = []
      call = nil
      find = false
      room = 0
      messages = []
      tab = 0
      sheet = nil
      return
    }
    let snapshot: SpaceContents = try await api.fetch("/spaces/\(target.id)")
    guard revision == ticket else { return }
    if group?.space.id != target.id {
      messages = []
      room = 0
      reply = nil
      earlier = false
      sheet = nil
    }
    group = snapshot
    lastGroupSync = Date()
    if paused { call = nil }
    async let callsUpdated: Void = getCalls()
    UserDefaults.standard.set(target.id, forKey: key)
    if !snapshot.rooms.contains(where: { $0.id == room }) { room = snapshot.rooms.first?.id ?? 0 }
    if tab == 1 { try await refreshChat() }
    await callsUpdated
  }
  func openDirect(_ uid: Int) async throws {
    let target: NewID = try await api.fetch(base + "/direct", "POST", ["user": uid])
    sheet = nil
    try await reload(target.id)
    if let room = group?.rooms.first, group?.space.id == target.id { showRoom(room.id) }
  }
  func showRoom(_ id: Int) {
    if room != id {
      messages = []
      earlier = false
      reply = nil
    }
    room = id
    if tab == 1 {
      run { try await self.refreshChat() }
    } else {
      tab = 1
    }
  }
  func refreshChat(older: Bool = false, incremental: Bool = false) async throws {
    if room == 0 { return }
    chatRevision += 1
    let ticket = chatRevision
    let endpoint = channel
    var suffix = ""
    if older, let first = messages.first { suffix = "?before=\(first.id)" }
    if incremental, let last = messages.last { suffix = "?after=\(last.id)" }
    let page: Page = try await api.fetch(endpoint + "/messages" + suffix)
    guard endpoint == channel, chatRevision == ticket else { return }
    if older {
      messages = page.messages + messages
      earlier = page.more
    } else if incremental && !suffix.isEmpty {
      let existing = Set(messages.map(\.id))
      messages.append(contentsOf: page.messages.filter { !existing.contains($0.id) })
      if page.more { try await refreshChat(incremental: true) }
    } else if page.more, let first = page.messages.first,
      messages.contains(where: { $0.id == first.id })
    {
      messages = messages.prefix(while: { $0.id < first.id }) + page.messages
    } else {
      messages = page.messages
      earlier = page.more
    }
  }

  func readThrough(_ id: Int, in roomID: Int) async {
    guard tab == 1, room == roomID, id == messages.last?.id else { return }
    try? await api.send(channel + "/read", ["last": id])
  }
  func stream() async {
    guard session != nil else { return }
    let client = api
    var backoff: Double = 2
    while !Task.isCancelled && session?.token == client.token {
      do {
        try await reload()
        var req = try client.request("/watch")
        req.timeoutInterval = 70
        let (bytes, response) = try await client.network.bytes(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
          throw AppIssue(localCopy("Server not available."))
        }
        online = true
        backoff = 2
        for try await line in bytes.lines {
          if Task.isCancelled || session?.token != client.token { return }
          guard line.hasPrefix("data: "), let data = String(line.dropFirst(6)).data(using: .utf8),
            let event = try? JSONDecoder().decode(Change.self, from: data)
          else { continue }
          if event.kind == "ready" { continue }
          if event.kind == "call" {
            await getCalls()
            continue
          }
          if event.kind == "message" && tab == 1 && event.space == group?.space.id
            && event.room == room
          {
            try await refreshChat(incremental: true)
          } else {
            try await reload()
          }
        }
      } catch {
        if Task.isCancelled { return }
        if (error as? URLError)?.code == .userAuthenticationRequired {
          report(error)
          return
        }
        online = false
      }
      try? await Task.sleep(for: .seconds(backoff))
      backoff = min(backoff * 1.7, 25)
    }
  }
  func upload(_ url: URL, to roomID: Int) async throws {
    let scope = url.startAccessingSecurityScopedResource()
    defer { if scope { url.stopAccessingSecurityScopedResource() } }
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size <= 67_108_864 else { throw AppIssue(localCopy("Choose a file up to 64 MB.")) }
    let name =
      url.lastPathComponent.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
    let path = base + "/files?name=" + name + "&room=\(roomID)"
    let data = try await Task.detached { try Data(contentsOf: url, options: .mappedIfSafe) }.value
    _ = try await api.raw(path, "POST", bytes: data)
    try await reload()
  }
  func download(_ path: String, name: String) async throws {
    let req = try api.request(path)
    let (source, response) = try await api.network.download(for: req)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw AppIssue(localCopy("Could not download this item."))
    }
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(
      UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let safe = URL(fileURLWithPath: name).lastPathComponent
    guard !["", ".", "..", "/"].contains(safe) else { throw AppIssue("Check the file name.") }
    let target = folder.appendingPathComponent(safe)
    try FileManager.default.moveItem(at: source, to: target)
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.complete], ofItemAtPath: target.path)
    sheet = .share(target)
  }
}
