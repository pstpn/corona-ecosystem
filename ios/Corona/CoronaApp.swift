import SwiftUI
import UniformTypeIdentifiers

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
    let colors: [Color] = [.coronaPearl, .bloom, .lagoon, .iris, .fern]
    let tint = colors[abs(id % colors.count)]
    let letters = name.split(separator: " ").prefix(2).compactMap(\.first)
    Text(String(letters).uppercased()).font(.caption.bold()).lineLimit(1)
      .minimumScaleFactor(0.5)
      .foregroundStyle(tint).frame(width: size, height: size).background(
        tint.opacity(0.17), in: Circle()
      ).accessibilityHidden(true)
  }
}

@main
struct CoronaApp: App {
  @UIApplicationDelegateAdaptor(PhoneAlerts.self) private var alerts
  @StateObject private var hub = Hub()
  @Environment(\.scenePhase) private var phase
  private var activityID: String { (phase == .active ? "1" : "0") + (hub.session?.token ?? "") }
  private var showingError: Binding<Bool> {
    Binding<Bool>(get: { hub.error != nil && hub.sheet == nil }, set: { visible in if !visible { hub.error = nil } })
  }
  // Recover a missed invitation even if the event stream is stalled.
  @MainActor private func checkIncoming() async {
    guard phase == .active, hub.session != nil else { return }
    while !Task.isCancelled {
      do { try await Task.sleep(for: .seconds(6)) } catch { return }
      if hub.call == nil && alerts.ringing { await hub.getCalls() }
    }
  }
  @ViewBuilder private var content: some View {
    Group {
      if hub.session == nil {
        SignIn()
      } else if !hub.online && hub.group == nil && hub.call == nil {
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
          CinemaButton()
          Button(localCopy("Sign out"), action: hub.logout).frame(minHeight: 44)
        }.padding(28).frame(maxWidth: 570).frame(maxWidth: .infinity).background(Color.coal)
      } else if !hub.resolvedSpaces && hub.group == nil && hub.call == nil {
        VStack(spacing: 20) {
          Brand()
          ProgressView(localCopy("Connecting…")).tint(Color.coronaPearl)
          Text(hub.api.endpoint).font(.subheadline).foregroundStyle(Color.quiet)
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.coal)
      } else {
        Products()
      }
    }
  }
  var body: some Scene {
    WindowGroup {
      content
        .environmentObject(hub)
        .environmentObject(alerts)
        .tint(.coronaPearl).preferredColorScheme(.dark)
        .task(id: activityID) {
          alerts.attach(hub)
          if phase != .active { alerts.stopChime() }
          if phase == .active { await hub.stream() }
        }
        .task(id: activityID) { await checkIncoming() }
        .alert("Corona", isPresented: showingError) {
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
struct TouchFeedback: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) private var reduced
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.77 : 1)
      .scaleEffect(configuration.isPressed && !reduced ? 0.975 : 1)
      .animation(reduced ? nil : .snappy(duration: CoronaStyle.response), value: configuration.isPressed)
  }
}

struct PearlPress: ButtonStyle {
  @Environment(\.accessibilityReduceMotion) var reduced
  @Environment(\.isEnabled) var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, CoronaStyle.inset).frame(minHeight: CoronaStyle.minimumTarget + CoronaStyle.compact)
      .background(Color.coronaPearl, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
      .foregroundStyle(Color.coal)
      .opacity(enabled ? 1 : 0.46)
      .scaleEffect(configuration.isPressed && !reduced ? 0.976 : 1)
      .animation(reduced ? nil : .snappy(duration: CoronaStyle.response), value: configuration.isPressed)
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
  @Environment(\.accessibilityReduceMotion) private var reduceCallMotion
  @Environment(\.dynamicTypeSize) private var textSize
  @EnvironmentObject var h: Hub
  @State private var pick = false
  var body: some View {
    VStack(spacing: 0) {
      if let call = h.call, h.minimized {
        let action = Text(localCopy("Return to call")).font(.subheadline.weight(.medium))
        Button {
          h.minimized = false
        } label: {
          HStack(spacing: 10) {
            Image(systemName: "phone.fill")
            VStack(alignment: .leading, spacing: 1) {
              Text(call.name).lineLimit(1).truncationMode(.middle)
              if textSize.isAccessibilitySize { action }
            }.frame(maxWidth: .infinity, alignment: .leading)
            if !textSize.isAccessibilitySize { action.layoutPriority(1) }
          }.font(.headline).padding(.horizontal, 16).frame(minHeight: 48).contentShape(Rectangle())
        }.buttonStyle(TouchFeedback()).foregroundStyle(Color.fern).background(Color.coal, ignoresSafeAreaEdges: [])
          .accessibilityLabel(localCopy("Return to call"))
          .accessibilityValue(call.name)
      }
      TabView(selection: $h.tab) {
        NavigationStack { Spaces().id(h.group?.space.id) }.tabItem {
          Label(localCopy("Spaces"), systemImage: "circle.hexagongrid")
        }.tag(0)
        NavigationStack { Chat() }.tabItem {
          Label(localCopy("Chat"), systemImage: "bubble.left.and.bubble.right")
        }.badge(h.group?.space.unread ?? 0).tag(1)
        NavigationStack { Drive().id(h.group?.space.id) }.tabItem {
          Label(localCopy("Drive"), systemImage: "folder")
        }.tag(2)
        NavigationStack { Events() }.tabItem { Label(localCopy("Events"), systemImage: "calendar") }.tag(3)
        NavigationStack { PhoneCalls() }.tabItem { Label(localCopy("Calls"), systemImage: "phone") }.badge(
          h.calls.count
        ).tag(4)
      }.tint(Color.products[h.tab]).onChange(of: h.tab) { _, v in
        if v == 1 && h.locate == nil {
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
      .fullScreenCover(item: $h.photo) { item in
        PhotoViewer(photo: item).environmentObject(h)
      }
      .fileImporter(isPresented: $pick, allowedContentTypes: [.item]) { result in
        h.run {
          let target = h.tab == 1 ? h.room : h.group?.rooms.first?.id ?? 0
          h.busy = true
          defer { h.busy = false }
          try await h.upload(result.get(), to: target)
        }
      }
      .overlay(alignment: .top) {
        if h.busy { ProgressView().padding().background(.ultraThinMaterial, in: Circle()).transition(.opacity) }
        if h.sheet == nil && !h.switching && !h.find { CallBanner() }
      }
      .sheet(isPresented: $h.switching, onDismiss: h.finishPicker) {
        SpacePicker().overlay(alignment: .top) { CallBanner() }.environmentObject(h)
      }

    }
    .accessibilityHidden(h.call != nil && !h.minimized)
    .overlay {
      // Retain the same WebView and its tracks while navigating the workspace.
      if let route = h.call {
        RoomPage(route: route, minimized: $h.minimized, exit: { h.call = nil })
          .id(route.endpoint)
          .background(Color.coal)
          .allowsHitTesting(!h.minimized)
          .accessibilityHidden(h.minimized)
          .opacity(h.minimized ? 0 : 1)
          .scaleEffect(h.minimized && !reduceCallMotion ? 0.93 : 1, anchor: .top)
          .offset(y: h.minimized && !reduceCallMotion ? -42 : 0)
          .animation(reduceCallMotion ? nil : .timingCurve(0.16, 0.88, 0.25, 1, duration: 0.39), value: h.minimized)
          .sensoryFeedback(.selection, trigger: h.minimized) { wasMinimized, minimized in
            wasMinimized && !minimized
          }
          .onChange(of: h.minimized, initial: true) { _, minimized in
            guard !minimized else { return }
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
          }
          .onDisappear {
            h.alerts?.ended()
            h.run { await h.getCalls() }
          }
      }
    }
    .sheet(isPresented: $h.find) { FindInSpace().overlay(alignment: .top) { CallBanner() }.environmentObject(h) }
    .sheet(item: $h.sheet) { route in
      if case .share(let url) = route {
        Share(url: url)
      } else {
        Panel(route: route).overlay(alignment: .top) { CallBanner() }.environmentObject(h)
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
  var cleanup = true
  func makeUIViewController(context: Context) -> UIActivityViewController {
    let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
    controller.completionWithItemsHandler = { _, _, _, _ in
      if cleanup { removeDownload(url) }
    }
    return controller
  }
  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
