import SwiftUI
import UniformTypeIdentifiers
import VisionKit

struct Brand: View {
  var body: some View {
    HStack(spacing: 8) {
      CoronaMark().frame(width: 30, height: 30)
      Text("Corona").font(.title2.weight(.semibold)).tracking(-0.7)
    }
  }
}

struct Avatar: View {
  let name: String
  let id: Int
  var size: CGFloat = 36
  var body: some View {
    let color: [Color] = [.coronaPearl, .mint, .cyan, .indigo, .pink, .yellow]
    let tint = color[id % color.count]
    let letters = name.split(separator: " ").prefix(2).compactMap(\.first)
    Text(String(letters).uppercased()).font(.caption.bold()).lineLimit(1)
      .foregroundStyle(tint).frame(width: size, height: size).background(
        tint.opacity(0.17), in: Circle()
      ).accessibilityHidden(true)
  }
}

@main
struct CoronaApp: App {
  @StateObject private var hub = Hub()
  @Environment(\.scenePhase) private var phase
  var body: some Scene {
    WindowGroup {
      Group {
        if hub.session == nil {
          SignIn()
        } else if !hub.online && hub.group == nil {
          VStack(alignment: .leading, spacing: 18) {
            Brand()
            Spacer()
            Image(systemName: "wifi.slash").font(.largeTitle).foregroundStyle(Color.coronaPearl)
            Text(localCopy("Waiting for your server")).font(.largeTitle.weight(.medium))
            Text(hub.api.endpoint).textSelection(.enabled).font(.headline)
            Text(
              localCopy(
                "Check that the host is running and reachable. For Nearby, connect to the same network. Corona will retry automatically."
              )
            ).foregroundStyle(Color.quiet)
            Spacer()
            Button(localCopy("Sign out"), action: hub.logout).frame(minHeight: 44)
          }.padding(28).frame(maxWidth: 570).frame(maxWidth: .infinity).background(Color.coal)
        } else {
          Products()
        }
      }
      .environmentObject(hub)
      .tint(.coronaPearl).preferredColorScheme(.dark)
      .task(id: (phase == .active ? "1" : "0") + (hub.session?.token ?? "")) {
        if phase == .active { await hub.stream() }
      }
      .alert(
        "Corona",
        isPresented: Binding(
          get: { hub.error != nil && hub.sheet == nil },
          set: { if !$0 { Task { @MainActor in hub.error = nil } } })
      ) {
        Button("OK") {}
      } message: {
        Text(hub.error ?? "")
      }
    }
  }
}
enum Sheet: Identifiable {
  case space, channel, invite, members, account, join
  case link(String)
  case event(Gathering)
  case plan
  case share(URL)
  case edit(Post)
  case editGroup
  var id: String {
    switch self {
    case .space: return "space"
    case .channel: return "channel"
    case .invite: return "invite"
    case .members: return "members"
    case .account: return "account"
    case .join: return "join"
    case .link: return "link"
    case .event(let event): return "event\(event.id)"
    case .plan: return "plan"
    case .share(let url): return url.absoluteString
    case .edit(let post): return "edit\(post.id)"
    case .editGroup: return "edit-group"
    }
  }
}
struct SignIn: View {
  @EnvironmentObject var hub: Hub
  @State private var address = ""
  @State private var scanning = false
  @State private var health: Health?
  @State private var name = ""
  @State private var handle = ""
  @State private var password = ""
  @State private var invite = ""
  @State private var group = ""
  @State private var setup = ""
  @State private var registering = false
  @State private var working = false
  @FocusState private var addressFocused: Bool
  private var creating: Bool { registering || health?.needsSetup == true }
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 15) {
          if health == nil {
            Glow().accessibilityHidden(true).frame(height: 208)
            Text(localCopy("Your people,\nin one place.")).font(
              .system(.largeTitle, design: .default, weight: .medium)
            ).tracking(-1.3)
            Text(
              localCopy("Paste a link or enter a server address.")
            ).foregroundStyle(Color.quiet)
            entry(localCopy("Server or invitation"), value: $address, kind: .URL).keyboardType(.URL).focused(
              $addressFocused
            ).onSubmit { connect() }
            Primary(localCopy("Continue"), system: "arrow.right") { connect() }.disabled(
              working || address.isEmpty)
            if DataScannerViewController.isSupported {
              Button(localCopy("Scan a code"), systemImage: "qrcode.viewfinder") { scanning = true }
                .frame(maxWidth: .infinity, minHeight: 44)
            }
            #if targetEnvironment(simulator)
              Button(Credential.fixture ? localCopy("Local test server") : localCopy("Connect to Corona on this Mac")) {
                address = Credential.fixture ? "http://127.0.0.1:7480" : "http://127.0.0.1:7474"
                connect()
              }.frame(maxWidth: .infinity, minHeight: 44)
            #endif
          } else if let health {
            Button {
              self.health = nil
              password = ""
              invite = ""
            } label: {
              Label(Service(origin: address).endpoint, systemImage: "chevron.left").lineLimit(1)
            }
            Text(
              health.demo
                ? localCopy("Explore Corona")
                : health.needsSetup
                  ? localCopy("Start a space") : registering ? localCopy("Join the group") : localCopy("Welcome back")
            ).font(.largeTitle.bold())
            if health.demo {
              Glow().frame(height: 220).accessibilityHidden(true)
              Text(localCopy("Try a sample group. Changes disappear when the demo server stops."))
                .foregroundStyle(Color.quiet)
              Primary(localCopy("Open demo"), system: "arrow.right") { authenticate(demo: true) }
            } else {
              if creating {
                if health.setupCodeRequired { entry(localCopy("Server setup code"), value: $setup) }
                if health.needsSetup {
                  entry(localCopy("Space name"), value: $group)
                } else {
                  entry(localCopy("Invitation code"), value: $invite)
                }
                entry(localCopy("Your name"), value: $name, kind: .name)
              }
              entry(localCopy("Handle"), value: $handle, kind: .username)
              SecureField(creating ? localCopy("Passphrase, 10+ characters") : localCopy("Passphrase"), text: $password)
                .textContentType(creating ? .newPassword : .password).submitLabel(.done).padding()
                .background(Color.raised, in: RoundedRectangle(cornerRadius: 15))
              if creating && !password.isEmpty && password.count < 10 {
                Text(localCopy("Use at least 10 characters.")).font(.footnote).foregroundStyle(Color.coronaPearl)
              }
              Primary(creating ? localCopy("Create account") : localCopy("Sign in"), system: "arrow.right") {
                authenticate(demo: false)
              }
              .disabled(
                working || password.isEmpty || handle.isEmpty
                  || (creating && (password.count < 10 || name.isEmpty)))
              if !health.needsSetup {
                Button(registering ? localCopy("I already have an account") : localCopy("Use an invitation")) {
                  registering.toggle()
                }.frame(maxWidth: .infinity, minHeight: 44)
              }
            }
          }
          if working { ProgressView().frame(maxWidth: .infinity) }
        }.frame(maxWidth: 510, alignment: .leading).padding(24).frame(maxWidth: .infinity)
      }.background(Color.coal).scrollDismissesKeyboard(.interactively)
        .toolbar { ToolbarItem(placement: .principal) { Brand().fixedSize() } }
        .sheet(isPresented: $scanning) {
          NavigationStack {
            CodeReader(
              found: { value in
                address = value
                scanning = false
                connect()
              },
              cancelled: {
                scanning = false
                hub.error = localCopy("Camera unavailable. Paste the connection code instead.")
              }
            ).navigationTitle(localCopy("Scan a Corona code")).navigationBarTitleDisplayMode(.inline)
              .toolbar { Button(localCopy("Cancel")) { scanning = false } }
          }
        }
    }
  }
  func entry(_ title: String, value: Binding<String>, kind: UITextContentType? = nil) -> some View {
    TextField(title, text: value).textInputAutocapitalization(.never).autocorrectionDisabled()
      .textContentType(kind)
      .padding().background(Color.raised, in: RoundedRectangle(cornerRadius: 15))
  }
  func connect() {
    working = true
    addressFocused = false
    hub.run {
      defer { working = false }
      let (origin, code) = try Service.address(address)
      let status: Health = try await Service(origin: origin).fetch("/status")
      guard status.name == "Corona" else { throw AppIssue(localCopy("Check the server address.")) }
      address = origin
      invite = code
      health = status
      registering = !code.isEmpty
      #if targetEnvironment(simulator)
        if Credential.fixture, origin == "http://127.0.0.1:7480", status.demo,
          let local = status.localTest,
          !local.isEmpty
        {
          address = try Service.address(local).0
        }
      #endif
    }
  }
  func authenticate(demo: Bool) {
    working = true
    hub.run {
      defer { working = false }
      try await hub.signIn(
        address, path: demo ? "/demo" : creating ? "/register" : "/login",
        fields: [
          "name": name, "handle": handle, "password": password, "space": group, "invite": invite,
          "setup": setup,
        ])
      if !creating && !invite.isEmpty && !demo {
        let joined: NewID = try await hub.api.fetch("/join", "POST", ["invite": invite])
        try await hub.reload(joined.id)
      }
    }
  }
}
private struct PearlPress: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) var reduced
  @Environment(\.isEnabled) var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, 16).frame(minHeight: 52)
      .background(Color.coronaPearl, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .foregroundStyle(Color.coal)
      .opacity(enabled ? 1 : 0.46)
      .scaleEffect(configuration.isPressed && !reduced ? 0.976 : 1)
      .animation(reduced ? nil : .snappy(duration: 0.2), value: configuration.isPressed)
  }
}
struct Primary: View {
  let text: String
  let system: String
  let action: () -> Void
  init(_ text: String, system: String, action: @escaping () -> Void) {
    self.text = text
    self.system = system
    self.action = action
  }
  var body: some View {
    Button(action: action) {
      HStack {
        Text(text)
        Image(systemName: system)
      }.font(.headline).frame(maxWidth: .infinity, minHeight: 40)
    }.buttonStyle(PearlPress())
  }
}
struct Products: View {
  @EnvironmentObject var h: Hub
  @State private var pick = false
  var body: some View {
    TabView(selection: $h.tab) {
      NavigationStack { Spaces() }.tabItem { Label(localCopy("Spaces"), systemImage: "circle.hexagongrid") }
        .tag(0)
      NavigationStack { Chat() }.tabItem {
        Label(localCopy("Chat"), systemImage: "bubble.left.and.bubble.right")
      }.tag(1)
      NavigationStack { Drive() }.tabItem { Label(localCopy("Drive"), systemImage: "folder") }.tag(2)
      NavigationStack { Events() }.tabItem { Label(localCopy("Events"), systemImage: "calendar") }.tag(3)
      NavigationStack { PhoneCalls() }.tabItem { Label(localCopy("Calls"), systemImage: "phone") }.badge(
        h.calls.count
      ).tag(4)
    }.tint(Color.products[h.tab]).onChange(of: h.tab) { _, v in
      if v == 1 {
        h.run { try await h.refreshChat() }
      } else if v == 0 && h.needsGroupSync {
        h.run { try await h.reload() }
      }
    }
    .safeAreaInset(edge: .top) {
      if !h.online {
        HStack {
          Label(localCopy("Reconnecting…"), systemImage: "wifi.slash")
          Spacer()
          Button(localCopy("Sign out")) { h.logout() }
        }
        .padding(12).background(Color.raised)
      }
    }
    .environment(\.uploadAction, { pick = true })
    .fileImporter(isPresented: $pick, allowedContentTypes: [.item]) { result in
      h.run {
        let target = h.tab == 1 ? h.room : h.group?.rooms.first?.id ?? 0
        h.busy = true
        defer { h.busy = false }
        try await h.upload(result.get(), to: target)
      }
    }
    .overlay(alignment: .top) {
      if h.busy { ProgressView().padding().background(.ultraThinMaterial, in: Circle()) }
    }
    .fullScreenCover(item: $h.call) { route in
      RoomPage(route: route, exit: { h.call = nil })
        .background(Color.coal)
        .onDisappear { h.run { await h.getCalls() } }
    }
    .sheet(isPresented: $h.find) { FindInSpace().environmentObject(h) }
    .sheet(item: $h.sheet) { route in
      if case .share(let url) = route {
        Share(url: url)
      } else {
        Panel(route: route).environmentObject(h)
      }
    }
  }
}
struct UploadKey: EnvironmentKey { static let defaultValue: () -> Void = {} }
extension EnvironmentValues {
  var uploadAction: () -> Void {
    get { self[UploadKey.self] }
    set { self[UploadKey.self] = newValue }
  }
}
struct Share: UIViewControllerRepresentable {
  let url: URL
  func makeUIViewController(context: Context) -> UIActivityViewController {
    let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
    controller.completionWithItemsHandler = { _, _, _, _ in
      if url.isFileURL, url.path.hasPrefix(FileManager.default.temporaryDirectory.path) {
        try? FileManager.default.removeItem(at: url)
      }
    }
    return controller
  }
  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
