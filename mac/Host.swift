import AppKit
import CoreTransferable
import Darwin
import Foundation
import SwiftUI
import SystemConfiguration
import UniformTypeIdentifiers

extension Color {
  static let coronaViolet = Color(red: 0.737, green: 0.604, blue: 1)
  static let coal = Color(red: 0.051, green: 0.047, blue: 0.067)
  static let quiet = Color(red: 0.741, green: 0.729, blue: 0.792)
}

// Share only the packaged application. No data directory or invitation is
// a possible representation of this item.
struct AppArchive: Transferable {
  let url: URL
  let size: String
  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .zip) { archive in
      SentTransferredFile(archive.url)
    }.suggestedFileName("Corona-Mac.zip")
  }
  static func make(from bundle: URL, in directory: URL) throws -> AppArchive {
    let url = directory.appendingPathComponent("Corona-Mac.zip")
    try FileManager.default.createDirectory(
      at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
    task.arguments = ["-c", "-k", "--keepParent", "--norsrc", bundle.path, url.path]
    try task.run()
    task.waitUntilExit()
    guard task.terminationStatus == 0,
      let bytes = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, bytes > 0
    else {
      throw CocoaError(.fileWriteUnknown)
    }
    return AppArchive(
      url: url, size: ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
  }
  func save(to destination: URL) throws {
    try Data(contentsOf: url, options: .mappedIfSafe).write(to: destination, options: .atomic)
  }
}

struct LocalIssue: Error {
  let text: String
  init(_ text: String) { self.text = text }
}
struct RecentMac: Codable, Identifiable, Equatable {
  let id: String
  let name: String
}

func wiFiDevice() -> String {
  let interfaces = SCNetworkInterfaceCopyAll() as? [SCNetworkInterface] ?? []
  for item in interfaces {
    if SCNetworkInterfaceGetInterfaceType(item) as String? == kSCNetworkInterfaceTypeIEEE80211
      as String,
      let name = SCNetworkInterfaceGetBSDName(item) as String?
    {
      return name
    }
  }
  return ""
}

@MainActor final class Host: ObservableObject {
  static let shared = Host()
  let verification =
    CommandLine.arguments.contains("--verify")
    && ProcessInfo.processInfo.environment["CORONA_TEST_DIR"] != nil
  @Published var pane = 0
  var data: URL {
    if verification {
      return URL(fileURLWithPath: ProcessInfo.processInfo.environment["CORONA_TEST_DIR"]!)
        .appendingPathComponent("Server", isDirectory: true)
    }
    return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("Corona/Server", isDirectory: true)
  }
  @Published var online = false
  @Published var starting = false
  @Published var demoReady = false
  @Published var message = ""
  @Published var failure = false
  private var workspace: Process?
  private var sample: Process?
  @Published var connecting = false
  @Published var code = ""
  @Published var showLabel = false
  @Published var shareStatus = ""
  @Published var package: AppArchive?
  @Published var packing = false
  private let shareDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(
    "Corona-" + UUID().uuidString, isDirectory: true)
  func prepareArchive() async {
    guard package == nil, !packing else { return }
    packing = true
    shareStatus = ""
    defer { packing = false }
    let bundle = Bundle.main.bundleURL
    let directory = shareDirectory
    do {
      package = try await Task.detached(priority: .userInitiated) {
        try AppArchive.make(from: bundle, in: directory)
      }.value
    } catch {
      shareStatus = "Could not prepare the app. " + error.localizedDescription
    }
  }
  func exportApp() {
    guard let package else { return }
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.zip]
    panel.nameFieldStringValue = "Corona-Mac.zip"
    panel.message =
      localCopy("Send the app to another Mac. Accounts, files, invitations and server keys stay here.")
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try package.save(to: url)
      shareStatus = "Saved Corona-Mac.zip."
      NSWorkspace.shared.activateFileViewerSelecting([url])
    } catch { shareStatus = error.localizedDescription }
  }
  private var lastSession = URLSession(configuration: .ephemeral)
  private let control = UUID().uuidString
  private var generation = 0
  private var pendingRoute = ""
  private var monitor: Task<Void, Never>?
  @Published var guestURL = ""
  @Published var lastServer: String = UserDefaults.standard.string(forKey: "lastServer") ?? ""
  func openSavedServer() {
    guard !verification, let parts = URLComponents(string: lastServer),
      parts.scheme == "https", parts.user == nil, parts.password == nil, parts.host != nil,
      parts.query == nil, parts.fragment == nil, parts.path.isEmpty, let url = parts.url
    else { return }
    NSWorkspace.shared.open(url)
  }
  func forgetServer() {
    lastServer = ""
    if !verification { UserDefaults.standard.removeObject(forKey: "lastServer") }
  }
  @Published var recent: [RecentMac] = []
  @Published var wifiActive = false
  @Published var changingNetwork = false
  @Published var activeAddress = ""
  var appVersion: String {
    Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
  }
  @Published var hasAccount = false
  var connections: URL {
    data.deletingLastPathComponent().appendingPathComponent("Connections", isDirectory: true)
  }
  var canInvite: Bool { online && hasAccount }
  var workspaceURL = "http://127.0.0.1:7474"
  var demoURL = ""
  var input: String {
    code.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "\\:", with: ":")
      .replacingOccurrences(of: "\\_", with: "_")
      .replacingOccurrences(of: "\\-", with: "-")
      .replacingOccurrences(of: "\\#", with: "#")
  }
  var inviteLabel: String {
    if input.contains("corona://") || input.utf8.count == 88 { return localCopy("Wi-Fi invitation") }
    if let target = URLComponents(string: input), target.scheme == "https", let name = target.host {
      return name
    }
    if input.hasPrefix("http://") { return localCopy("Local link") }
    return localCopy("Invitation code")
  }
  func refreshRecents() {
    let path = connections.appendingPathComponent("recent.json")
    guard let b = try? Data(contentsOf: path), b.count <= 65536,
      let saved = try? JSONDecoder().decode([RecentMac].self, from: b)
    else {
      if !recent.isEmpty { recent = [] }
      return
    }
    if saved != recent { recent = saved }
  }
  func show(_ next: Int) {
    if connecting {
      generation += 1
      connecting = false
    }
    message = ""
    failure = false
    shareStatus = ""
    if next != 1 {
      code = ""
      showLabel = false
    }
    pane = next
    refreshRecents()
  }
  func changeCode(_ value: String) {
    if connecting {
      generation += 1
      connecting = false
    }
    let text = String(value.prefix(8192))
    showLabel =
      text.count >= 26
      && (text.count - code.count > 10
        || text.range(of: "#[A-Za-z0-9_-]{32}$", options: .regularExpression) != nil
        || (text.hasPrefix("corona://join/") && text.count == 102))
    if let start = text.range(of: "corona://", options: .caseInsensitive),
      start.lowerBound > text.startIndex
    {
      code = String(text[start.lowerBound...].prefix(while: { !$0.isNewline }))
    } else {
      code = text
    }
    failure = false
    message = ""
  }
  func paste() {
    if let value = NSPasteboard.general.string(forType: .string), !value.isEmpty {
      changeCode(value)
    } else {
      say("Copy an invitation first.", failed: true)
    }
  }
  var replaceInvite: Bool {
    failure
      && (message.contains("incomplete") || message.contains("full invite")
        || message.contains("only on the host") || message.contains("new invite")
        || message.contains("full invitation"))
  }
  func chooseFile() {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [
      UTType(exportedAs: "org.pstpn.corona.invitation", conformingTo: .plainText)
    ]
    panel.allowsMultipleSelection = false
    panel.canChooseDirectories = false
    if panel.runModal() == .OK, let url = panel.url { accept(url) }
  }
  func accept(_ url: URL) {
    show(1)
    if url.isFileURL {
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      guard url.pathExtension.lowercased() == "corona",
        let properties = try? url.resourceValues(forKeys: [
          .fileSizeKey, .isRegularFileKey, .isSymbolicLinkKey,
        ]),
        properties.isRegularFile == true, properties.isSymbolicLink != true,
        (properties.fileSize ?? 99999) <= 8192,
        let raw = try? String(contentsOf: url, encoding: .utf8),
        raw.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("corona://")
      else {
        say("Choose a Corona invite file.", failed: true)
        return
      }
      changeCode(raw)
    } else if url.scheme?.lowercased() == "corona" {
      changeCode(url.absoluteString)
    } else {
      say("Choose an invitation from Corona.", failed: true)
    }
  }
  func endpoint(_ route: String, body: [String: String]) async throws -> [String: Any] {
    guard online, let endpoint = URL(string: workspaceURL + "/api/v1/local/" + route),
      endpoint.host == "127.0.0.1"
    else { throw LocalIssue("Open Corona first.") }
    var req = URLRequest(url: endpoint)
    req.httpMethod = "POST"
    req.timeoutInterval = 13
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.setValue("1", forHTTPHeaderField: "X-Corona-Local")
    if route == "sharing" { req.setValue(control, forHTTPHeaderField: "X-Corona-Control") }
    req.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (b, response) = try await lastSession.data(for: req)
    let data = try JSONSerialization.jsonObject(with: b) as? [String: Any]
    if let reason = data?["error"] as? String { throw LocalIssue(reason) }
    guard (response as? HTTPURLResponse)?.statusCode == 200, let data else {
      throw LocalIssue("Try restarting Corona.")
    }
    return data
  }
  func ensureLocal() async throws {
    if online { return }
    if !starting { start(openAfterLaunch: false) }
    for _ in 0..<130 {
      if online { return }
      if !starting { break }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    throw LocalIssue("Quit any other copy of Corona and try again.")
  }
  func join(saved: RecentMac? = nil) {
    if connecting { return }
    let raw = input
    if saved == nil {
      if raw.hasPrefix("https://") {
        guard let dest = URLComponents(string: raw), dest.user == nil, dest.password == nil,
          let domain = dest.host, !domain.isEmpty,
          dest.query == nil, ["", "/", "/join"].contains(dest.path), let url = dest.url
        else {
          say("Paste the full invitation.", failed: true)
          return
        }
        if !verification {
          var origin = dest
          origin.fragment = nil
          origin.path = ""
          if let address = origin.string {
            lastServer = address
            UserDefaults.standard.set(address, forKey: "lastServer")
          }
          NSWorkspace.shared.open(url)
        }
        show(0)
        return
      }
      if raw.hasPrefix("http://") && !raw.contains("corona://") {
        say("That link opens only on the host. Ask for a Wi-Fi invite.", failed: true)
        return
      }
      if !raw.contains("corona://") && raw.utf8.count != 88 {
        say("Ask the host to send the full invite.", failed: true)
        return
      }
    }
    generation += 1
    let current = generation
    connecting = true
    message = ""
    failure = false
    Task {
      do {
        try await ensureLocal()
        guard generation == current else { return }
        let result = try await endpoint(
          "connect", body: saved.map { ["id": $0.id] } ?? ["code": raw])
        guard generation == current else { return }
        guard let address = result["url"] as? String, let target = URL(string: address),
          target.host == "127.0.0.1", target.scheme == "http", let port = target.port
        else { throw LocalIssue("This invitation could not be opened.") }
        guestURL = "http://127.0.0.1:" + String(port)
        connecting = false
        if !verification { NSWorkspace.shared.open(target) }
        show(0)
      } catch {
        if generation == current {
          connecting = false
          say(
            (error as? LocalIssue)?.text ?? "Couldn’t connect. Check Wi-Fi and try again.",
            failed: true)
        }
      }
    }
  }
  func poll() {
    monitor?.cancel()
    monitor = Task { [weak self] in
      while let self, self.online, !Task.isCancelled {
        await self.loadStatus()
        try? await Task.sleep(nanoseconds: 3_000_000_000)
      }
    }
  }
  func loadStatus() async {
    guard online, let url = URL(string: workspaceURL + "/api/v1/status") else { return }
    refreshRecents()
    do {
      let (payload, response) = try await lastSession.data(from: url)
      guard online, !Task.isCancelled, (response as? HTTPURLResponse)?.statusCode == 200,
        let data = try JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return }
      let enabled = data["wifi"] as? Bool ?? false
      let account = !(data["needsSetup"] as? Bool ?? true)
      if !changingNetwork && wifiActive != enabled { wifiActive = enabled }
      if enabled && !changingNetwork {
        let network = try await endpoint("sharing", body: ["action": "status"])
        if !changingNetwork && online && !Task.isCancelled {
          let address = network["active"] as? String ?? ""
          if address != activeAddress { activeAddress = address }
          wifiActive = !address.isEmpty
        }
      }
      if hasAccount != account { hasAccount = account }
    } catch {}
  }
  func startNetwork() {
    guard !changingNetwork && !connecting else { return }
    if wifiActive {
      open("/invite?app=" + appVersion)
      return
    }
    changingNetwork = true
    say("")
    Task {
      defer { changingNetwork = false }
      do {
        try await ensureLocal()
        let state = try await endpoint("sharing", body: ["action": "start"])
        guard let address = state["active"] as? String, !address.isEmpty else {
          throw LocalIssue("Join Wi-Fi and try again.")
        }
        activeAddress = address
        wifiActive = true
        say("")
        open("/invite?app=" + appVersion)
      } catch {
        say(
          (error as? LocalIssue)?.text
            ?? "Couldn’t start the local network. Check Wi-Fi and try again.", failed: true)
      }
    }
  }
  func stopSharing() {
    guard !changingNetwork else { return }
    changingNetwork = true
    Task {
      defer { changingNetwork = false }
      do {
        _ = try await endpoint("sharing", body: ["action": "stop"])
        wifiActive = false
        activeAddress = ""
        say("")
      } catch { say("Couldn’t stop sharing. Quit Corona to disconnect.", failed: true) }
    }
  }
  func forget(_ item: RecentMac) {
    Task {
      do {
        try await ensureLocal()
        _ = try await endpoint("forget", body: ["id": item.id])
        refreshRecents()
      } catch { say("Couldn’t forget this Mac. Try again.", failed: true) }
    }
  }
  func say(_ text: String, failed: Bool = false) {
    failure = failed
    message = text
  }
  func open(_ route: String = "", demo: Bool = false) {
    guard !verification else { return }
    if let url = URL(string: (demo ? demoURL : workspaceURL) + route) {
      NSWorkspace.shared.open(url)
    }
  }
  func start(demo: Bool = false, openAfterLaunch: Bool = true, route: String = "") {
    if !demo && openAfterLaunch { pendingRoute = route }
    if demo && demoReady {
      open(demo: true)
      return
    }
    if !demo && online {
      if openAfterLaunch { open(route) }
      return
    }
    guard (demo ? sample : workspace) == nil else { return }
    guard let tool = Bundle.main.url(forAuxiliaryExecutable: "corona-server") else {
      say("The server executable is missing.", failed: true)
      return
    }
    let task = Process()
    let pipe = Pipe()
    task.executableURL = tool
    let port = demo || verification ? "0" : "7474"
    var args = ["-listen", "127.0.0.1:" + port]
    if demo {
      args.append("-demo")
      if verification { args += ["-nearby", "127.0.0.1:0"] }
    } else {
      args += ["-data", data.path]
      args += ["-connections", connections.path, "-wifi-interface", wiFiDevice()]
      var env = ProcessInfo.processInfo.environment
      env["CORONA_CONTROL"] = control
      task.environment = env
    }
    task.arguments = args
    task.standardOutput = pipe
    task.standardError = pipe
    task.terminationHandler = { [weak self] task in
      Task { @MainActor in
        guard let self, (demo ? self.sample : self.workspace) === task else { return }
        if demo {
          self.sample = nil
          self.demoReady = false
        } else {
          self.workspace = nil
          self.online = false
          self.starting = false
          self.wifiActive = false
          self.activeAddress = ""
        }
        if task.terminationStatus != 0 {
          self.say(
            "Quit any other copy of Corona, then try again.",
            failed: true)
        }
      }
    }
    do {
      if demo {
        sample = task
      } else {
        workspace = task
        starting = true
      }
      say(demo ? "Preparing demo…" : "")
      try task.run()
    } catch {
      if demo {
        sample = nil
      } else {
        workspace = nil
        starting = false
      }
      say(error.localizedDescription, failed: true)
      return
    }
    let reader = pipe.fileHandleForReading
    Task.detached { [weak self] in
      var buffer = Data()
      while true {
        let piece = reader.availableData
        if piece.isEmpty { break }
        buffer.append(piece)
        while let newline = buffer.firstIndex(of: 10) {
          let line = String(decoding: buffer[..<newline], as: UTF8.self)
          buffer.removeSubrange(...newline)
          guard line.hasPrefix("Corona "), let url = line.split(separator: " ").last,
            url.hasPrefix("http://127.0.0.1:")
          else { continue }
          await self?.ready(task, String(url), demo: demo, openAfterLaunch: openAfterLaunch)
        }
      }
    }
  }
  func ready(_ task: Process, _ url: String, demo: Bool, openAfterLaunch: Bool) {
    guard task.isRunning, (demo ? sample : workspace) === task else { return }
    if demo {
      demoURL = url
      demoReady = true
      say("Demo closes when you quit.")
    } else {
      workspaceURL = url
      online = true
      starting = false
      say("")
      poll()
    }
    if openAfterLaunch { open(demo ? "" : pendingRoute, demo: demo) }
  }
  func stop() {
    monitor?.cancel()
    monitor = nil
    wifiActive = false
    activeAddress = ""
    hasAccount = false
    generation += 1
    connecting = false
    guestURL = ""
    if let p = workspace, p.isRunning {
      p.interrupt()
      p.waitUntilExit()
    }
    workspace = nil
    online = false
    starting = false
    say("Stopped.")
  }
  func quit() {
    try? FileManager.default.removeItem(at: shareDirectory)
    stop()
    if let p = sample, p.isRunning {
      p.interrupt()
      p.waitUntilExit()
    }
    sample = nil
    demoReady = false
  }
  func backup() {
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.zip]
    panel.nameFieldStringValue = "Corona-\(Int(Date().timeIntervalSince1970)).zip"
    panel.message =
      localCopy("Keep this backup private. Saving it stops Wi-Fi sharing and active calls.")
    guard panel.runModal() == .OK, let destination = panel.url else { return }
    let running = online
    if running { stop() }
    do {
      try archive(destination)
      say("Backup saved.")
    } catch { say(error.localizedDescription, failed: true) }
    if running { start(openAfterLaunch: false) }
  }
  func archive(_ url: URL) throws {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
    task.arguments = ["-c", "-k", "--keepParent", data.path, url.path]
    try task.run()
    task.waitUntilExit()
    if task.terminationStatus != 0 {
      throw NSError(
        domain: "Backup", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "The archive could not be saved."])
    }
    try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
  }
  func verify() async {
    let path = ProcessInfo.processInfo.environment["CORONA_TEST_DIR"]!
    do {
      for (i, name) in ["host", "join", "share"].enumerated() {
        pane = i
        if i == 2 { await prepareArchive() }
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
      pane = 0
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
@MainActor final class Lifetime: NSObject, NSApplicationDelegate {
  func applicationWillTerminate(_ notification: Notification) { Host.shared.quit() }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    !Host.shared.online && !Host.shared.starting && !Host.shared.demoReady
  }
}
private struct ActionStyle: ButtonStyle {
  var primary = false
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.system(size: 15, weight: .semibold)).lineLimit(1).minimumScaleFactor(
      0.82
    )
    .foregroundStyle(enabled ? (primary ? Color.black : Color.white) : Color.quiet)
    .frame(maxWidth: .infinity, minHeight: 48)
    .background(
      primary && enabled
        ? Color.coronaViolet : Color.white.opacity(configuration.isPressed ? 0.12 : 0.065),
      in: RoundedRectangle(cornerRadius: 15, style: .continuous)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(
        .white.opacity(primary ? 0 : 0.13))
    )
    .opacity(configuration.isPressed && primary ? 0.84 : 1)
    .animation(configuration.isPressed ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    .contentShape(Rectangle())
  }
}
struct HostView: View {
  @ObservedObject var host: Host
  @Environment(\.accessibilityReduceMotion) var reduced
  @Environment(\.scenePhase) var phase
  @FocusState var focus: Bool
  var home: Bool { host.pane == 0 }
  var joining: Bool { host.pane == 1 }
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        if !home {
          Button(action: { host.show(0) }) {
            Label(localCopy("Back"), systemImage: "chevron.left").font(.system(size: 13, weight: .medium))
          }.buttonStyle(.plain)
            .keyboardShortcut(.cancelAction)
        } else {
          HStack(spacing: 7) {
            CoronaMark().frame(width: 19, height: 19)
            Text("Corona " + host.appVersion)
          }.font(.system(size: 12, weight: .medium))
        }
        Spacer()
        if home {
          Button(action: { host.show(2) }) {
            Image(systemName: "square.and.arrow.up").frame(width: 36, height: 36).contentShape(
              Rectangle())
          }.buttonStyle(.plain).help(localCopy("Share the Mac app")).accessibilityLabel(localCopy("Share app"))
        }
        Menu {
          if !host.lastServer.isEmpty { Button(localCopy("Forget server")) { host.forgetServer() } }
          if !host.wifiActive { Button(localCopy("Start local network")) { host.startNetwork() } }
          if host.pane != 1 { Button(localCopy("Join a space…")) { host.show(1) } }
          Button(localCopy("Open invite file…")) { host.chooseFile() }
          Button(localCopy("Share Mac app…")) { host.show(2) }
          Divider()
          if host.online {
            if host.hasAccount {
              Button(localCopy("Integrations")) { host.start(route: "/integrations") }
              Button(localCopy("Invite people…")) { host.start(route: "/invite") }
              if !host.wifiActive { Button(localCopy("Wi-Fi sharing…")) { host.start(route: "/wifi") } }
            }
            if host.wifiActive { Button(localCopy("Stop Wi-Fi sharing")) { host.stopSharing() } }
            Button(localCopy("Stop Corona")) { host.stop() }
          }
          Button(localCopy("Try the demo")) { host.start(demo: true) }
          Divider()
          Button(localCopy("Back up…")) { host.backup() }.disabled(
            host.starting
              || !FileManager.default.fileExists(
                atPath: host.data.appendingPathComponent("corona.db").path)
          )
          Button(localCopy("Show data folder")) { NSWorkspace.shared.open(host.data) }.disabled(
            !FileManager.default.fileExists(atPath: host.data.path))
          Divider()
          Button(localCopy("Quit Corona")) { NSApplication.shared.terminate(nil) }
        } label: {
          Image(systemName: "ellipsis.circle").frame(width: 36, height: 36)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel(
          localCopy("More options"))
      }.foregroundStyle(Color.quiet).font(.system(size: 17, weight: .medium)).frame(height: 38)
      Spacer(minLength: 0)
      Glow().frame(height: home ? (host.wifiActive ? 140 : 165) : 164).accessibilityHidden(true)
        .allowsHitTesting(false)
        .hueRotation(.degrees(home ? 0 : joining ? -65 : -112))
        .animation(reduced ? nil : .easeInOut(duration: 0.45), value: host.pane)
      Text(home ? "Corona" : joining ? localCopy("Join a space") : localCopy("Share the app"))
        .font(.system(size: home ? 40 : 32, weight: .medium)).tracking(-1.6).padding(
          .top, home ? 0 : 10)
      Spacer().frame(height: home ? 17 : 24)
      Group {
        if home { opening }
        if joining { invitation }
        if host.pane == 2 { sharing }
      }.id(host.pane).transition(reduced ? .identity : .opacity)
        .animation(reduced ? nil : .easeOut(duration: 0.18), value: host.pane)
      if !host.message.isEmpty && host.pane != 2 {
        Text(localCopy(host.message)).font(.system(size: 13, weight: .medium)).foregroundStyle(
          host.failure ? Color(red: 1, green: 0.69, blue: 0.6) : Color.quiet
        )
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).lineLimit(3)
        .padding(.top, 13).accessibilityLabel(localCopy(host.message))
      }
      Spacer(minLength: 10)
    }
    .padding(.horizontal, 38).padding(.top, 14).padding(.bottom, 19)
    .frame(width: 448, height: 566)
    .background(Color(red: 0.063, green: 0.059, blue: 0.078)).tint(.coronaViolet).preferredColorScheme(
      .dark
    )
    .onChange(of: host.pane) { _, next in focus = next == 1 }
    .onChange(of: phase) { _, new in
      if new == .active {
        host.refreshRecents()
        Task { await host.loadStatus() }
      }
    }
    .onOpenURL { url in
      NSApp.activate()
      host.accept(url)
    }
    .onPasteCommand(of: [.plainText]) { _ in
      guard host.pane != 2, let value = NSPasteboard.general.string(forType: .string) else {
        return
      }
      let raw = value.trimmingCharacters(in: .whitespacesAndNewlines)
      guard
        host.pane == 1 || raw.contains("corona://") || raw.contains("corona\u{5c}://")
          || raw.contains("/join#")
      else { return }
      if host.pane != 1 { host.show(1) }
      host.changeCode(raw)
    }
    .task {
      host.refreshRecents()
      if host.verification { await host.verify() }
    }
  }
  var latest: RecentMac? { host.hasAccount ? nil : host.recent.first }
  @ViewBuilder var opening: some View {
    VStack(spacing: 10) {
      if host.wifiActive {
        HStack(spacing: 8) {
          Circle().fill(Color.mint).frame(width: 7, height: 7)
          Text(localCopy("Local network on")).fontWeight(.medium)
          Spacer()
          Button(localCopy("Stop")) { host.stopSharing() }.buttonStyle(.plain).foregroundStyle(Color.quiet)
            .accessibilityLabel(localCopy("Stop local network"))
        }.font(.system(size: 13)).foregroundStyle(Color.mint).padding(.horizontal, 7).frame(
          height: 26
        )
        .help(host.activeAddress)
      }
      Button(action: {
        if host.lastServer.isEmpty { host.start() } else { host.openSavedServer() }
      }) {
        Label(
          host.starting
            ? localCopy("Opening…")
            : (host.lastServer.isEmpty
              ? localCopy("Open Corona") : (URL(string: host.lastServer)?.host ?? localCopy("Open last server"))),
          systemImage: host.lastServer.isEmpty ? "arrow.up.right" : "globe")
      }.buttonStyle(ActionStyle(primary: true)).disabled(host.changingNetwork || host.starting || host.connecting)
      Button(action: { host.show(1) }) {
        Label(localCopy("Join or sign in"), systemImage: "link")
      }.buttonStyle(ActionStyle()).disabled(host.changingNetwork || host.starting || host.connecting)
      if !host.lastServer.isEmpty {
        Button(action: { host.start() }) {
          Label(localCopy("Open on this Mac"), systemImage: "desktopcomputer")
        }.buttonStyle(.plain).font(.system(size: 13, weight: .medium)).frame(minHeight: 30)
      }
      Button(action: { host.startNetwork() }) {
        if host.changingNetwork {
          HStack {
            ProgressView().controlSize(.small)
            Text(host.wifiActive ? localCopy("Stopping…") : localCopy("Starting…"))
          }
        } else if host.wifiActive {
          Label(localCopy("Invite someone"), systemImage: "person.badge.plus")
        } else {
          Label(localCopy("Start local network"), systemImage: "wifi")
        }
      }.buttonStyle(.plain).font(.system(size: 14, weight: .medium))
        .frame(minHeight: 34).foregroundStyle(host.wifiActive ? Color.mint : Color.quiet)
        .disabled(host.changingNetwork || host.starting || host.connecting)
      if !host.recent.isEmpty {
        Menu {
          ForEach(host.recent) { item in
            Button(item.name) { host.join(saved: item) }
          }
          Divider()
          Menu(localCopy("Forget")) {
            ForEach(host.recent) { item in Button(item.name) { host.forget(item) } }
          }
        } label: {
          Label(host.connecting ? localCopy("Connecting…") : localCopy("Recent spaces"), systemImage: "clock")
            .font(.system(size: 13, weight: .medium))
        }.menuStyle(.borderlessButton).fixedSize().foregroundStyle(Color.quiet).disabled(
          host.connecting
        ).padding(.top, 5)
      }
    }
  }
  @ViewBuilder var invitation: some View {
    VStack(spacing: 11) {
      HStack(spacing: 10) {
        Image(systemName: "link").foregroundStyle(host.input.isEmpty ? Color.quiet : Color.mint)
        if !host.showLabel {
          TextField(
            localCopy("HTTPS address or invite"), text: Binding(get: { host.code }, set: { host.changeCode($0) })
          ).textFieldStyle(.plain).focused($focus).onSubmit { host.join() }
            .font(.system(size: 14))
          Button(localCopy("Paste")) { host.paste() }.buttonStyle(.plain).fontWeight(.semibold)
            .foregroundStyle(Color.coronaViolet)
        } else {
          Text(host.inviteLabel).font(.system(size: 14, weight: .medium)).lineLimit(1)
          Spacer()
          Button {
            host.changeCode("")
            focus = true
          } label: {
            Image(systemName: "xmark.circle.fill").foregroundStyle(Color.quiet).frame(
              width: 30, height: 38)
          }
          .buttonStyle(.plain).accessibilityLabel(localCopy("Clear invitation"))
        }
      }.padding(.horizontal, 16).frame(height: 50)
        .background(.white.opacity(0.045), in: RoundedRectangle(cornerRadius: 15))
        .overlay(
          RoundedRectangle(cornerRadius: 15).strokeBorder(
            focus ? Color.coronaViolet.opacity(0.65) : Color.white.opacity(0.19)))
      Button(action: {
        if host.replaceInvite {
          host.changeCode("")
          focus = true
        } else {
          host.join()
        }
      }) {
        HStack {
          Text(
            host.connecting
              ? localCopy("Connecting…")
              : host.replaceInvite
                ? localCopy("Change invite") : host.failure ? localCopy("Try again") : localCopy("Continue"))
          if host.connecting {
            ProgressView().controlSize(.small)
          } else {
            Image(systemName: "arrow.right")
          }
        }
      }.buttonStyle(ActionStyle(primary: true)).disabled(host.connecting || host.input.isEmpty)
        .keyboardShortcut(.defaultAction)
      Button {
        host.chooseFile()
      } label: {
        Label(localCopy("Open invite file"), systemImage: "doc").font(.system(size: 13, weight: .medium))
          .frame(height: 27)
      }
      .buttonStyle(.plain).foregroundStyle(Color.quiet).disabled(host.connecting)
    }
  }
  @ViewBuilder var sharing: some View {
    VStack(spacing: 11) {
      if let archive = host.package {
        ShareLink(
          item: archive,
          preview: SharePreview(
            localCopy("Corona for Mac"), image: Image(nsImage: NSApplication.shared.applicationIconImage))
        ) {
          Label(localCopy("Share app…"), systemImage: "square.and.arrow.up")
        }.buttonStyle(ActionStyle(primary: true))
        Button(action: { host.exportApp() }) {
          Label(localCopy("Save ZIP"), systemImage: "arrow.down.to.line")
        }.buttonStyle(ActionStyle())
        Text(host.shareStatus.isEmpty ? localCopy("App only ·") + " " + archive.size : host.shareStatus)
          .font(.callout).foregroundStyle(Color.quiet).multilineTextAlignment(.center)
      } else if host.packing {
        ProgressView().frame(height: 100)
      } else {
        Text(host.shareStatus).foregroundStyle(Color.quiet)
        Button(localCopy("Try again")) { Task { await host.prepareArchive() } }.buttonStyle(ActionStyle())
      }
    }.task { if !host.verification { await host.prepareArchive() } }
  }
}
struct CoronaMenu: View {
  @Environment(\.openWindow) var openWindow
  @ObservedObject var host: Host
  var body: some View {
    Button(localCopy("Show Corona")) {
      openWindow(id: "host")
      NSApp.activate()
    }
    if host.wifiActive {
      Button(localCopy("Invite someone")) { host.startNetwork() }
      Button(localCopy("Stop local network")) { host.stopSharing() }
    } else {
      Button(localCopy("Start local network")) { host.startNetwork() }
    }
    if !host.lastServer.isEmpty { Button(localCopy("Open last server")) { host.openSavedServer() } }
    if host.online { Button(localCopy("Open workspace")) { host.start() } }
    Divider()
    Button(localCopy("Quit Corona")) { NSApplication.shared.terminate(nil) }
  }
}
@main struct CoronaHost: App {
  @NSApplicationDelegateAdaptor(Lifetime.self) var lifetime
  @StateObject private var host = Host.shared
  var body: some Scene {
    Window("Corona", id: "host") {
      HostView(host: host)
    }.windowStyle(.hiddenTitleBar).windowResizability(.contentSize)
      .commands {
        CommandGroup(after: .newItem) {
          Button(localCopy("Open invitation…")) { host.chooseFile() }.keyboardShortcut("o")
          Button(localCopy("Join a space…")) { host.show(1) }.keyboardShortcut("j")
        }
      }
    MenuBarExtra(
      "Corona", systemImage: "sun.max",
      isInserted: Binding(
        get: { (host.online || host.demoReady) && !host.verification }, set: { _ in })
    ) {
      CoronaMenu(host: host)
    }
  }
}
