import AppKit
import Foundation

// Exercised only by the local launcher check with an isolated data directory.
extension Host {
  private func capture(_ name: String, in path: String) async throws {
    try await Task.sleep(for: .milliseconds(850))
    guard let view = NSApplication.shared.windows.first(where: { $0.title == "Corona" })?.contentView,
      let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)
    else { throw LocalIssue("Missing launcher window") }
    view.cacheDisplay(in: view.bounds, to: rep)
    try rep.representation(using: .png, properties: [:])?.write(
      to: URL(fileURLWithPath: path + "/" + name + ".png"))
  }

  private func verifyEscape(_ invitation: String, in path: String) async throws {
    guard showLabel else { throw LocalIssue("Invitation was not masked") }
    connect(to: nil) {
      try await Task.sleep(for: .seconds(5))
      throw URLError(.timedOut)
    }
    try await capture("joining", in: path)
    guard let request = connectionTask,
      let window = NSApplication.shared.windows.first(where: { $0.title == "Corona" }),
      let escape = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, characters: "\u{1B}", charactersIgnoringModifiers: "\u{1B}",
        isARepeat: false, keyCode: 53),
      window.performKeyEquivalent(with: escape)
    else { throw LocalIssue("Escape did not reach the pending connection") }
    await request.value
    guard request.isCancelled, pane == .join, launch == nil, !failure, input == invitation,
      message == "Connection cancelled."
    else { throw LocalIssue("Escape did not preserve the invitation") }
  }

  private func verifySwitching(to server: RecentMac, in path: String) async throws {
    let original = guestURL
    let slow = RecentMac(id: "slow", name: "Weekend club")
    // Let an obsolete request succeed after a real reconnect has been selected.
    var pending: CheckedContinuation<Void, Never>?
    connect(to: slow) {
      await withCheckedContinuation { pending = $0 }
      return ["url": "http://127.0.0.1:1/"]
    }
    try await capture("connecting", in: path)
    guard let pending, let first = connectionTask, launch?.status.contains(slow.name) == true else {
      throw LocalIssue("Missing pending connection")
    }
    join(saved: server)
    let second = connectionTask
    join(saved: server)
    guard first.isCancelled, let second, second == connectionTask, launch == .connection(server) else {
      pending.resume()
      throw LocalIssue("Changing servers did not replace exactly one request")
    }
    await second.value
    pending.resume()
    await first.value
    guard guestURL == original, !failure, launch == nil, connectionTask == nil else {
      throw LocalIssue("Old connection replaced the chosen server")
    }

    connect(to: server) {
      self.start(demo: true)
      throw URLError(.timedOut)
    }
    await connectionTask?.value
    guard !failure, retryServer == nil, message == "Demo closes when you quit.", guestURL == original else {
      throw LocalIssue("Old failure replaced the demo")
    }
    connect(to: server) {
      throw LocalIssue("Can’t reach the host. Check the same Wi-Fi and whether your VPN allows local connections.")
    }
    await connectionTask?.value
    guard failure, let retryServer, retryServer == server, launch == nil else {
      throw LocalIssue("Missing retry destination")
    }
    try await capture("retry", in: path)
    join(saved: retryServer)
    await connectionTask?.value
    guard !failure, self.retryServer == nil, guestURL == original, launch == nil else {
      throw LocalIssue("Retry failed")
    }
  }

  func verify() async {
    let path = ProcessInfo.processInfo.environment["CORONA_TEST_DIR"]!
    do {
      for screen in HostPane.allCases {
        pane = screen
        if screen == .share { await prepareArchive() }
        try await capture(screen.rawValue, in: path)
      }
      pane = .home
      start(openAfterLaunch: false)
      start(route: "/integrations")
      guard launch == .workspace("/integrations") else { throw LocalIssue("Lost local route during startup") }
      show(.join)
      for _ in 0..<120 {
        if online { break }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      guard online, launch == nil, pane == .join else { throw URLError(.cannotConnectToHost) }
      let network = URLSession(configuration: .ephemeral)
      let (response, _) = try await network.data(
        from: URL(string: workspaceURL + "/api/v1/status")!)
      guard String(decoding: response, as: UTF8.self).contains("Corona") else {
        throw URLError(.badServerResponse)
      }
      start(demo: true)
      cancelLaunch()
      for _ in 0..<120 {
        if demoReady { break }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      guard demoReady, launch == nil, message.isEmpty else { throw URLError(.cannotConnectToHost) }
      startNetwork()
      show(.join)
      for _ in 0..<20 {
        if !changingNetwork { break }
        try await Task.sleep(for: .milliseconds(10))
      }
      guard !changingNetwork, !wifiActive, !failure, pane == .join else {
        throw LocalIssue("Sharing interrupted the newer action")
      }
      let (demo, _) = try await network.data(
        from: URL(string: demoURL + "/api/v1/status")!)
      guard String(decoding: demo, as: UTF8.self).contains("\"demo\":true") else {
        throw URLError(.badServerResponse)
      }
      func request(_ origin: String, _ route: String, _ data: [String: String]? = nil) async throws
        -> [String: Any]
      {
        var req = URLRequest(url: URL(string: origin + "/api/v1/" + route)!)
        if let data {
          req.httpMethod = "POST"
          req.setValue("application/json", forHTTPHeaderField: "Content-Type")
          req.httpBody = try JSONSerialization.data(withJSONObject: data)
        }
        let (bytes, status) = try await network.data(for: req)
        guard (status as? HTTPURLResponse)?.statusCode == 200,
          let result = try JSONSerialization.jsonObject(with: bytes) as? [String: Any]
        else { throw URLError(.badServerResponse) }
        return result
      }
      _ = try await request(demoURL, "demo", [:])
      let owner = try await request(demoURL, "me")
      let invite = try await request(demoURL, "spaces/1/invites", [:])
      guard let prefix = owner["nearby"] as? String, let ticket = invite["invite"] as? String else {
        throw URLError(.badServerResponse)
      }
      guard let compact = invite["mac"] as? String else {
        throw LocalIssue("Missing compact invite")
      }
      let file = URL(fileURLWithPath: path + "/sample.corona")
      try compact.write(to: file, atomically: true, encoding: .utf8)
      accept(file)
      guard input == compact else { throw LocalIssue("File read failed") }
      accept(URL(string: compact)!)
      guard input == compact else { throw LocalIssue("URL did not reach Join") }
      join()
      guard let cancelled = connectionTask, launch == .connection(nil) else { throw LocalIssue("Join did not start") }
      cancelLaunch()
      await cancelled.value
      guard cancelled.isCancelled, input == compact, pane == .join, !failure, guestURL.isEmpty, launch == nil else {
        throw LocalIssue("Cancellation lost the invitation or opened a window")
      }
      try await verifyEscape(compact, in: path)
      let old = try await endpoint("connect", body: ["code": prefix + "#" + ticket])
      guard (old["url"] as? String)?.hasSuffix("/join#" + ticket) == true else {
        throw LocalIssue("Legacy invite failed")
      }
      join()
      for _ in 0..<120 {
        if !guestURL.isEmpty { break }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      guard !guestURL.isEmpty else { throw LocalIssue("Couldn’t open guest view. " + message) }
      _ = try await request(
        guestURL, "register",
        [
          "name": "Private test", "handle": "guest", "password": UUID().uuidString,
          "invite": ticket,
        ])
      let lookup = try await request(guestURL, "spaces/1/search", ["query": "moonrise"])
      guard let hits = lookup["results"] as? [[String: Any]], !hits.isEmpty else {
        throw URLError(.badServerResponse)
      }
      _ = try await request(guestURL, "me")
      refreshRecents()
      guard let remembered = recent.first else { throw LocalIssue("Missing recent host") }
      try await verifySwitching(to: remembered, in: path)
      let repeated = try await endpoint("connect", body: ["id": remembered.id])
      guard (repeated["url"] as? String) == guestURL + "/" else {
        throw LocalIssue("Wrong returning guest")
      }
      _ = try await request(guestURL, "logout", [:])
      _ = try await endpoint("forget", body: ["id": remembered.id])
      let status = try await endpoint("sharing", body: ["action": "status"])
      guard status["active"] as? String == "" else {
        throw LocalIssue("Unexpected network exposure")
      }
      guard let package else { throw CocoaError(.fileReadNoSuchFile) }
      try package.save(to: URL(fileURLWithPath: path + "/Share.zip"))
      quit()
      try archive(URL(fileURLWithPath: path + "/backup.zip"))
      print(
        "Host, both invitation formats, link and file handlers, cancel, switch, retry, search, backup and export passed"
      )
      exit(0)
    } catch {
      quit()
      print("Host check:", (error as? LocalIssue)?.text ?? error.localizedDescription)
      exit(1)
    }
  }
}
