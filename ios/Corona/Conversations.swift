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
struct CallDestination: Identifiable {
  let id: Int
  let name: String
  let endpoint: String
  let transport: Service
  var mode: String = "audio"
  var invite: String?
}
extension Hub {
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
    if call != nil {
      minimized = false
      return
    }
    if paused {
      error = localCopy("Resume the conversation to start a call.")
      return
    }
    let title = direct ? group?.space.name ?? room.name : "#" + room.name
    incoming = nil
    alerts?.silence()
    call = CallDestination(
      id: room.id, name: title, endpoint: base + "/rooms/\(room.id)/call", transport: api, mode: mode)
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

struct PhoneCalls: View {
  @EnvironmentObject var h: Hub
  @State private var choice: Int?
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        Glow(active: h.tab == 4 && h.call == nil && h.sheet == nil && !h.find).frame(height: 146).accessibilityHidden(
          true)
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
          if let ringing = h.serverRings {
            Text(
              localCopy(
                ringing
                  ? (h.direct
                    ? "Only your contact will ring." : "Anyone in the channel can join. Invite someone to ring them.")
                  : "Others must join from Calls. Update the server to ring them.")
            )
            .font(.subheadline).foregroundStyle(Color.quiet)
          }
          VStack(spacing: 8) {
            Button {
              h.openCall(room)
            } label: {
              Label(localCopy("Call"), systemImage: "phone.fill")
                .font(.headline)
                .frame(maxWidth: .infinity, minHeight: 42)
            }.buttonStyle(.borderedProminent)
              .tint(Color.coronaPearl).foregroundStyle(Color.coal)
              .buttonBorderShape(.roundedRectangle(radius: 18))
            Button {
              h.openCall(room, mode: "listen")
            } label: {
              Text(localCopy("Listen only")).frame(maxWidth: .infinity, minHeight: 44)
            }.foregroundStyle(Color.quiet)
          }.disabled(h.paused)
          Button(localCopy("Check camera and mic"), systemImage: "waveform") { h.openCall(room, mode: "check") }.font(
            .subheadline
          ).frame(minHeight: 44).disabled(h.paused)
          Divider()
          Text(localCopy("Live now")).font(.title2.weight(.semibold))
          if h.calls.isEmpty { Text(localCopy("No active calls")).foregroundStyle(Color.quiet) }
          ForEach(h.calls) { live in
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
                Text(localCopy("Join"))
              }.frame(minHeight: 48)
            }
          }
          RecentCalls()
          ForEach(group.events.filter { $0.finish > Date() }.prefix(2)) { EventRow(item: $0) }
        } else {
          Text(localCopy("Join a space to start calling.")).foregroundStyle(Color.quiet)
        }
      }.frame(maxWidth: 630, alignment: .leading).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle(localCopy("Calls")).toolbar {
      ToolbarItem(placement: .topBarLeading) { SpaceButton() }
    }.task { await h.getCalls() }.refreshable {
      await h.getCalls()
    }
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
      uiView.evaluateJavaScript(minimized ? "window.collapseCall?.()" : "window.resumeCall?.()")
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
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
      guard !ended else { return }
      if ["audio", "video", "listen"].contains(route.mode) { try? startAudio() }
      view.callAsyncJavaScript(
        "ready(title, mode, invite, canShare, origin, cameraSupport)",
        arguments: [
          "cameraSupport": CallCamera.supported,
          "origin": route.transport.nearby ? "" : route.transport.origin, "title": route.name, "mode": route.mode,
          "invite": route.invite ?? "", "canShare": DisplaySupport.available,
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
      try session.setActive(true)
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
          } catch let error as AppIssue where [401, 403, 404, 410].contains(error.status ?? 0) {
            if !self.ended {
              self.close()
              self.exit()
            }
            return
          } catch { continue }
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
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        hasAudioSession = false
      }
    }
    func close() {
      ended = true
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
      if action == "cameraStart" || action == "cameraStop" {
        var accepted = false
        if let token = body["token"] as? Int, token > 0 {
          if action == "cameraStop" {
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
        var accepted = false
        if let token = body["token"] as? Int, token > 0 {
          if action == "screenStop" {
            if display?.token == token {
              display?.stop()
              display = nil
            }
            accepted = true
          } else if leave != nil, UIApplication.shared.applicationState == .active,
            let source = DisplaySupport.source(for: view, token: token)
          {
            display?.stop()
            display = source
            source.present()
            accepted = true
          }
        }
        view.callAsyncJavaScript(
          "complete(id, {data: accepted})", arguments: ["id": id, "accepted": accepted], in: nil, in: .page,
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
