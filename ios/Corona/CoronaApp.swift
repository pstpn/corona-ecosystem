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
  @State private var cinemaOpen = false
  @State private var confirmLogout = false
  @Environment(\.scenePhase) private var phase
  private var activityID: String { (phase == .active ? "1" : "0") + (hub.session?.token ?? "") }
  private var showingError: Binding<Bool> {
    Binding(
      get: { hub.error != nil && hub.sheet == nil && !hub.find && !hub.switching && hub.photo == nil && !cinemaOpen },
      set: { visible in if !visible { hub.error = nil } })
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
        GeometryReader { bounds in
          ScrollView {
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
              Primary(localCopy("Try again"), system: "arrow.clockwise", action: hub.retryConnection)
                .disabled(hub.reconnecting)
              CinemaButton()
              Button {
                confirmLogout = true
              } label: {
                Text(localCopy("Sign out")).frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
              }
              .confirmationDialog(localCopy("Sign out?"), isPresented: $confirmLogout, titleVisibility: .visible) {
                Button(localCopy("Sign out"), role: .destructive, action: hub.logout)
              }
            }.padding(28).frame(maxWidth: 570).frame(maxWidth: .infinity, minHeight: bounds.size.height)
          }.background(Color.coal)
        }
      } else if !hub.resolvedSpaces && hub.group == nil && hub.call == nil {
        VStack(spacing: 20) {
          Brand()
          ProgressView(localCopy("Connecting…")).tint(Color.coronaPearl)
          Text(hub.api.endpoint).font(.subheadline).foregroundStyle(Color.quiet)
          CinemaButton()
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.coal)
      } else {
        Products()
      }
    }
  }
  var body: some Scene {
    WindowGroup {
      // Keep the presentation alive when a connection attempt completes
      // or fails while the phones are already watching offline.
      ZStack { content }
        .environment(\.presentCinema, { cinemaOpen = true })
        .fullScreenCover(isPresented: $cinemaOpen) { NearbyCinema() }
        .environmentObject(hub)
        .environmentObject(alerts)
        .tint(.coronaPearl).preferredColorScheme(.dark)
        .task(id: activityID + ":\(hub.reconnectAttempt)") {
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
  case member(Member)
  case link(String)
  case event(Gathering)
  case plan
  case share(URL)
  case editGroup
  var id: String {
    switch self {
    case .space: return "space"
    case .channel: return "channel"
    case .invite: return "invite"
    case .members: return "members"
    case .member(let person): return "member\(person.id)"
    case .account: return "account"
    case .join: return "join"
    case .link: return "link"
    case .event(let event): return "event\(event.id)"
    case .plan: return "plan"
    case .share(let url): return url.absoluteString
    case .editGroup: return "edit-group"
    }
  }
}
// The symbol and its hit target stay still. Each new contact replaces the
// previous six rays, and the animator stops as soon as they have faded.
struct ActionRays: View {
  let trigger: Int
  var reach: CGFloat = 25
  var tint: Color = .lagoon

  var body: some View {
    KeyframeAnimator(initialValue: CGFloat(1), trigger: trigger) { progress in
      if progress < 1 {
        let rise = min(1, progress / 0.38)
        let fall = max(0, (progress - 0.38) / 0.62)
        let radius = 9 + 7 * rise + (reach - 16) * fall
        let height = 6 * (0.1 + 0.9 * rise - 0.78 * fall)
        Canvas { context, size in
          context.translateBy(x: size.width / 2, y: size.height / 2)
          context.rotate(by: .degrees(10))
          let ray = CGRect(x: -1.25, y: -radius - height / 2, width: 2.5, height: height)
          let shape = Path(roundedRect: ray, cornerRadius: min(1.25, height / 2))
          for _ in 0..<6 {
            context.fill(shape, with: .color(tint))
            context.rotate(by: .degrees(60))
          }
        }
        .opacity(rise - fall)
      }
    } keyframes: { _ in
      KeyframeTrack(\.self) {
        MoveKeyframe(0)
        LinearKeyframe(1, duration: 0.286, timingCurve: .easeOut)
      }
    }
    .frame(width: 56, height: 56)
    .allowsHitTesting(false).accessibilityHidden(true)
  }
}

private struct PressLight: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.isEnabled) private var enabled
  @Environment(\.scenePhase) private var phase
  @Environment(\.isFocused) private var focused
  @State private var trigger = 0
  let pressed: Bool
  let tint: Color
  var rays = true

  func body(content: Content) -> some View {
    let motion = rays && !reduced && phase == .active && enabled && !focused
    content
      .contentShape(Rectangle())
      .opacity(!enabled ? 0.56 : pressed ? 0.77 : 1)
      .overlay {
        if motion { ActionRays(trigger: trigger, tint: tint) }
      }
      .onChange(of: pressed) { if pressed && motion { trigger &+= 1 } }
  }
}

struct TouchFeedback: ButtonStyle {
  var rays = true

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .frame(minHeight: CoronaStyle.minimumTarget)
      .modifier(
        PressLight(
          pressed: configuration.isPressed, tint: .lagoon,
          rays: rays && configuration.role != .destructive && configuration.role != .cancel))
  }
}

struct PearlPress: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, CoronaStyle.inset).frame(minHeight: CoronaStyle.minimumTarget + CoronaStyle.compact)
      .background(Color.coronaPearl, in: RoundedRectangle(cornerRadius: CoronaStyle.radius, style: .continuous))
      .foregroundStyle(Color.coal)
      .modifier(PressLight(pressed: configuration.isPressed, tint: .coal))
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
// Measure the actual return control while it is behind the live room too.
// This lets the call fold back into it from any window size or type scale.
private struct CallReturnBounds: PreferenceKey {
  static let defaultValue: Anchor<CGRect>? = nil
  static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
    value = nextValue() ?? value
  }
}

private struct ReturnToCall: View {
  let label: String
  let sameChat: Bool
  let restore: () -> Void
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    Button(action: restore) {
      HStack(spacing: CoronaStyle.gap) {
        if sameChat || !type.isAccessibilitySize {
          Image(systemName: "phone.fill").font(.body.weight(.medium)).imageScale(.small)
        }
        let layout =
          type.isAccessibilitySize
          ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
          : AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
        layout {
          if !sameChat {
            Text(label).font(type.isAccessibilitySize ? .footnote.weight(.medium) : .headline)
              .lineLimit(type.isAccessibilitySize ? nil : 2).truncationMode(.middle)
              .fixedSize(horizontal: false, vertical: true)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          Text(localCopy("Return to call")).font(.subheadline.weight(.semibold))
            .foregroundStyle(Color.fern).layoutPriority(1)
        }
      }
      .foregroundStyle(Color.fern)
      .padding(.horizontal, CoronaStyle.inset).padding(.vertical, 4)
      .frame(maxWidth: sameChat ? nil : 720, minHeight: 48)
      .anchorPreference(key: CallReturnBounds.self, value: .bounds) { $0 }
      .frame(maxWidth: .infinity).contentShape(Rectangle())
    }
    .buttonStyle(TouchFeedback())
    .background(Color.fern.opacity(0.08), ignoresSafeAreaEdges: [])
    .accessibilityLabel(localCopy("Return to call")).accessibilityValue(label)
  }
}

// Uniform scaling keeps the picture undistorted. Clip the remaining height
// to the control instead of laying out WebKit at a new size on every frame.
struct CallFold {
  let scale: CGFloat
  let offset: CGSize
  let crop: CGSize

  static func opacity(at progress: Double) -> Double {
    let value = min(1, max(0, progress))
    return 1 - value
  }

  init(area: CGSize, target: CGRect) {
    guard area.width > 0, area.height > 0, !target.isEmpty else {
      scale = 1
      offset = .zero
      crop = .zero
      return
    }
    scale = min(1, max(target.width / area.width, target.height / area.height))
    offset = CGSize(width: target.midX - area.width / 2, height: target.minY)
    crop = CGSize(
      width: max(0, (area.width - target.width / scale) / 2),
      height: max(0, area.height - target.height / scale))
  }
}

private struct CallCrop: Shape {
  let inset: CGSize
  var progress: CGFloat
  var animatableData: CGFloat {
    get { progress }
    set { progress = newValue }
  }
  func path(in rect: CGRect) -> Path {
    Path(
      roundedRect: CGRect(
        x: rect.minX + inset.width * progress, y: rect.minY, width: rect.width - 2 * inset.width * progress,
        height: rect.height - inset.height * progress),
      cornerRadius: 17 * progress, style: .continuous)
  }
}

// The web view stays mounted. Only the surface changes as the call moves
// between its full size and the measured return button.
private struct FoldVisibility: ViewModifier, Animatable {
  var animatableData: Double
  func body(content: Content) -> some View {
    content.opacity(CallFold.opacity(at: animatableData))
  }
}

private struct ActiveRoom: View {
  @EnvironmentObject private var h: Hub
  @Environment(\.accessibilityReduceMotion) private var reduced
  let route: CallDestination
  let fold: CallFold

  var body: some View {
    let folded = h.minimized && !reduced
    RoomPage(route: route, minimized: $h.minimized, exit: { h.call = nil })
      .id(route.endpoint)
      .background(Color.coal)
      .allowsHitTesting(!h.minimized)
      .accessibilityHidden(h.minimized)
      .clipShape(CallCrop(inset: fold.crop, progress: folded ? 1 : 0))
      .scaleEffect(folded ? fold.scale : 1, anchor: .top)
      .offset(folded ? fold.offset : .zero)
      .modifier(FoldVisibility(animatableData: h.minimized ? 1 : 0))
      .animation(
        reduced
          ? nil
          : .timingCurve(CoronaStyle.recordingCurve, duration: 0.225), value: h.minimized
      )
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

enum PanelSource: Hashable { case spaceSearch, chatSearch, account }

extension View {
  @ViewBuilder func panelSource(_ source: PanelSource, in namespace: Namespace.ID) -> some View {
    if #available(iOS 18, *) {
      matchedTransitionSource(id: source, in: namespace)
    } else {
      self
    }
  }

  @ViewBuilder fileprivate func panelTransition(from source: PanelSource?, in namespace: Namespace.ID) -> some View {
    if #available(iOS 18, *), let source {
      navigationTransition(.zoom(sourceID: source, in: namespace))
    } else {
      self
    }
  }
}

// Leave selection, badges, keyboard navigation and reselect behavior to
// TabView. The six-point marker sits on the native bar without taking input.
private struct TabMarker: UIViewRepresentable {
  let index: Int
  let reduced: Bool

  func makeUIView(context: Context) -> AnchorView { AnchorView() }

  func updateUIView(_ view: AnchorView, context: Context) {
    view.index = index
    view.reduced = reduced
    view.setNeedsLayout()
  }

  final class AnchorView: UIView {
    var index = 0
    var reduced = false
    private var last: Int?
    private weak var bar: UITabBar?
    private var animator: UIViewPropertyAnimator?
    private let mark = UIView(frame: CGRect(x: 0, y: 0, width: 6, height: 6))

    private func tabBar(in controller: UIViewController) -> UITabBar? {
      if let tabs = controller as? UITabBarController { return tabs.tabBar }
      for child in controller.children {
        if let result = tabBar(in: child) { return result }
      }
      return nil
    }

    // Floating tab bars can report an empty frame on the item, while their
    // visible button still exposes its localized label and position.
    private func tabCenter(_ title: String, in view: UIView, bar: UITabBar) -> CGFloat? {
      for child in view.subviews where !child.isHidden && child.alpha > 0 {
        if child.isAccessibilityElement, child.accessibilityLabel == title {
          return child.convert(child.bounds, to: bar).midX
        }
        if let center = tabCenter(title, in: child, bar: bar) { return center }
      }
      return nil
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      if window == nil {
        animator?.stopAnimation(true)
        mark.removeFromSuperview()
        bar = nil
        last = nil
      } else {
        setNeedsLayout()
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      guard let window, let root = window.rootViewController else { return }
      if bar == nil { bar = tabBar(in: root) }
      guard let bar, let items = bar.items, items.indices.contains(index), !bar.bounds.isEmpty else { return }
      if mark.superview !== bar {
        mark.backgroundColor = UIColor(red: 1, green: 207 / 255, blue: 145 / 255, alpha: 1)
        mark.layer.cornerRadius = 3
        mark.isUserInteractionEnabled = false
        mark.isAccessibilityElement = false
        bar.addSubview(mark)
      }
      let frame = bar.convert(items[index].accessibilityFrame, from: window.screen.coordinateSpace)
      let slot = bar.effectiveUserInterfaceLayoutDirection == .rightToLeft ? items.count - 1 - index : index
      let available = bar.bounds.inset(by: bar.safeAreaInsets)
      let x = available.minX + available.width * (CGFloat(slot) + 0.5) / CGFloat(items.count)
      let measured = !frame.isEmpty && frame.intersects(bar.bounds)
      let buttonX = items[index].title.flatMap { tabCenter($0, in: bar, bar: bar) }
      let center = CGPoint(
        x: measured ? frame.midX : buttonX ?? x,
        y: min(bar.bounds.maxY - 3, available.maxY + 5))
      guard last != index || mark.center != center || reduced else { return }
      let current = mark.layer.presentation()?.position ?? mark.center
      animator?.stopAnimation(true)
      animator = nil
      defer { last = index }
      guard last != nil, last != index, !reduced else {
        mark.center = center
        mark.alpha = 1
        return
      }
      mark.center = current
      mark.alpha = 0.8
      let move = UIViewPropertyAnimator(
        duration: 0.169, controlPoint1: CGPoint(x: 0.16, y: 0.88), controlPoint2: CGPoint(x: 0.25, y: 1)
      ) { [mark] in
        mark.center = center
        mark.alpha = 1
      }
      animator = move
      move.startAnimation()
    }
  }
}

private struct TabArrival: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduced
  let tab: Int
  let selected: Int
  @State private var direction: CGFloat = 0
  @State private var arrival = 0

  func body(content: Content) -> some View {
    content
      .keyframeAnimator(initialValue: CGFloat(1), trigger: arrival) { [reduced, direction] page, progress in
        let travel = reduced ? 0 : 1 - progress
        page.opacity(1 - 0.45 * travel).offset(x: 3 * direction * travel)
      } keyframes: { _ in
        KeyframeTrack(\.self) {
          MoveKeyframe(0)
          LinearKeyframe(1, duration: 0.128, timingCurve: CoronaStyle.recordingCurve)
        }
      }
      .onChange(of: selected) { old, new in
        guard tab == new, !reduced else { return }
        direction = old < new ? -1 : 1
        arrival &+= 1
      }
  }
}

struct Products: View {
  @EnvironmentObject var h: Hub
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Namespace private var panels
  @State private var showReconnect = false
  @State private var searchResult: (SpaceContext, SearchAnswer.Match)?
  private func finishSearch() {
    defer { searchResult = nil }
    guard let (scope, match) = searchResult else {
      h.context.dismissedPanel += 1
      return
    }
    guard scope === h.context, h.call == nil || h.minimized else { return }
    h.openSearchResult(match)
  }
  var body: some View {
    VStack(spacing: 0) {
      if let call = h.call {
        let visibleRoom = h.tab == 1 && !h.context.chatTitleHidden ? h.current : h.tab == 4 ? h.selectedCallRoom : nil
        let sameRoom = visibleRoom.map { h.callEntry(for: $0) == .restore } ?? false
        ReturnToCall(label: call.returnLabel, sameChat: sameRoom) {
          h.minimized = false
        }
      }
      TabView(selection: Binding(get: { h.tab }, set: h.selectTab)) {
        NavigationStack { Spaces(panels: panels).id(h.group?.space.id) }
          .modifier(TabArrival(tab: 0, selected: h.tab)).tabItem {
            Label(localCopy("Spaces"), systemImage: "circle.hexagongrid")
          }.tag(0)
        NavigationStack { Chat(panels: panels) }.modifier(TabArrival(tab: 1, selected: h.tab)).tabItem {
          Label(localCopy("Chat"), systemImage: "bubble.left.and.bubble.right")
        }.badge(h.group?.space.unread ?? 0).tag(1)
        NavigationStack { Drive(context: h.context).id(h.group?.space.id) }
          .modifier(TabArrival(tab: 2, selected: h.tab)).tabItem {
            Label(localCopy("Drive"), systemImage: "folder")
          }.tag(2)
        NavigationStack { Events(context: h.context).id(h.group?.space.id) }
          .modifier(TabArrival(tab: 3, selected: h.tab))
          .tabItem { Label(localCopy("Events"), systemImage: "calendar") }.tag(3)
        NavigationStack { PhoneCalls() }.modifier(TabArrival(tab: 4, selected: h.tab))
          .tabItem { Label(localCopy("Calls"), systemImage: "phone") }.badge(
            h.calls.count
          ).tag(4)
      }
      .background { TabMarker(index: h.tab, reduced: reduced).allowsHitTesting(false).accessibilityHidden(true) }
      .tint(Color.products[h.tab]).onChange(of: h.tab) { _, v in
        if v == 1 && h.locate == nil {
          h.run { try await h.refreshChat() }
        } else if v == 0 && h.needsGroupSync {
          h.run { try await h.reload() }
        }
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        if showReconnect {
          HStack(spacing: CoronaStyle.gap) {
            Label(localCopy("Reconnecting…"), systemImage: "wifi.slash").foregroundStyle(Color.quiet)
              .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: h.retryConnection) {
              Text(localCopy("Try again")).fontWeight(.semibold)
                .frame(minHeight: CoronaStyle.minimumTarget).contentShape(Rectangle())
            }.disabled(h.reconnecting)
          }
          .font(.subheadline).padding(.horizontal, CoronaStyle.inset).background(Color.raised)
        }
      }
      .task(id: h.online) {
        // Avoid pushing the reading position down for a brief handoff.
        if !h.online {
          do { try await Task.sleep(for: .milliseconds(850)) } catch { return }
        }
        if !Task.isCancelled { showReconnect = !h.online }
      }
      .fullScreenCover(item: $h.photo) { item in
        PhotoViewer(photo: item).environmentObject(h)
      }
      .sheet(item: $h.attachment, onDismiss: { h.context.dismissedPanel += 1 }) { request in
        AttachmentPanel(request: request).overlay(alignment: .top) { CallBanner() }.environmentObject(h)
      }
      .overlay(alignment: .top) {
        if h.busy && h.attachment == nil {
          ProgressView().padding().background(.ultraThinMaterial, in: Circle()).transition(.opacity)
        }
        if h.sheet == nil && !h.switching && !h.find && h.attachment == nil { CallBanner() }
      }
      .sheet(isPresented: $h.switching, onDismiss: h.finishPicker) {
        SpacePicker().overlay(alignment: .top) { CallBanner() }.environmentObject(h)
      }

    }
    .accessibilityHidden(h.call != nil && !h.minimized)
    .overlayPreferenceValue(CallReturnBounds.self) { target in
      GeometryReader { proxy in
        if let route = h.call {
          let bounds = target.map { proxy[$0] } ?? .zero
          ActiveRoom(route: route, fold: CallFold(area: proxy.size, target: bounds))
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
      }
      .allowsHitTesting(h.call != nil && !h.minimized)
      .ignoresSafeArea(.keyboard)
    }
    .sheet(isPresented: $h.find, onDismiss: finishSearch) {
      FindInSpace(context: h.context) { result in
        searchResult = (h.context, result)
        h.find = false
      }.overlay(alignment: .top) { CallBanner() }.environmentObject(h)
        .panelTransition(from: reduced ? nil : h.tab == 1 ? .chatSearch : .spaceSearch, in: panels)
    }
    .sheet(item: $h.sheet) { route in
      if case .share(let url) = route {
        Share(url: url)
      } else {
        Panel(route: route).overlay(alignment: .top) { CallBanner() }.environmentObject(h)
          .panelTransition(from: !reduced && route.id == "account" && h.tab == 0 ? .account : nil, in: panels)
      }
    }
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
