import AVFoundation
import SwiftUI
import WebKit

extension Color {
  static let lagoon = Color(red: 0.514, green: 0.812, blue: 1)
  static let fern = Color(red: 0.412, green: 0.894, blue: 0.718)
  static let bloom = Color(red: 1, green: 0.616, blue: 0.686)
  static let iris = Color(red: 0.643, green: 0.686, blue: 1)
  static let products: [Color] = [.coronaPearl, .lagoon, .fern, .bloom, .iris]
}

struct LiveRoom: Decodable, Identifiable {
  struct Person: Decodable { let name: String }
  let id: String
  let room, space: Int
  let label: String
  let peers: [Person]
  let incoming: CallOffer?
}
struct Roster: Decodable {
  let calls: [LiveRoom]
  let ringEnabled: Bool?
  let missed: [MissedCall]?
  let now: Double?
}
// CallKit can activate audio before or after the room finishes loading.
@MainActor final class SystemCallAudio {
  private(set) var active = false
  var onActivation: (() -> Void)?
  func setActive(_ value: Bool) {
    active = value
    if value { onActivation?() }
  }
}

struct CallDestination: Identifiable {
  let id: Int
  let name: String
  let endpoint: String
  let transport: Service
  var mode: String = "audio"
  var invite: String?
  var systemAudio: SystemCallAudio?
}
enum CallEntry { case open, restore, unavailable }

extension Hub {
  private func callEndpoint(_ room: Room) -> String { "\(base)/rooms/\(room.id)/call" }

  func callEntry(at endpoint: String) -> CallEntry {
    guard let call else { return .open }
    return call.endpoint == endpoint ? .restore : .unavailable
  }
  func callEntry(for room: Room) -> CallEntry {
    if call == nil && paused { return .unavailable }
    return callEntry(at: callEndpoint(room))
  }
  // Only an exact match may reveal the existing WebView, even after a space switch.
  func handleExistingCall(at endpoint: String) -> Bool {
    let entry = callEntry(at: endpoint)
    if entry == .restore { minimized = false }
    return entry != .open
  }

  func cancelIncoming(_ id: String) {
    guard incoming?.incoming?.id == id else { return }
    callRevision += 1
    incoming = nil
    alerts?.silence()
  }
  func getCalls() async {
    // A lock-screen answer can arrive before the first space finishes loading.
    guard session != nil else {
      calls = []
      return
    }
    callRevision += 1
    let revision = callRevision
    let client = api
    guard let roster: Roster = try? await client.fetch("/calls"), revision == callRevision,
      session?.token == client.token
    else { return }
    calls = roster.calls
    serverRings = roster.ringEnabled ?? (roster.missed != nil)
    missed = roster.missed ?? []
    let now = roster.now ?? Date().timeIntervalSince1970 * 1000
    let next = call == nil && alerts?.ringing != false ? calls.first(where: { ($0.incoming?.expires ?? 0) > now }) : nil
    if incoming?.incoming?.id != next?.incoming?.id {
      incoming = next
      alerts?.ring(next, now: now)
    } else if next != nil {
      alerts?.resumeRinging()
    }
    alerts?.updateSystemCall(roster)
  }
  func openCall(_ room: Room, mode: String = "audio") {
    let endpoint = callEndpoint(room)
    if handleExistingCall(at: endpoint) { return }
    if paused {
      error = localCopy("Resume the conversation to start a call.")
      return
    }
    let title = direct ? group?.space.name ?? room.name : "#" + room.name
    incoming = nil
    alerts?.silence()
    call = CallDestination(
      id: room.id, name: title, endpoint: endpoint, transport: api, mode: mode)
  }
}
struct RoomChoices: View {
  let rooms: [Room]
  let selected: Int
  let choose: (Int) -> Void

  var body: some View {
    ForEach(rooms) { room in
      Button {
        if room.id != selected { choose(room.id) }
      } label: {
        if room.id == selected {
          Label("# " + room.name, systemImage: "checkmark")
        } else {
          Text("# " + room.name)
        }
      }
    }
  }
}

// The same four harmonics used by the web and Android call header.
private struct CallRibbon: View {
  let active: Bool
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @State private var visible = false
  private static let palette = [
    Color(red: 0.47, green: 0.76, blue: 1), Color(red: 0.36, green: 0.62, blue: 0.95),
    Color(red: 0.85, green: 0.92, blue: 1), Color(red: 0.71, green: 0.68, blue: 1),
    Color(red: 0.63, green: 0.56, blue: 0.93),
  ]
  var body: some View {
    let animate = active && visible && phase == .active && !reduced
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !animate)) { clock in
      Canvas(opaque: false, rendersAsynchronously: true) { context, size in
        let time = animate ? clock.date.timeIntervalSinceReferenceDate * 0.75 : 0.1
        Self.draw(context: &context, size: size, time: time)
      }
    }.mask(
      LinearGradient(
        stops: [
          .init(color: .clear, location: 0), .init(color: .white, location: 0.1), .init(color: .white, location: 0.9),
          .init(color: .clear, location: 1),
        ], startPoint: .leading, endPoint: .trailing)
    )
    .background(
      EllipticalGradient(
        colors: [Self.palette[1].opacity(0.10), .clear], center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5
      )
    )
    .frame(maxWidth: 580).aspectRatio(3.55, contentMode: .fit)
    .onAppear { visible = true }.onDisappear { visible = false }.accessibilityHidden(true)
  }
  private struct Column {
    let x, y, a, b, c, k: Double
    func point(_ weight: SIMD4<Double>) -> CGPoint {
      let offset = SIMD4(a, b, c, k) * weight
      return CGPoint(x: x, y: y + offset.sum())
    }
  }
  private static func draw(context: inout GraphicsContext, size: CGSize, time t: Double) {
    let w = Double(size.width)
    let h = Double(size.height)
    let tau = 2 * Double.pi
    let length = w
    let peak = min(h * 0.395, length * 0.36)
    guard length > 0, h > 0 else { return }
    let steps = min(120, max(56, Int(length / 4)))
    var cols = [Column]()
    cols.reserveCapacity(steps + 1)
    for i in 0...steps {
      let u = Double(i) / Double(steps)
      let flow = tau * u - t * 0.84
      let spread = pow(max(0, sin(Double.pi * u)), 0.73) * peak
      let theta = tau * u * 1.55 + 1.13 * sin(flow * 0.88 + t * 0.38) + t * 0.63 + 0.52 * sin(10.2 * u - t * 0.64)
      let bend = 2.5 * theta - t * 0.35
      let amp = spread * (0.67 + 0.16 * cos(17 * u - t * 0.78) + 0.09 * sin(u * 9 + t * 0.58))
      let y = h * 0.5 + spread * 0.134 * sin(flow * 1.6)
      let a = amp * 0.8 * sin(theta)
      let b = amp * (0.8 * cos(theta) + 0.114 * sin(bend))
      let c = amp * (0.133 * sin(2.6 * theta + t * 0.28) + 0.114 * cos(bend))
      cols.append(Column(x: u * length, y: y, a: a, b: b, c: c, k: amp * 0.165 * cos(u * 11.4 + t * 0.81)))
    }
    let fill = GraphicsContext.Shading.linearGradient(
      Gradient(colors: palette), startPoint: .zero, endPoint: CGPoint(x: w, y: 0))
    context.blendMode = .plusLighter
    for j in 0...28 {
      let n = Double(j) / 28
      let phase = n * tau + 0.3 * sin(n * tau * 2 - t * 0.32) + t * 0.29
      let weights = SIMD4(cos(phase), sin(phase), sin(phase * 3.1), 2 * n - 1)
      var path = Path()
      path.move(to: cols[0].point(weights))
      for q in cols.dropFirst() { path.addLine(to: q.point(weights)) }
      let light = 0.5 + 0.5 * cos(n * 4 * Double.pi + t * 0.55)
      context.opacity = 0.16 + 0.30 * light * light * light
      context.stroke(path, with: fill, lineWidth: 0.9)
      if j % 8 == 2 {
        let p = (t * 0.095 + Double(j) * 0.47).truncatingRemainder(dividingBy: 1) * Double(steps)
        let i = Int(p)
        let a = cols[i].point(weights)
        let b = cols[i + 1].point(weights)
        let f = p - Double(i)
        let center = CGPoint(x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y))
        context.opacity = 0.68 * sin(p / Double(steps) * Double.pi)
        context.fill(
          Path(ellipseIn: CGRect(x: center.x - 8, y: center.y - 8, width: 16, height: 16)),
          with: .radialGradient(
            Gradient(colors: [.white, palette[0].opacity(0.2), .clear]), center: center, startRadius: 0, endRadius: 8))
      }
    }
  }
}

struct PhoneCalls: View {
  @EnvironmentObject var h: Hub
  @State private var choice: Int?
  @ViewBuilder private func actions(_ room: Room, active: LiveRoom?) -> some View {
    let entry = h.callEntry(for: room)
    let label = entry == .restore ? "Return to call" : active != nil ? "Join call" : h.direct ? "Call" : "Start call"
    VStack(spacing: 6) {
      Button {
        if let active { h.selectCall(active) } else { h.openCall(room) }
      } label: {
        Label(localCopy(label), systemImage: "phone.fill").font(.headline).frame(maxWidth: .infinity, minHeight: 42)
      }.buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
        .buttonBorderShape(.roundedRectangle(radius: 17))
      if h.call == nil {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 12) { secondary(room, active: active) }.fixedSize(horizontal: true, vertical: false)
          VStack(spacing: 0) { secondary(room, active: active) }
        }.font(.subheadline.weight(.medium)).foregroundStyle(Color.coronaPearl)
      }
    }.disabled(entry == .unavailable)
  }
  @ViewBuilder private func secondary(_ room: Room, active: LiveRoom?) -> some View {
    Button {
      if let active { h.selectCall(active, mode: "listen") } else { h.openCall(room, mode: "listen") }
    } label: {
      Label(localCopy(h.direct && active == nil ? "Call with mic off" : "Listen only"), systemImage: "headphones")
        .frame(minHeight: 46)
    }
    Button {
      h.openCall(room, mode: "check")
    } label: {
      Label(localCopy("Test audio and video"), systemImage: "waveform").frame(minHeight: 46)
    }
  }
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        CallRibbon(active: h.tab == 4 && h.call == nil && h.sheet == nil && !h.find).frame(maxWidth: .infinity)
        if let group = h.group, let fallback = group.rooms.first {
          let room = group.rooms.first(where: { $0.id == choice }) ?? h.current ?? fallback
          if h.direct || group.rooms.count == 1 {
            Text(h.direct ? group.space.name : "# " + room.name).font(.headline)
          } else {
            Menu {
              RoomChoices(rooms: group.rooms, selected: room.id) { choice = $0 }
            } label: {
              HStack(spacing: 5) {
                Text("# " + room.name).lineLimit(1)
                Image(systemName: "chevron.down").font(.caption)
              }.frame(minHeight: 44)
            }
          }
          let active = h.calls.first(where: { $0.room == room.id && $0.space == group.space.id })
          if let active {
            Text(active.peers.map(\.name).joined(separator: ", ")).font(.subheadline).foregroundStyle(Color.quiet)
              .lineLimit(2)
          }
          if let call = h.call,
            h.callEntry(for: room) == .unavailable || h.calls.contains(where: { $0.path != call.endpoint })
          {
            Text(localCopy("End this call before joining another.")).font(.subheadline).foregroundStyle(Color.quiet)
          } else if h.call == nil, active == nil, let ringing = h.serverRings {
            Text(
              localCopy(
                ringing
                  ? (h.direct ? "Only your contact will ring." : "Join quietly or invite someone to ring them.")
                  : "Others must join from Calls. Update the server to ring them.")
            )
            .font(.subheadline).foregroundStyle(Color.quiet)
          }
          actions(room, active: active)
          Divider()
          if !h.calls.isEmpty {
            Text(localCopy("Live now")).font(.title2.weight(.semibold))
          } else if h.call == nil && h.missed.isEmpty {
            Text(localCopy("No active calls")).font(.subheadline).foregroundStyle(Color.quiet)
          }
          ForEach(h.calls) { live in
            let entry = h.callEntry(at: live.path)
            Button {
              h.selectCall(live)
            } label: {
              HStack {
                VStack(alignment: .leading) {
                  Text(live.label).bold()
                  Text(live.peers.map(\.name).joined(separator: ", ")).font(.subheadline)
                    .foregroundStyle(Color.quiet)
                }
                Spacer()
                if entry != .unavailable { Text(localCopy(entry == .restore ? "Return to call" : "Join")) }
              }.frame(minHeight: 48)
            }.disabled(entry == .unavailable)
          }
          RecentCalls()
          ForEach(group.events.filter { $0.finish > Date() }.prefix(2)) { EventRow(item: $0) }
        } else {
          Text(localCopy("Join a space to start calling.")).foregroundStyle(Color.quiet)
        }
      }.frame(maxWidth: 630, alignment: .leading).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle(localCopy("Calls")).toolbar {
      ToolbarItem(placement: .topBarLeading) { SpaceButton() }
    }
    .onChange(of: h.group?.space.id) { _, _ in choice = nil }
    .task { await h.getCalls() }
    .refreshable { await h.getCalls() }
  }
}
struct RoomPage: UIViewRepresentable {
  let route: CallDestination
  @Binding var minimized: Bool
  let exit: () -> Void
  func makeCoordinator() -> Coordinator { Coordinator(route: route, minimize: { minimized = true }, exit: exit) }
  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.allowsPictureInPictureMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    config.websiteDataStore = .nonPersistent()
    config.userContentController.add(context.coordinator, name: "corona")
    let view = WKWebView(frame: .zero, configuration: config)
    context.coordinator.bind(view)
    view.uiDelegate = context.coordinator
    view.navigationDelegate = context.coordinator
    view.isOpaque = false
    view.accessibilityViewIsModal = !minimized
    view.backgroundColor = UIColor(Color.coal)
    view.scrollView.isScrollEnabled = false
    if let page = Bundle.main.url(forResource: "call", withExtension: "html"),
      let html = try? String(contentsOf: page, encoding: .utf8)
    {
      view.loadHTMLString(html, baseURL: URL(string: "https://room.corona.invalid/"))
    }
    return view
  }
  func updateUIView(_ uiView: WKWebView, context: Context) {
    if context.coordinator.hidden != minimized {
      context.coordinator.hidden = minimized
      uiView.isUserInteractionEnabled = !minimized
      uiView.accessibilityElementsHidden = minimized
      uiView.accessibilityViewIsModal = !minimized
      uiView.evaluateJavaScript("window.collapseCall?.(\(minimized))")
      if !minimized { uiView.evaluateJavaScript("window.resumeCall?.()") }
    }
  }
  static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
    coordinator.close()
    webView.configuration.userContentController.removeScriptMessageHandler(forName: "corona")
    webView.stopLoading()
    webView.loadHTMLString("", baseURL: nil)
  }
  @MainActor
  final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let route: CallDestination
    let exit: () -> Void
    let minimize: () -> Void
    var hidden = false
    var leave: [String: Any]?
    private var camera: CallCamera?
    private var display: CallDisplay?
    var ended = false
    init(route: CallDestination, minimize: @escaping () -> Void, exit: @escaping () -> Void) {
      self.route = route
      self.minimize = minimize
      self.exit = exit
    }
    func webView(
      _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      let address = action.request.url
      decisionHandler(
        action.navigationType == .other
          && (address?.host == "room.corona.invalid" || address?.absoluteString == "about:blank")
          ? .allow : .cancel)
    }
    private var pageReady = false
    private var joinedPage = false
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      guard webView === roomView, !ended else { return }
      close()
      exit()
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
      guard !ended, view === roomView else { return }
      pageReady = true
      if hidden { view.evaluateJavaScript("window.collapseCall?.()") }
      startWhenReady()
    }
    private func startWhenReady() {
      guard !ended, pageReady, !joinedPage, route.systemAudio?.active != false, let view = roomView else { return }
      joinedPage = true
      if ["audio", "video", "listen"].contains(route.mode) { try? startAudio() }
      view.callAsyncJavaScript(
        "ready(title, mode, invite, true, origin, cameraSupport)",
        arguments: [
          "cameraSupport": CallCamera.supported,
          "origin": route.transport.nearby ? "" : route.transport.origin, "title": route.name, "mode": route.mode,
          "invite": route.invite ?? "",
        ],
        in: nil, in: .page, completionHandler: nil
      )
    }
    func webView(
      _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
      initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
      decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
      guard origin.host == "room.corona.invalid", origin.protocol == "https", frame.isMainFrame,
        !ended
      else {
        decisionHandler(.deny)
        return
      }
      // Only the bundled top frame can ask. Let the OS obtain consent for
      // each device instead of a second permission prompt for a synthetic host.
      let kinds: [AVMediaType]
      switch type {
      case .microphone: kinds = [.audio]
      case .camera: kinds = [.video]
      case .cameraAndMicrophone: kinds = [.audio, .video]
      @unknown default:
        decisionHandler(.deny)
        return
      }
      Task { @MainActor [weak self] in
        for kind in kinds {
          if AVCaptureDevice.authorizationStatus(for: kind) == .authorized { continue }
          guard self?.ended == false, await AVCaptureDevice.requestAccess(for: kind) else {
            decisionHandler(.deny)
            return
          }
        }
        if self?.ended == false && kinds.contains(.audio) { try? self?.startAudio() }
        decisionHandler(self?.ended == false ? .grant : .deny)
      }
    }
    // WebKit can throttle timers while a call is audible in the background.
    // The native session renews only an existing peer. It never rejoins for the user.
    private weak var roomView: WKWebView?
    private var renewal: Task<Void, Never>?
    private var lastPoll = ContinuousClock.now
    private var hasAudioSession = false
    private var choseRoute = false

    private var nativeHeartbeat = false

    func bind(_ webView: WKWebView) {
      roomView = webView
      route.systemAudio?.onActivation = { [weak self] in
        guard let self else { return }
        if self.joinedPage { self.resume() } else { self.startWhenReady() }
      }
      let center = NotificationCenter.default
      center.addObserver(
        self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
      center.addObserver(
        self, selector: #selector(interruption(_:)), name: AVAudioSession.interruptionNotification, object: nil)
      center.addObserver(
        self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    }
    private func startAudio() throws {
      let session = AVAudioSession.sharedInstance()
      if session.category != .playAndRecord || session.mode != .voiceChat {
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
      }
      if let system = route.systemAudio {
        guard system.active else { return }
      } else {
        try session.setActive(true)
      }
      hasAudioSession = true
      // Use hands-free audio for a new call only when the system has selected
      // the built-in receiver. Never override an accessory or a manual choice.
      if !choseRoute, session.currentRoute.outputs.first?.portType == .builtInReceiver,
        session.currentRoute.inputs.allSatisfy({ $0.portType == .builtInMic })
      {
        try session.overrideOutputAudioPort(.speaker)
      }
    }
    @objc private func interruption(_ notice: Notification) {
      guard let type = notice.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
        type == AVAudioSession.InterruptionType.ended.rawValue,
        let options = notice.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt,
        AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume)
      else { return }
      resume()
    }
    @objc private func resume() {
      guard !ended, leave != nil else { return }
      try? startAudio()
      roomView?.evaluateJavaScript("window.resumeCall?.()")
    }
    @objc private func routeChanged() {
      guard !ended, leave != nil else { return }
      roomView?.evaluateJavaScript("window.resumeCall?.()")
    }
    private func devices(_ selection: String?, output: String?, gain: Float?) throws -> [String: Any] {
      guard leave != nil else { return [:] }
      let session = AVAudioSession.sharedInstance()
      let inputs = session.availableInputs ?? []
      if let selection {
        choseRoute = true
        let input = inputs.first(where: { $0.uid == selection })
        guard selection.isEmpty || input != nil else {
          throw AppIssue(localCopy("Device unavailable. Choose another way to join."))
        }
        if input?.portType != .builtInMic && session.currentRoute.outputs.first?.portType == .builtInSpeaker {
          try session.overrideOutputAudioPort(.none)
        }
        try session.setPreferredInput(input)
      }
      if let output {
        choseRoute = true
        try session.overrideOutputAudioPort(output == "speaker" ? .speaker : .none)
      }
      if let gain {
        guard session.isInputGainSettable, (0...1).contains(gain) else {
          throw AppIssue(localCopy("This microphone uses automatic gain."))
        }
        try session.setInputGain(gain)
      }
      var list = [["deviceId": "", "label": localCopy("System default")]]
      for input in inputs {
        list.append([
          "deviceId": input.uid, "label": input.portType == .builtInMic ? localCopy("Built-in") : input.portName,
        ])
      }
      let current = session.currentRoute
      let speaker = current.outputs.first?.portType == .builtInSpeaker
      let outputs = [
        [
          "deviceId": "",
          "label": speaker
            ? localCopy("System default") : current.outputs.first?.portName ?? localCopy("System default"),
        ], ["deviceId": "speaker", "label": localCopy("Speakerphone")],
      ]
      var response: [String: Any] = [
        "devices": list, "selected": current.inputs.first?.uid ?? "", "outputs": outputs,
        "output": speaker ? "speaker" : "",
      ]
      if session.isInputGainSettable { response["gain"] = session.inputGain }
      return response
    }
    private func renewWhileNeeded() {
      renewal?.cancel()
      renewal = Task { [weak self] in
        while !Task.isCancelled {
          do { try await Task.sleep(for: .seconds(10)) } catch { return }
          guard let self, var message = self.leave, !self.ended else { return }
          guard ContinuousClock.now - self.lastPoll >= .seconds(17) else { continue }
          message["action"] = self.nativeHeartbeat ? "keepalive" : "poll"
          // Old servers return an immediate read-only snapshot for an unknown version.
          if !self.nativeHeartbeat {
            message["version"] = -1
            message["after"] = 0
          }
          do {
            try await self.route.transport.send(self.route.endpoint, message)
          } catch {
            let status =
              (error as? AppIssue)?.status ?? ((error as? URLError)?.code == .userAuthenticationRequired ? 401 : 0)
            guard [401, 403, 404, 410].contains(status) else { continue }
            if !self.ended {
              self.close()
              self.exit()
            }
            return
          }
        }
      }
    }
    private func releaseAudio() {
      camera?.stop()
      camera = nil
      display?.stop()
      display = nil
      renewal?.cancel()
      renewal = nil
      if hasAudioSession {
        let session = AVAudioSession.sharedInstance()
        try? session.overrideOutputAudioPort(.none)
        try? session.setPreferredInput(nil)
        if route.systemAudio == nil { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
        hasAudioSession = false
      }
    }
    func close() {
      ended = true
      route.systemAudio?.onActivation = nil
      NotificationCenter.default.removeObserver(self)
      releaseAudio()
      if let payload = leave {
        leave = nil
        let route = route
        Task { try? await route.transport.send(route.endpoint, payload) }
      }
    }
    func userContentController(
      _ controller: WKUserContentController, didReceive message: WKScriptMessage
    ) {
      guard !ended, message.frameInfo.isMainFrame,
        message.frameInfo.securityOrigin.host == "room.corona.invalid",
        let view = message.webView, let string = message.body as? String, string.utf8.count < 68000,
        let packet = try? JSONSerialization.jsonObject(with: Data(string.utf8)) as? [String: Any],
        let id = packet["id"] as? Int, let body = packet["body"] as? [String: Any],
        let action = body["action"] as? String
      else { return }
      if action == "close" {
        close()
        exit()
        return
      }
      if action == "minimize" {
        if leave != nil { minimize() }
        view.callAsyncJavaScript(
          "complete(id,{data:true})", arguments: ["id": id], in: nil, in: .page, completionHandler: nil)
        return
      }
      if action == "cameraStart" || action == "cameraStop" || action == "cameraProfile" {
        var accepted = false
        if let token = body["token"] as? Int, token > 0 {
          if action == "cameraProfile" {
            if let camera, camera.token == token, let compact = body["compact"] as? Bool {
              accepted = camera.setCompact(compact)
            }
          } else if action == "cameraStop" {
            if camera?.token == token {
              camera?.stop()
              camera = nil
            }
            accepted = true
          } else if leave != nil, UIApplication.shared.applicationState == .active, CallCamera.supported {
            camera?.stop()
            let source = CallCamera(view: view, token: token)
            camera = source
            source.start(front: body["facing"] as? String != "environment")
            accepted = true
          }
        }
        view.callAsyncJavaScript(
          "complete(id,{data:accepted})", arguments: ["id": id, "accepted": accepted], in: nil, in: .page,
          completionHandler: nil)
        return
      }
      if action == "screenStart" || action == "screenStop" {
        var response: [String: Any] = ["data": false]
        if let token = body["token"] as? Int, token > 0 {
          if action == "screenStop" {
            if display?.token == token {
              display?.stop()
              display = nil
            }
            response = ["data": true]
          } else if leave != nil, !hidden, UIApplication.shared.applicationState == .active {
            switch DisplaySupport.source(for: view, token: token) {
            case .success(let source):
              display?.stop()
              display = source
              source.present()
              response = ["data": true]
            case .failure(let reason):
              response = ["error": "screenStart", "code": reason.rawValue]
            }
          }
        }
        view.callAsyncJavaScript(
          "complete(id, response)", arguments: ["id": id, "response": response], in: nil, in: .page,
          completionHandler: nil)
        return
      }
      if action == "copyLink", leave != nil, let link = body["link"] as? String,
        link.hasPrefix(route.transport.origin + "/guest.html#")
      {
        UIPasteboard.general.setItems([["public.utf8-plain-text": link]], options: [.localOnly: true])
        view.callAsyncJavaScript(
          "complete(id,{data:true})", arguments: ["id": id], in: nil, in: .page, completionHandler: nil)
        return
      }
      if action == "activateAudio" {
        var activated = false
        if leave != nil {
          do {
            try startAudio()
            activated = true
          } catch { activated = false }
        }
        view.callAsyncJavaScript(
          "complete(id,{data:active})", arguments: ["id": id, "active": activated], in: nil, in: .page,
          completionHandler: nil)
        return
      }
      if action == "audioDevices" {
        var response: [String: Any]
        do {
          response = [
            "data": try devices(
              body["selected"] as? String, output: body["output"] as? String,
              gain: (body["gain"] as? NSNumber)?.floatValue)
          ]
        } catch {
          response = ["error": error.localizedDescription]
        }
        view.callAsyncJavaScript(
          "complete(id,response)", arguments: ["id": id, "response": response], in: nil, in: .page,
          completionHandler: nil)
        return
      }
      if action == "poll" { lastPoll = .now }
      guard
        [
          "join", "signal", "media", "poll", "leave", "hand", "contacts", "route", "ring", "link", "admit", "revoke",
          "transfer",
        ].contains(action)
      else {
        return
      }
      Task { [weak view] in
        var answer: [String: Any]
        do {
          let data = try await route.transport.raw(route.endpoint, "POST", json: body)
          let payload = try JSONSerialization.jsonObject(with: data)
          if action == "join", let info = payload as? [String: Any],
            let peer = info["peer"] as? String, let key = info["key"] as? String
          {
            leave = ["peer": peer, "key": key, "action": "leave"]
            if ended {
              close()
              return
            }
            nativeHeartbeat = info["keepalive"] as? Bool == true
            lastPoll = .now
            try? startAudio()
            renewWhileNeeded()
          }
          if action == "leave" {
            leave = nil
            releaseAudio()
          }
          answer = ["data": payload]
        } catch {
          let status =
            (error as? AppIssue)?.status ?? ((error as? URLError)?.code == .userAuthenticationRequired ? 401 : 0)
          answer = ["error": error.localizedDescription, "code": status]
        }
        guard !ended else { return }
        view?.callAsyncJavaScript(
          "complete(id,response)", arguments: ["id": id, "response": answer], in: nil, in: .page,
          completionHandler: nil)
      }
    }
  }
}
