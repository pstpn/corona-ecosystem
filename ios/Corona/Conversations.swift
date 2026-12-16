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
}
struct Roster: Decodable { let calls: [LiveRoom] }
struct CallDestination: Identifiable {
  let id: Int
  let name: String
  let endpoint: String
  let transport: Service
  var mode: String = ""
}
extension Hub {
  func getCalls() async {
    guard group != nil else {
      calls = []
      return
    }
    let route = base
    guard let roster: Roster = try? await api.fetch("/calls"), route == base else { return }
    calls = roster.calls
  }
  func openCall(_ room: Room, mode: String = "") {
    if paused {
      error = localCopy("Resume the conversation to start a call.")
      return
    }
    let title = direct ? group?.space.name ?? room.name : "#" + room.name
    call = CallDestination(
      id: room.id, name: title, endpoint: base + "/rooms/\(room.id)/call", transport: api, mode: mode)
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
          Menu {
            ForEach(group.rooms) { item in Button("# " + item.name) { choice = item.id } }
          } label: {
            Label(h.direct ? group.space.name : "# " + room.name, systemImage: "chevron.down")
          }.frame(minHeight: 44)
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
          Divider()
          Text(localCopy("Live now")).font(.title2.weight(.semibold))
          if h.calls.isEmpty { Text(localCopy("No active calls")).foregroundStyle(Color.quiet) }
          ForEach(h.calls) { live in
            Button {
              h.call = CallDestination(
                id: live.room, name: live.label,
                endpoint: "/spaces/\(live.space)/rooms/\(live.room)/call", transport: h.api)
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
          ForEach(group.events.filter { $0.finish > Date() }.prefix(2)) { EventRow(item: $0) }
        } else {
          Text(localCopy("Join a space to start calling.")).foregroundStyle(Color.quiet)
        }
      }.frame(maxWidth: 630, alignment: .leading).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle(localCopy("Calls")).task { await h.getCalls() }.refreshable {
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
        "ready(title, mode)", arguments: ["title": route.name, "mode": route.mode],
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
      guard ["join", "signal", "media", "poll", "leave"].contains(action) else { return }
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
          answer = ["error": error.localizedDescription, "code": (error is AppIssue ? 410 : 0)]
        }
        guard !ended else { return }
        view?.callAsyncJavaScript(
          "complete(id,response)", arguments: ["id": id, "response": answer], in: nil, in: .page,
          completionHandler: nil)
      }
    }
  }
}

struct SearchAnswer: Decodable {
  struct Match: Decodable, Identifiable {
    let id: Int
    let kind, title, detail: String
    let room: Int
    let related: Bool
    var unique: String { kind + String(id) }
    var label: String {
      switch kind {
      case "file": return localCopy("File")
      case "message": return localCopy("Message")
      case "person": return localCopy("Member")
      case "channel": return localCopy("Channel")
      default: return localCopy("Event")
      }
    }
    var mark: String {
      [
        "file": "doc", "message": "bubble.left", "person": "person", "channel": "number",
        "event": "calendar",
      ][kind] ?? "magnifyingglass"
    }
    var tone: Color {
      ["file": Color.fern, "message": Color.lagoon, "channel": Color.lagoon, "event": Color.bloom][
        kind] ?? Color.coronaPearl
    }
  }
  struct Coverage: Decodable { let vectors: String? }
  let coverage: Coverage?
  let results: [Match]
}
struct FindInSpace: View {
  @EnvironmentObject var h: Hub
  @Environment(\.dismiss) var dismiss
  @State private var text = ""
  @State private var hits: [SearchAnswer.Match] = []
  @State private var related = true
  @State private var loading = false
  @State private var issue = ""
  var body: some View {
    NavigationStack {
      List {
        HStack {
          Image(systemName: "magnifyingglass").foregroundStyle(Color.quiet)
          TextField(localCopy("Search this space"), text: $text).submitLabel(.search).autocorrectionDisabled()
            .textInputAutocapitalization(.never)
          if !text.isEmpty {
            Button(localCopy("Clear"), systemImage: "xmark.circle.fill") { text = "" }.labelStyle(.iconOnly)
              .buttonStyle(.borderless)
          }
        }
        Toggle(localCopy("Related matches"), isOn: $related)
        if loading { ProgressView() }
        if !issue.isEmpty { Text(issue).foregroundStyle(Color.quiet) }
        if text.isEmpty {
          Text(localCopy("Search the current space for messages, files, people, channels and events."))
            .foregroundStyle(.secondary)
        }
        if !loading && !text.isEmpty && hits.isEmpty && issue.isEmpty { Text(localCopy("No matches")) }
        ForEach(hits, id: \.unique) { item in
          Button {
            open(item)
          } label: {
            HStack(alignment: .top, spacing: 13) {
              Image(systemName: item.mark).frame(width: 26).foregroundStyle(item.tone)
              VStack(alignment: .leading, spacing: 4) {
                Text(item.title).foregroundStyle(.white).font(.headline)
                if !item.detail.isEmpty {
                  Text(item.detail).foregroundStyle(Color.quiet).font(.subheadline).lineLimit(3)
                }
                Text(item.label + (item.related ? " · " + localCopy("Related") : "")).font(.caption)
                  .foregroundStyle(item.tone)
              }
            }.padding(.vertical, 4)
          }
        }
      }.navigationTitle(localCopy("Search")).navigationBarTitleDisplayMode(.inline).toolbar {
        Button(localCopy("Done")) { dismiss() }
      }
      .scrollDismissesKeyboard(.interactively)
      .task(id: h.base + ":" + text + (related ? "1" : "0")) {
        let needle = text.trimmingCharacters(in: .whitespacesAndNewlines)
        hits = []
        issue = ""
        if needle.isEmpty {
          loading = false
          return
        }
        loading = true
        do {
          let endpoint = h.base + "/search"
          try await Task.sleep(for: .milliseconds(110))
          for attempt in 0...5 {
            let value: SearchAnswer = try await h.api.fetch(
              endpoint, "POST", ["query": needle, "related": related])
            guard !Task.isCancelled, h.base + "/search" == endpoint else { return }
            hits = value.results
            if value.coverage?.vectors != "indexing" || attempt == 5 { break }
            if !hits.isEmpty { loading = false }
            try await Task.sleep(for: .milliseconds((attempt + 1) * 400))
          }
        } catch { if !Task.isCancelled { issue = error.localizedDescription } }
        if !Task.isCancelled { loading = false }
      }
    }
  }
  func open(_ item: SearchAnswer.Match) {
    dismiss()
    switch item.kind {
    case "message", "channel":
      h.showRoom(item.room)
      if item.kind == "message" { h.locate = item.id }
    case "person": h.sheet = .members
    case "file":
      h.tab = 2
      if let file = h.group?.files.first(where: { $0.id == item.id }) {
        h.run { try await h.download(h.base + "/files/\(file.id)", name: file.name) }
      }
    case "event":
      h.tab = 3
      if let e = h.group?.events.first(where: { $0.id == item.id }) { h.sheet = .event(e) }
    default: break
    }
  }
}
