import AppKit
import CoreTransferable
import Darwin
import Foundation
import SwiftUI
import SystemConfiguration
import UniformTypeIdentifiers

// Share only the packaged application. No data directory or invitation is
// a possible representation of this item.
struct AppArchive: Transferable {
  let url: URL
  let size: String
  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .zip) { archive in
      SentTransferredFile(archive.url)
    }.suggestedFileName("corona-mac.zip")
  }
  static func make(from bundle: URL, in directory: URL) throws -> AppArchive {
    let url = directory.appendingPathComponent("corona-mac.zip")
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

enum HostPane: String, CaseIterable {
  case home = "host"
  case join
  case share
}

enum HostLaunch: Equatable {
  case workspace(String)
  case demo
  case connection(RecentMac?)

  var status: String {
    switch self {
    case .workspace: return localCopy("Opening…")
    case .demo: return localCopy("Preparing demo…")
    case .connection(nil): return localCopy("Connecting…")
    case .connection(let server?):
      return localCopy("Connecting to {name}…").replacingOccurrences(of: "{name}", with: server.name)
    }
  }

  func opens(demo: Bool) -> Bool {
    switch self {
    case .demo: return demo
    case .workspace: return !demo
    case .connection: return false
    }
  }
}

@MainActor final class Host: ObservableObject {
  static let shared = Host()
  let verification =
    CommandLine.arguments.contains("--verify")
    && ProcessInfo.processInfo.environment["CORONA_TEST_DIR"] != nil
  @Published var pane = HostPane.home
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
  @Published private(set) var launch: HostLaunch?
  @Published private(set) var retryServer: RecentMac?
  private(set) var connectionTask: Task<Void, Never>?
  @Published var code = ""
  @Published var showLabel = false
  @Published var shareStatus = ""
  @Published var package: AppArchive?
  @Published var packing = false
  private let shareDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(
    "Corona-" + UUID().uuidString, isDirectory: true)
  private var lastSession = URLSession(configuration: .ephemeral)
  private let control = UUID().uuidString
  private var monitor: Task<Void, Never>?
  @Published var guestURL = ""
  @Published var lastServer: String

  init() {
    lastServer = verification ? "" : UserDefaults.standard.string(forKey: "lastServer") ?? ""
  }

  // MARK: - Share the app bundle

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
    panel.nameFieldStringValue = "corona-mac.zip"
    panel.message =
      localCopy("Send the app to another Mac. Accounts, files, invitations and server keys stay here.")
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try package.save(to: url)
      shareStatus = "Saved corona-mac.zip."
      NSWorkspace.shared.activateFileViewerSelecting([url])
    } catch { shareStatus = error.localizedDescription }
  }

  // MARK: - Saved servers and invitations

  func openSavedServer() {
    guard let parts = URLComponents(string: lastServer),
      parts.scheme == "https", parts.user == nil, parts.password == nil, parts.host != nil,
      parts.query == nil, parts.fragment == nil, parts.path.isEmpty, let url = parts.url
    else { return }
    cancelLaunch()
    say("")
    if !verification { NSWorkspace.shared.open(url) }
  }
  func forgetServer() {
    lastServer = ""
    if !verification { UserDefaults.standard.removeObject(forKey: "lastServer") }
  }
  @Published var recent: [RecentMac] = []
  @Published var wifiActive = false
  @Published var changingNetwork = false
  private var openInvitationWhenReady = false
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
  func show(_ next: HostPane) {
    cancelLaunch()
    say("")
    shareStatus = ""
    if next != .join {
      code = ""
      showLabel = false
    }
    pane = next
    refreshRecents()
  }
  func changeCode(_ value: String) {
    cancelLaunch()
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
    say("")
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
    cancelLaunch()
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [
      UTType(exportedAs: "org.pstpn.corona.invitation", conformingTo: .plainText)
    ]
    panel.allowsMultipleSelection = false
    panel.canChooseDirectories = false
    if panel.runModal() == .OK, let url = panel.url { accept(url) }
  }
  func accept(_ url: URL) {
    show(.join)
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

  // MARK: - Local server requests

  func endpoint(_ route: String, body: [String: String]) async throws -> [String: Any] {
    if verification && route == "sharing" && body["action"] != "status" {
      throw LocalIssue("The launcher check must stay on loopback.")
    }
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
    guard launch != .connection(saved) else { return }
    cancelLaunch()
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
        show(.home)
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
    let body = saved.map { ["id": $0.id] } ?? ["code": raw]
    connect(to: saved) { try await self.endpoint("connect", body: body) }
  }

  func cancelLaunch() {
    openInvitationWhenReady = false
    guard launch != nil else { return }
    connectionTask?.cancel()
    connectionTask = nil
    launch = nil
  }

  func connect(to server: RecentMac?, request: @escaping @MainActor () async throws -> [String: Any]) {
    guard launch == nil else { return }
    launch = .connection(server)
    say("")
    connectionTask = Task {
      do {
        try Task.checkCancellation()
        try await ensureLocal()
        try Task.checkCancellation()
        let result = try await request()
        try Task.checkCancellation()
        guard let address = result["url"] as? String, let target = URL(string: address),
          target.host == "127.0.0.1", target.scheme == "http", let port = target.port
        else { throw LocalIssue("This invitation could not be opened.") }
        guestURL = "http://127.0.0.1:" + String(port)
        connectionTask = nil
        launch = nil
        if !verification { NSWorkspace.shared.open(target) }
        show(.home)
      } catch {
        guard !Task.isCancelled else { return }
        connectionTask = nil
        launch = nil
        say(
          (error as? LocalIssue)?.text ?? "Couldn’t connect. Check Wi-Fi and try again.",
          failed: true, retry: server)
      }
    }
  }

  // MARK: - Network sharing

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
    guard !changingNetwork else { return }
    cancelLaunch()
    say("")
    if wifiActive {
      open("/invite?app=" + appVersion)
      return
    }
    changingNetwork = true
    openInvitationWhenReady = true
    Task {
      defer {
        changingNetwork = false
        openInvitationWhenReady = false
      }
      do {
        guard openInvitationWhenReady else { return }
        try await ensureLocal()
        guard openInvitationWhenReady else { return }
        let state = try await endpoint("sharing", body: ["action": "start"])
        guard let address = state["active"] as? String, !address.isEmpty else {
          throw LocalIssue("Join Wi-Fi and try again.")
        }
        activeAddress = address
        wifiActive = true
        if openInvitationWhenReady { open("/invite?app=" + appVersion) }
      } catch {
        guard openInvitationWhenReady else { return }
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
    if launch == .connection(item) { cancelLaunch() }
    if retryServer == item { say("") }
    Task {
      do {
        try await ensureLocal()
        _ = try await endpoint("forget", body: ["id": item.id])
        refreshRecents()
      } catch { say("Couldn’t forget this Mac. Try again.", failed: true) }
    }
  }
  func say(_ text: String, failed: Bool = false, retry: RecentMac? = nil) {
    if retryServer != retry { retryServer = retry }
    if failure != failed { failure = failed }
    if message != text { message = text }
  }

  // MARK: - Server lifecycle

  func open(_ route: String = "", demo: Bool = false) {
    guard !verification else { return }
    if let url = URL(string: (demo ? demoURL : workspaceURL) + route) {
      NSWorkspace.shared.open(url)
    }
  }
  func start(demo: Bool = false, openAfterLaunch: Bool = true, route: String = "") {
    if openAfterLaunch {
      cancelLaunch()
      say("")
      launch = demo ? .demo : .workspace(route)
    }
    if demo ? demoReady : online {
      if openAfterLaunch { openPending(demo: demo) }
      return
    }
    guard (demo ? sample : workspace) == nil else { return }
    guard let tool = Bundle.main.url(forAuxiliaryExecutable: "corona-server") else {
      if openAfterLaunch { launch = nil }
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
        let wasReady = demo ? self.demoReady : self.online
        let wasOpening = self.launch?.opens(demo: demo) == true
        if wasOpening { self.launch = nil }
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
        if task.terminationStatus != 0 && (wasOpening || (wasReady && self.launch == nil)) {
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
      try task.run()
    } catch {
      if openAfterLaunch { launch = nil }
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
          await self?.ready(task, String(url), demo: demo)
        }
      }
    }
  }
  func ready(_ task: Process, _ url: String, demo: Bool) {
    guard task.isRunning, (demo ? sample : workspace) === task else { return }
    if demo {
      demoURL = url
      demoReady = true
    } else {
      workspaceURL = url
      online = true
      starting = false
      poll()
    }
    openPending(demo: demo)
  }
  private func openPending(demo: Bool) {
    // The local service can finish starting after a different destination was chosen.
    guard let pending = launch, pending.opens(demo: demo) else { return }
    launch = nil
    if case .workspace(let route) = pending {
      open(route)
    } else {
      say("Demo closes when you quit.")
      open(demo: true)
    }
  }
  func stop() {
    monitor?.cancel()
    monitor = nil
    wifiActive = false
    activeAddress = ""
    hasAccount = false
    cancelLaunch()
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

  // MARK: - Backups

  func backup() {
    cancelLaunch()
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
}
