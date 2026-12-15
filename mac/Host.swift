import AppKit
import CoreTransferable
import Darwin
import Foundation
import SwiftUI
import UniformTypeIdentifiers

extension Color {
  static let ember = Color(red: 1, green: 0.59, blue: 0.34)
  static let coal = Color(red: 0.051, green: 0.043, blue: 0.039)
  static let quiet = Color(red: 0.76, green: 0.71, blue: 0.67)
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

/// Keep the browser on loopback. Nearby binds the exact interface selected at launch.
func lanAddresses() -> [String] {
  var head: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&head) == 0, let head else { return [] }
  defer { freeifaddrs(head) }
  var result: [String] = []
  for entry in sequence(first: head, next: { $0.pointee.ifa_next }) {
    guard let addr = entry.pointee.ifa_addr, Int32(addr.pointee.sa_family) == AF_INET,
      (Int32(entry.pointee.ifa_flags) & IFF_UP) != 0
    else { continue }
    var name = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    guard
      getnameinfo(
        addr, socklen_t(addr.pointee.sa_len), &name, socklen_t(name.count), nil, 0, NI_NUMERICHOST)
        == 0
    else { continue }
    let ip = String(cString: name)
    let parts = ip.split(separator: ".").compactMap { Int($0) }
    if parts.count == 4
      && (parts[0] == 10 || parts[0] == 192 && parts[1] == 168
        || parts[0] == 172 && (16...31).contains(parts[1]))
    {
      result.append(ip)
    }
  }
  return Array(Set(result)).sorted()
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
  @Published var enabled = false
  @Published var interface = ""
  @Published var choices = lanAddresses()
  @Published var online = false
  @Published var starting = false
  @Published var demoReady = false
  @Published var message = ""
  @Published var failure = false
  private var workspace: Process?
  private var sample: Process?
  private var guest: Process?
  private var guestURL = ""
  @Published var guestRunning = false
  @Published var connecting = false
  @Published var code = ""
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
      "Send the app to another Mac. Accounts, files, invitations and server keys stay here."
    guard panel.runModal() == .OK, let url = panel.url else { return }
    do {
      try package.save(to: url)
      shareStatus = "App saved. Send this ZIP and your invitation separately."
      NSWorkspace.shared.activateFileViewerSelecting([url])
    } catch { shareStatus = error.localizedDescription }
  }
  var remoteAddress: String {
    let raw = code.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let url = URLComponents(string: raw), let host = url.host, url.user == nil,
      url.password == nil, ["https", "corona"].contains(url.scheme ?? "")
    else { return "" }
    return host + (url.port.map { ":" + String($0) } ?? "")
  }
  func join() {
    if guestRunning {
      if let url = URL(string: guestURL) { NSWorkspace.shared.open(url) }
      return
    }
    let raw = code.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !remoteAddress.isEmpty, let url = URLComponents(string: raw) else {
      say("Paste an HTTPS invitation or a complete Nearby code.", failed: true)
      return
    }
    if url.scheme == "https", let target = url.url {
      if !verification { NSWorkspace.shared.open(target) }
      code = ""
      say("Opened the invitation in your browser.")
      return
    }
    guard !connecting, raw.utf8.count <= 4096,
      let executable = Bundle.main.url(forAuxiliaryExecutable: "corona-server")
    else {
      say("The connection code is too long or the helper is missing.", failed: true)
      return
    }
    let task = Process()
    let input = Pipe()
    let output = Pipe()
    task.executableURL = executable
    task.arguments = ["-connect-stdin"]
    task.standardInput = input
    task.standardOutput = output
    task.standardError = output
    let ticket = url.fragment
    task.terminationHandler = { [weak self] task in
      Task { @MainActor in
        guard let self, self.guest === task else { return }
        self.guest = nil
        self.guestRunning = false
        self.connecting = false
        self.say(
          "Connection ended. Check the code, Wi-Fi and the host’s Nearby setting.", failed: true)
      }
    }
    do {
      connecting = true
      guest = task
      say("Connecting to " + remoteAddress + "…")
      try task.run()
      try input.fileHandleForWriting.write(contentsOf: Data(raw.utf8))
      try input.fileHandleForWriting.close()
    } catch {
      disconnect()
      say(error.localizedDescription, failed: true)
      return
    }
    let reader = output.fileHandleForReading
    Task.detached { [weak self] in
      var buffer = Data()
      while true {
        let piece = reader.availableData
        if piece.isEmpty { break }
        buffer.append(piece)
        while let newline = buffer.firstIndex(of: 10) {
          let line = String(decoding: buffer[..<newline], as: UTF8.self)
          buffer.removeSubrange(...newline)
          if line.hasPrefix("Corona "), let value = line.split(separator: " ").last,
            value.hasPrefix("http://127.0.0.1:")
          {
            await self?.guestReady(task, local: String(value), ticket: ticket)
          }
        }
      }
    }
  }
  func guestReady(_ task: Process, local: String, ticket: String?) {
    guard guest === task, task.isRunning else { return }
    guestURL = local
    guestRunning = true
    connecting = false
    code = ""
    let path = ticket.map { "/join#" + $0 } ?? "/login"
    if !verification, let url = URL(string: local + path) { NSWorkspace.shared.open(url) }
    say("Connected. Keep this app open while using the group.")
  }
  func disconnect() {
    let previous = guest
    guest = nil
    if let previous, previous.isRunning {
      previous.interrupt()
      previous.waitUntilExit()
    }
    guestRunning = false
    connecting = false
    guestURL = ""
    code = ""
    say("Disconnected from Nearby.")
  }
  var workspaceURL = "http://127.0.0.1:7474"
  var demoURL = ""
  func updateAddresses() {
    choices = lanAddresses()
    if !choices.contains(interface) { interface = choices.first ?? "" }
    if interface.isEmpty { enabled = false }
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
  func start(demo: Bool = false, openAfterLaunch: Bool = true) {
    if demo && demoReady {
      open(demo: true)
      return
    }
    if !demo && online {
      open()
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
      if enabled && !interface.isEmpty { args += ["-nearby", interface + ":7443"] }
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
        }
        if task.terminationStatus != 0 {
          self.say(
            "Server could not start. Check the network and whether ports 7474 and 7443 are available.",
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
      say(demo ? "Preparing the sample group…" : "Starting your server…")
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
      say("Demo data disappears when you quit.")
    } else {
      workspaceURL = url
      online = true
      starting = false
      say(
        enabled
          ? "Nearby is on. Open Spaces and choose Invite to bring someone in."
          : "Only this Mac can connect.")
    }
    if openAfterLaunch { open(demo: demo) }
  }
  func stop() {
    if let p = workspace, p.isRunning {
      p.interrupt()
      p.waitUntilExit()
    }
    workspace = nil
    online = false
    starting = false
    say("Server stopped. Your data stays on this Mac.")
  }
  func quit() {
    try? FileManager.default.removeItem(at: shareDirectory)
    disconnect()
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
      "A complete backup contains messages, files and server keys. Save it somewhere private. The server will pause during the copy."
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
      code = prefix + "#" + ticket
      join()
      for _ in 0..<120 {
        if guestRunning { break }
        try await Task.sleep(nanoseconds: 50_000_000)
      }
      guard guestRunning else { throw URLError(.notConnectedToInternet) }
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
      _ = try await request(guestURL, "logout", [:])
      guard let package else { throw CocoaError(.fileReadNoSuchFile) }
      try package.save(to: URL(fileURLWithPath: path + "/Share.zip"))
      quit()
      try archive(URL(fileURLWithPath: path + "/backup.zip"))
      print(
        "Host, guest invitation, search, clean shutdown, data backup and app-only export passed")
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
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
struct HostView: View {
  @ObservedObject var host: Host
  var choice: Int { host.pane }
  private let modes = ["Host", "Join", "Share"]
  var body: some View {
    HStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 9) {
          Image(nsImage: NSApplication.shared.applicationIconImage).resizable().frame(
            width: 36, height: 36)
          Text("Corona").font(.title.weight(.semibold)).tracking(-1)
        }
        Spacer()
        Glow().frame(height: 286).hueRotation(.degrees([0.0, 155.0, 255.0][choice])).animation(
          .easeInOut(duration: 0.6), value: choice
        ).accessibilityHidden(true)
        Spacer()
        Text(
          ["Your group on this Mac.", "Join an existing space.", "Take Corona with you."][choice]
        ).font(.title3.weight(.medium))
        Text(
          [
            "Spaces, Chat, Drive, Events and Calls.", "Use the same account on all your devices.",
            "One ZIP for Apple Silicon and Intel.",
          ][choice]
        ).foregroundStyle(Color.quiet).padding(.top, 5)
      }.padding(.horizontal, 26).padding(.vertical, 35).frame(width: 388)
      Divider()
      VStack(alignment: .leading, spacing: 18) {
        Picker("Choose an action", selection: $host.pane) {
          ForEach(0..<modes.count, id: \.self) { index in Text(modes[index]).tag(index) }
        }.pickerStyle(.segmented).labelsHidden().controlSize(.large)
        if choice == 0 { hosting }
        if choice == 1 { joining }
        if choice == 2 { sharing }
        Spacer(minLength: 0)
        if choice != 2 {
          Text(host.message).font(.callout).foregroundStyle(host.failure ? Color.red : Color.quiet)
            .fixedSize(horizontal: false, vertical: true)
        }
        Divider()
        if choice == 2 {
          HStack(spacing: 8) {
            Image(systemName: "doc.zipper")
            if let archive = host.package {
              Text(archive.url.lastPathComponent).fontWeight(.medium)
              Spacer()
              Text(archive.size)
            } else if host.packing {
              Text("Preparing Corona-Mac.zip…")
              Spacer()
              ProgressView().controlSize(.small)
            } else {
              Button("Prepare again") { Task { await host.prepareArchive() } }
            }
          }.foregroundStyle(Color.quiet).frame(height: 22)
            .task { if !host.verification { await host.prepareArchive() } }
        } else {
          HStack(spacing: 18) {
            Button("Data folder", systemImage: "folder") { NSWorkspace.shared.open(host.data) }
              .disabled(!FileManager.default.fileExists(atPath: host.data.path))
            Button("Back up", systemImage: "archivebox") { host.backup() }.disabled(
              host.starting
                || !FileManager.default.fileExists(atPath: host.data.path + "/corona.db"))
            Spacer()
            if choice == 0 {
              Button("Refresh addresses", systemImage: "arrow.clockwise") { host.updateAddresses() }
                .labelStyle(.iconOnly).disabled(host.online || host.starting)
            }
          }.buttonStyle(.plain).foregroundStyle(Color.quiet)
        }
      }.padding(35).frame(width: 472)
    }.background(Color.coal).tint(.ember).preferredColorScheme(.dark)
  }
  func title(_ text: String) -> some View {
    Text(text).font(.system(size: 31, weight: .medium)).tracking(-1)
  }
  func explanation(_ text: String) -> some View {
    Text(text).lineSpacing(3).foregroundStyle(Color.quiet).fixedSize(
      horizontal: false, vertical: true)
  }
  func primary(
    _ text: String, _ symbol: String, color: Color = .ember, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack {
        Text(text)
        Image(systemName: symbol)
      }
      .font(.body.weight(.semibold)).foregroundStyle(Color.black).frame(
        maxWidth: .infinity, minHeight: 44
      ).background(color, in: Capsule())
    }.buttonStyle(.plain)
  }
  @ViewBuilder var hosting: some View {
    HStack {
      title("Your server")
      Spacer()
      Circle().fill(host.online ? Color.ember : Color.quiet).frame(width: 7, height: 7)
      Text(host.online ? "Running" : host.starting ? "Starting" : "Stopped").foregroundStyle(
        Color.quiet)
    }
    explanation(
      "Start a private space and invite people. Keep this window open while your group is connected."
    )
    HStack {
      Toggle("Nearby", isOn: $host.enabled).toggleStyle(.switch).disabled(
        host.online || host.starting || host.choices.isEmpty)
      Spacer()
      if host.enabled {
        Picker("Interface", selection: $host.interface) {
          ForEach(host.choices, id: \.self) { addr in Text(addr).tag(addr) }
        }.labelsHidden().frame(width: 155).disabled(host.online || host.starting)
      } else {
        Text("This Mac only").foregroundStyle(Color.quiet)
      }
    }
    explanation(
      host.enabled
        ? "Nearby enables invitations and a call relay on this Wi-Fi. Only use networks you trust."
        : "Enable Nearby before starting to connect phones and other Macs on your Wi-Fi.")
    HStack {
      primary(host.online ? "Open Corona" : "Start and open", "arrow.up.right") { host.start() }
        .disabled(host.starting)
      if host.online { Button("Stop") { host.stop() }.controlSize(.large) }
    }
    Button("Explore a temporary demo") { host.start(demo: true) }.buttonStyle(.plain)
      .foregroundStyle(Color.ember).frame(maxWidth: .infinity, minHeight: 22)
  }
  @ViewBuilder var joining: some View {
    title("Join a space")
    explanation(
      "Paste a full Nearby code from the host on your Wi-Fi, or an HTTPS invitation. Check the address before signing in."
    )
    if !host.guestRunning {
      TextField("Invitation link or Nearby code", text: $host.code)
        .textFieldStyle(.roundedBorder).controlSize(.large).onSubmit { host.join() }
      Text(
        host.remoteAddress.isEmpty
          ? "Only use invitations from people you trust." : "Server · " + host.remoteAddress
      )
      .font(.callout).lineLimit(2).foregroundStyle(Color.quiet)
    }
    primary(
      host.guestRunning ? "Open group" : host.connecting ? "Connecting…" : "Continue",
      "arrow.up.right", color: .mint
    ) { host.join() }
    .disabled(host.connecting || (!host.guestRunning && host.remoteAddress.isEmpty))
    if host.guestRunning || host.connecting {
      Button("Disconnect") { host.disconnect() }.controlSize(.large)
    }
  }
  @ViewBuilder var sharing: some View {
    title("Share Corona")
    explanation(
      "Send the app with AirDrop or save a ZIP for later. Your files, account and server keys stay on this Mac."
    )
    explanation(
      "To bring someone into your group, open Spaces and choose Invite. Send the invitation separately. They can paste it in Join."
    )
    HStack(spacing: 12) {
      if let archive = host.package {
        ShareLink(
          item: archive,
          preview: SharePreview(
            "Corona for Mac", image: Image(nsImage: NSApplication.shared.applicationIconImage))
        ) {
          Label("Share app…", systemImage: "square.and.arrow.up")
            .font(.body.weight(.semibold)).foregroundStyle(Color.black).frame(
              maxWidth: .infinity, minHeight: 44
            )
            .background(Color(red: 0.80, green: 0.71, blue: 1), in: Capsule())
        }.buttonStyle(.plain).help("Choose AirDrop or another sharing service")
      }
      Button {
        host.exportApp()
      } label: {
        Label("Save share ZIP", systemImage: "arrow.down.to.line")
          .font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44)
          .overlay(Capsule().strokeBorder(.white.opacity(0.28)))
      }.buttonStyle(.plain).disabled(host.package == nil)
    }
    Text(
      host.shareStatus.isEmpty
        ? "Private preview · macOS 14 or later. A locally signed build may be blocked on another Mac."
        : host.shareStatus
    )
    .font(.callout).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
  }
}
@main struct CoronaHost: App {
  @NSApplicationDelegateAdaptor(Lifetime.self) var lifetime
  @StateObject private var host = Host.shared
  var body: some Scene {
    Window("Corona", id: "host") {
      HostView(host: host).frame(width: 860, height: 555)
        .task {
          host.updateAddresses()
          if host.verification { await host.verify() }
        }
    }.windowStyle(.hiddenTitleBar).windowResizability(.contentSize)
  }
}
