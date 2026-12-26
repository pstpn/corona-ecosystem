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
  let replyText, replyName: String?
  let reactions: [Reaction]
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
  let space, room, actor: Int?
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
