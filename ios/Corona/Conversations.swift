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
  let missed: [MissedCall]?
  let now: Double?
}
struct CallDestination: Identifiable {
  let id: Int
  let name: String
  let endpoint: String
  let transport: Service
  var mode: String = ""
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
    missed = roster.missed ?? []
    let now = roster.now ?? Date().timeIntervalSince1970 * 1000
    let next = call == nil && alerts?.ringing != false ? calls.first(where: { ($0.incoming?.expires ?? 0) > now }) : nil
    if incoming?.incoming?.id != next?.incoming?.id {
      incoming = next
      alerts?.ring(next, now: now)
    }
    alerts?.updateSystemCall(roster)
  }
  func openCall(_ room: Room, mode: String = "") {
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
          VStack(spacing: 8) {
            HStack(spacing: 10) {
              Button {
                h.openCall(room, mode: "audio")
              } label: {
                Label(localCopy("Audio only"), systemImage: "phone.fill")
                  .frame(maxWidth: .infinity, minHeight: 40)
              }
              .buttonStyle(.borderedProminent).foregroundStyle(Color.coal)
              Button {
                h.openCall(room, mode: "video")
              } label: {
                Label(localCopy("With video"), systemImage: "video.fill")
                  .frame(maxWidth: .infinity, minHeight: 40)
              }.buttonStyle(.bordered)
            }
            .font(.callout.weight(.semibold))
            .buttonBorderShape(.roundedRectangle(radius: 16))
            .lineLimit(1).minimumScaleFactor(0.82)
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
                  Text(live.peers.map(\.name).joined(separator: ", ")).font(.caption)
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
  let exit: () -> Void
  func makeCoordinator() -> Coordinator { Coordinator(route: route, exit: exit) }
  func makeUIView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.allowsInlineMediaPlayback = true
    config.mediaTypesRequiringUserActionForPlayback = []
    config.websiteDataStore = .nonPersistent()
    config.userContentController.add(context.coordinator, name: "corona")
    let view = WKWebView(frame: .zero, configuration: config)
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
  func updateUIView(_ uiView: WKWebView, context: Context) {}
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
    var leave: [String: Any]?
    var ended = false
    init(route: CallDestination, exit: @escaping () -> Void) {
      self.route = route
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
      view.callAsyncJavaScript(
        "ready(title, mode, invite)",
        arguments: ["title": route.name, "mode": route.mode, "invite": route.invite ?? ""],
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
      decisionHandler(.prompt)
    }
    func close() {
      ended = true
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
      guard ["join", "signal", "media", "poll", "leave", "hand", "contacts", "route", "ring"].contains(action) else {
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
          }
          if action == "leave" { leave = nil }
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
