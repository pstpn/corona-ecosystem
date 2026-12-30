import Accessibility
import AppKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor final class Lifetime: NSObject, NSApplicationDelegate {
  func applicationWillTerminate(_ notification: Notification) { Host.shared.quit() }
  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    !Host.shared.online && !Host.shared.starting && !Host.shared.demoReady
  }
}
private struct ActionStyle: ButtonStyle {
  var primary = false
  var compact = false
  @Environment(\.isEnabled) private var enabled
  @Environment(\.accessibilityReduceMotion) private var reduced
  func makeBody(configuration: Configuration) -> some View {
    let shape = RoundedRectangle(
      cornerRadius: compact ? CoronaStyle.radiusSmall : CoronaStyle.radius, style: .continuous)
    configuration.label.font((compact ? Font.body : .title3).weight(.semibold)).lineLimit(1).minimumScaleFactor(0.82)
      .foregroundStyle(enabled ? (primary ? Color.black : Color.white) : Color.quiet)
      .padding(.horizontal, compact ? CoronaStyle.gap : 0)
      .frame(maxWidth: compact ? nil : .infinity, minHeight: compact ? 30 : 48)
      .background(
        primary && enabled
          ? Color.coronaPearl : Color.white.opacity(configuration.isPressed ? 0.12 : 0.065),
        in: shape
      )
      .overlay(shape.strokeBorder(Color.coronaBeam.opacity(primary ? 0 : 0.7)))
      .frame(minHeight: CoronaStyle.minimumTarget)
      .opacity(configuration.isPressed && primary ? 0.84 : 1)
      .animation(
        reduced || configuration.isPressed ? nil : .easeOut(duration: CoronaStyle.response),
        value: configuration.isPressed
      )
      .contentShape(Rectangle())
  }
}

private struct LaunchStatus: View {
  @ObservedObject var host: Host
  @Environment(\.accessibilityReduceMotion) private var reduced

  var body: some View {
    let status = host.launch?.status ?? localCopy(host.message)
    HStack(spacing: CoronaStyle.compact) {
      if host.launch != nil {
        if reduced {
          Image(systemName: "hourglass").accessibilityHidden(true)
        } else {
          ProgressView().controlSize(.small).accessibilityHidden(true)
        }
      } else if host.failure {
        Image(systemName: "exclamationmark.triangle").accessibilityHidden(true)
      }
      Text(status)
        .lineLimit(host.launch == nil ? nil : 2)
        .truncationMode(.middle)
        .fixedSize(horizontal: false, vertical: true)
        .multilineTextAlignment(host.retryServer == nil && host.launch == nil ? .center : .leading)
        .frame(maxWidth: .infinity, alignment: host.retryServer == nil && host.launch == nil ? .center : .leading)
        .accessibilityHidden(status.isEmpty)
        .contentTransition(reduced ? .identity : .opacity)
        .animation(reduced ? nil : .easeOut(duration: CoronaStyle.response), value: status)
      if let launch = host.launch {
        Button(localCopy("Cancel")) {
          host.cancelLaunch()
          if case .connection = launch { host.say("Connection cancelled.") }
        }
        .keyboardShortcut(.cancelAction)
        .accessibilityValue(launch.status)
        .fixedSize()
      } else if let server = host.retryServer {
        Button(localCopy("Try again")) { host.join(saved: server) }
          .accessibilityValue(server.name)
          .help(server.name)
          .fixedSize()
      }
    }
    .font(.body.weight(.medium))
    .buttonStyle(ActionStyle(compact: true))
    .foregroundStyle(host.failure ? Color(red: 1, green: 0.69, blue: 0.6) : Color.quiet)
    .frame(maxWidth: .infinity, minHeight: 60)
    .padding(.top, 4)
    .onChange(of: status) { _, value in
      if !value.isEmpty && !host.verification { AccessibilityNotification.Announcement(value).post() }
    }
  }
}

struct HostView: View {
  @ObservedObject var host: Host
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @FocusState private var focus: Bool
  var home: Bool { host.pane == .home }
  var joining: Bool { host.pane == .join }
  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 12) {
        if !home {
          Button(action: { host.show(.home) }) {
            Label(localCopy("Back"), systemImage: "chevron.left").font(.system(size: 13, weight: .medium))
          }.buttonStyle(.plain)
            .keyboardShortcut(host.launch == nil ? .cancelAction : nil)
        } else {
          HStack(spacing: 7) {
            CoronaMark().frame(width: 19, height: 19)
            Text("Corona " + host.appVersion)
          }.font(.system(size: 12, weight: .medium))
        }
        Spacer()
        if home {
          Button(action: { host.show(.share) }) {
            Image(systemName: "square.and.arrow.up").frame(width: 36, height: 36).contentShape(
              Rectangle())
          }.buttonStyle(.plain).help(localCopy("Share the Mac app")).accessibilityLabel(localCopy("Share app"))
        }
        Menu {
          if !host.lastServer.isEmpty { Button(localCopy("Forget server")) { host.forgetServer() } }
          if !host.wifiActive { Button(localCopy("Start local network")) { host.startNetwork() } }
          if host.pane != .join { Button(localCopy("Join a space…")) { host.show(.join) } }
          Button(localCopy("Open invite file…")) { host.chooseFile() }
          Button(localCopy("Share Mac app…")) { host.show(.share) }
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
          Button(localCopy("Try the demo")) { host.start(demo: true) }.disabled(host.launch == .demo)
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
      Spacer(minLength: 0).layoutPriority(-1)
      Glow().frame(minHeight: 72, maxHeight: home && host.wifiActive ? 140 : 165).accessibilityHidden(true)
        .allowsHitTesting(false)
        .hueRotation(.degrees(home ? 0 : joining ? -65 : -112))
        .animation(reduced ? nil : .easeInOut(duration: CoronaStyle.settle), value: host.pane)
      Text(home ? "Corona" : joining ? localCopy("Join a space") : localCopy("Share the app"))
        .accessibilityAddTraits(.isHeader)
        .font(.system(size: home ? 40 : 32, weight: .medium)).tracking(home ? -1.6 : -1.2).padding(
          .top, home ? 0 : 10)
      Spacer().frame(height: home ? 17 : 24)
      ZStack {
        switch host.pane {
        case .home: opening
        case .join: invitation
        case .share: sharing
        }
      }
      .animation(reduced ? nil : .easeOut(duration: CoronaStyle.transition), value: host.pane)
      LaunchStatus(host: host)
      Spacer(minLength: 0).layoutPriority(-1)
    }
    .padding(.horizontal, 38).padding(.top, 14).padding(.bottom, 19)
    .frame(width: 448, height: 566)
    .background(Color(red: 0.063, green: 0.067, blue: 0.086)).tint(.coronaPearl).preferredColorScheme(
      .dark
    )
    .onChange(of: host.pane) { _, next in focus = next == .join }
    .onDisappear { host.cancelLaunch() }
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
      guard host.pane != .share, let value = NSPasteboard.general.string(forType: .string) else {
        return
      }
      let raw = value.trimmingCharacters(in: .whitespacesAndNewlines)
      guard
        host.pane == .join || raw.contains("corona://") || raw.contains("corona\u{5c}://")
          || raw.contains("/join#")
      else { return }
      if host.pane != .join { host.show(.join) }
      host.changeCode(raw)
    }
    .task {
      host.refreshRecents()
      if host.verification { await host.verify() }
    }
  }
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
          host.lastServer.isEmpty
            ? localCopy("Open Corona") : (URL(string: host.lastServer)?.host ?? localCopy("Open last server")),
          systemImage: host.lastServer.isEmpty ? "arrow.up.right" : "globe")
      }.buttonStyle(ActionStyle(primary: true))
        .disabled(host.lastServer.isEmpty && host.launch == .workspace(""))
      Button(action: { host.show(.join) }) {
        Label(localCopy("Join or sign in"), systemImage: "link")
      }.buttonStyle(ActionStyle())
      if !host.lastServer.isEmpty {
        Button(action: { host.start() }) {
          Label(localCopy("Open on this Mac"), systemImage: "desktopcomputer")
        }.buttonStyle(.plain).font(.system(size: 13, weight: .medium)).frame(minHeight: 30)
          .disabled(host.launch == .workspace(""))
      }
      Button(action: { host.startNetwork() }) {
        if host.changingNetwork {
          HStack {
            if !reduced { ProgressView().controlSize(.small).accessibilityHidden(true) }
            Text(host.wifiActive ? localCopy("Stopping…") : localCopy("Starting…"))
          }
        } else if host.wifiActive {
          Label(localCopy("Invite someone"), systemImage: "person.badge.plus")
        } else {
          Label(localCopy("Start local network"), systemImage: "wifi")
        }
      }.buttonStyle(.plain).font(.system(size: 14, weight: .medium))
        .frame(minHeight: 34).foregroundStyle(host.wifiActive ? Color.mint : Color.quiet)
        .disabled(host.changingNetwork)
      if !host.recent.isEmpty {
        Menu {
          ForEach(host.recent) { item in
            Button(item.name) { host.join(saved: item) }
              .disabled(host.launch == .connection(item))
          }
          Divider()
          Menu(localCopy("Forget")) {
            ForEach(host.recent) { item in Button(item.name) { host.forget(item) } }
          }
        } label: {
          Label(localCopy("Recent spaces"), systemImage: "clock").font(.body.weight(.medium))
        }.menuStyle(.borderlessButton).fixedSize().foregroundStyle(Color.quiet).padding(.top, 5)
      }
    }
  }
  @ViewBuilder var invitation: some View {
    VStack(spacing: 11) {
      HStack(spacing: 10) {
        Image(systemName: "link").foregroundStyle(host.input.isEmpty ? Color.quiet : Color.mint)
          .accessibilityHidden(true)
        if !host.showLabel {
          let hint = localCopy("HTTPS address or invite")
          TextField("", text: Binding(get: { host.code }, set: { host.changeCode($0) }))
            .textFieldStyle(.plain).focused($focus).onSubmit { host.join() }
            .accessibilityLabel(hint)
            .overlay(alignment: .leading) {
              if host.code.isEmpty {
                Text(hint).foregroundStyle(Color.quiet).lineLimit(1).padding(.leading, 2)
                  .allowsHitTesting(false).accessibilityHidden(true)
              }
            }
            .font(.system(size: 14))
          Button(localCopy("Paste")) { host.paste() }.buttonStyle(.plain).fontWeight(.semibold)
            .foregroundStyle(Color.coronaPearl)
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
        .background(.white.opacity(0.045), in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
        .overlay(
          RoundedRectangle(cornerRadius: CoronaStyle.radius).strokeBorder(
            focus ? Color.coronaPearl : Color.coronaBeam.opacity(0.7), lineWidth: focus ? 2 : 1))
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
            host.replaceInvite
              ? localCopy("Change invite") : host.failure ? localCopy("Try again") : localCopy("Continue"))
          Image(systemName: "arrow.right").accessibilityHidden(true)
        }
      }.buttonStyle(ActionStyle(primary: true)).disabled(host.launch == .connection(nil) || host.input.isEmpty)
        .keyboardShortcut(.defaultAction)
      Button {
        host.chooseFile()
      } label: {
        Label(localCopy("Open invite file"), systemImage: "doc").font(.system(size: 13, weight: .medium))
          .frame(height: 27)
      }
      .buttonStyle(.plain).foregroundStyle(Color.quiet)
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
          Button(localCopy("Join a space…")) { host.show(.join) }.keyboardShortcut("j")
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
