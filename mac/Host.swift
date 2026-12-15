import AppKit
import Darwin
import Foundation
import SwiftUI
import UniformTypeIdentifiers

extension Color {
  static let ember = Color(red: 1, green: 0.59, blue: 0.34)
  static let coal = Color(red: 0.051, green: 0.043, blue: 0.039)
  static let quiet = Color(red: 0.76, green: 0.71, blue: 0.67)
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
  let verification = CommandLine.arguments.contains("--verify")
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
          ? "Nearby is on. Open Account in Corona to pair your phone."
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
      try await Task.sleep(nanoseconds: 500_000_000)
      if let view = NSApplication.shared.windows.first(where: { $0.title == "Corona" })?
        .contentView,
        let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds)
      {
        view.cacheDisplay(in: view.bounds, to: rep)
        try rep.representation(using: .png, properties: [:])?.write(
          to: URL(fileURLWithPath: path + "/host.png"))
      }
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
      quit()
      try archive(URL(fileURLWithPath: path + "/backup.zip"))
      print("Host, demo, clean shutdown and backup passed")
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
  var body: some View {
    HStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 8) {
          Image(nsImage: NSApplication.shared.applicationIconImage).resizable().frame(
            width: 36, height: 36)
          Text("Corona").font(.title.weight(.semibold)).tracking(-1)
        }
        Spacer()
        Glow().frame(height: 274).accessibilityHidden(true)
        Spacer()
        Text("Spaces, Chat, Drive and Events.").font(.body.weight(.medium)).foregroundStyle(
          Color.quiet)
        Text("One server on your Mac.").foregroundStyle(Color.quiet).padding(.top, 3)
      }.padding(.horizontal, 26).padding(.vertical, 35).frame(width: 381)
      Divider()
      VStack(alignment: .leading, spacing: 17) {
        HStack {
          Text("Your server").font(.system(size: 32, weight: .medium)).tracking(-1)
          Spacer()
          HStack(spacing: 6) {
            Circle().fill(host.online ? Color.ember : Color.quiet).frame(width: 7, height: 7)
            Text(host.online ? "Running" : host.starting ? "Starting" : "Stopped")
          }.foregroundStyle(Color.quiet)
        }
        Text(
          "Keep this window open while your group is connected. Quitting Corona stops the server."
        ).font(.body).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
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
        Text(
          host.enabled
            ? "Phones on the same network can pair in Corona. Only turn this on for a network you trust."
            : "Turn on Nearby before starting to connect phones on the same network."
        ).font(.callout).foregroundStyle(Color.quiet).fixedSize(horizontal: false, vertical: true)
        HStack {
          Button(action: { host.start() }) {
            HStack {
              Text(host.online ? "Open Corona" : "Start and open")
              Image(systemName: "arrow.up.right")
            }
            .font(.body.weight(.semibold)).foregroundStyle(Color.black).frame(
              maxWidth: .infinity, minHeight: 44
            ).background(Color.ember, in: Capsule())
          }.buttonStyle(.plain).disabled(host.starting)
          if host.online { Button("Stop") { host.stop() }.controlSize(.large) }
        }
        Button("Explore a temporary demo") { host.start(demo: true) }.buttonStyle(.link)
          .foregroundStyle(Color.ember).frame(maxWidth: .infinity, minHeight: 24)
        Spacer(minLength: 0)
        Text(host.message).font(.callout).foregroundStyle(host.failure ? Color.red : Color.quiet)
          .fixedSize(horizontal: false, vertical: true)
        Divider()
        HStack(spacing: 18) {
          Button("Data folder", systemImage: "folder") { NSWorkspace.shared.open(host.data) }
            .disabled(!FileManager.default.fileExists(atPath: host.data.path))
          Button("Back up", systemImage: "archivebox") { host.backup() }.disabled(
            host.starting || !FileManager.default.fileExists(atPath: host.data.path + "/corona.db"))
          Spacer()
          Button("Refresh addresses", systemImage: "arrow.clockwise") { host.updateAddresses() }
            .labelStyle(.iconOnly).disabled(host.online || host.starting)
        }.buttonStyle(.plain).foregroundStyle(Color.quiet)
      }.padding(35).frame(width: 459)
    }.background(Color.coal).tint(.ember).preferredColorScheme(.dark)
  }
}
@main struct CoronaHost: App {
  @NSApplicationDelegateAdaptor(Lifetime.self) var lifetime
  @StateObject private var host = Host.shared
  var body: some Scene {
    Window("Corona", id: "host") {
      HostView(host: host).frame(width: 840, height: 505)
        .task {
          host.updateAddresses()
          if host.verification { await host.verify() }
        }
    }.windowStyle(.hiddenTitleBar).windowResizability(.contentSize)
  }
}
