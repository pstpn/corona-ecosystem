import AppKit
import Foundation

// Exercised only by the local launcher check with an isolated data directory.
extension Host {
  func verify() async {
    let path = ProcessInfo.processInfo.environment["CORONA_TEST_DIR"]!
    do {
      for screen in HostPane.allCases {
        pane = screen
        let name = screen.rawValue
        if screen == .share { await prepareArchive() }
        try await Task.sleep(nanoseconds: 850_000_000)
        if let view = NSApplication.shared.windows.first(where: { $0.title == "Corona" })?
          .contentView,
          let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)
        {
          view.cacheDisplay(in: view.bounds, to: rep)
          try rep.representation(using: .png, properties: [:])?.write(
            to: URL(fileURLWithPath: path + "/" + name + ".png"))
        }
      }
      pane = .home
      start(openAfterLaunch: false)
      for _ in 0..<120 {
        if online { break }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      guard online else { throw URLError(.cannotConnectToHost) }
      let (response, _) = try await URLSession.shared.data(
        from: URL(string: workspaceURL + "/api/v1/status")!)
      guard String(decoding: response, as: UTF8.self).contains("Corona") else {
        throw URLError(.badServerResponse)
      }
      start(demo: true, openAfterLaunch: false)
      for _ in 0..<120 {
        if demoReady { break }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      guard demoReady else { throw URLError(.cannotConnectToHost) }
      let (demo, _) = try await URLSession.shared.data(
        from: URL(string: demoURL + "/api/v1/status")!)
      guard String(decoding: demo, as: UTF8.self).contains("\"demo\":true") else {
        throw URLError(.badServerResponse)
      }
      let network = URLSession(configuration: .ephemeral)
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
        "Host, both invitation formats, link and file handlers, reconnect, search, backup and app-only export passed"
      )
      exit(0)
    } catch {
      quit()
      print("Host check:", error.localizedDescription)
      exit(1)
    }
  }
}
