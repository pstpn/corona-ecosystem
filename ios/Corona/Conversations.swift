import AVFoundation
import Network
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import WebKit

struct LiveRoom: Decodable, Identifiable {
  struct Person: Decodable {
    let name: String
    var user: Int?
  }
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
  // Live-room labels already include their origin. A locally opened channel
  // needs the space captured now, before the user navigates somewhere else.
  var sourceSpace: String?
  var returnLabel: String { sourceSpace.map { $0 + " · " + name } ?? name }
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
    // The title, chat button and call list must answer the same invitation.
    // A withdrawn invitation must not turn a late tap into a new outgoing call.
    let invite = calls.first(where: { $0.path == endpoint })?.incoming?.id
    incoming = nil
    alerts?.silence()
    call = CallDestination(
      id: room.id, name: title, endpoint: endpoint, transport: api, mode: mode, invite: invite,
      sourceSpace: direct ? nil : group?.space.name)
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
struct CallRibbon: View {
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
  @ViewBuilder private func actions(_ room: Room, active: LiveRoom?) -> some View {
    let entry = h.callEntry(for: room)
    let label = active != nil ? "Join call" : h.direct ? "Call" : "Start call"
    VStack(spacing: 6) {
      Button {
        if let active { h.selectCall(active) } else { h.openCall(room) }
      } label: {
        Label(localCopy(label), systemImage: "phone.fill").font(.headline)
          .frame(maxWidth: .infinity, minHeight: CoronaStyle.minimumTarget)
      }.buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
        .buttonBorderShape(.roundedRectangle(radius: 17))
      if h.call == nil {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 12) { secondary(room, active: active) }.fixedSize(horizontal: true, vertical: false)
          VStack(spacing: CoronaStyle.compact) { secondary(room, active: active) }
        }.font(.subheadline.weight(.medium)).foregroundStyle(Color.coronaPearl).buttonStyle(TouchFeedback())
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
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type

  private var ribbon: some View {
    CallRibbon(active: h.tab == 4 && h.call == nil && h.sheet == nil && !h.find && !h.switching && h.photo == nil)
      .frame(maxWidth: .infinity, maxHeight: 110)
  }

  @ViewBuilder private func title(_ room: Room, group: SpaceContents) -> some View {
    let heading = Text(localCopy("Calls")).font(.largeTitle.bold()).accessibilityAddTraits(.isHeader)
    let compact = height == .compact || type.isAccessibilitySize
    let layout =
      compact
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: CoronaStyle.compact))
      : AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
    layout {
      heading.fixedSize(horizontal: false, vertical: true).layoutPriority(1)
      if !h.direct {
        if !compact { Spacer(minLength: 0) }
        if group.rooms.count == 1 {
          Text("# " + room.name).font(.headline).foregroundStyle(Color.iris)
        } else {
          Menu {
            RoomChoices(rooms: group.rooms, selected: room.id) { h.context.callRoom = $0 }
          } label: {
            HStack(spacing: 5) {
              Text("#").foregroundStyle(Color.iris)
              Text(room.name).font(.body.weight(.medium)).lineLimit(1).truncationMode(.middle)
              Image(systemName: "chevron.down").font(.caption).foregroundStyle(Color.iris)
            }
            .padding(.horizontal, CoronaStyle.gap).frame(minHeight: CoronaStyle.minimumTarget)
            .foregroundStyle(Color.coronaPearl)
            .background(Color.iris.opacity(0.10), in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
          }.buttonStyle(TouchFeedback()).menuIndicator(.hidden)
        }
      }
    }
  }

  @ViewBuilder private func callHint(_ room: Room, active: LiveRoom?) -> some View {
    let namedContact = h.direct && h.group?.space.name.isEmpty == false
    if let active, !active.peers.isEmpty {
      Text(active.peers.map(\.name).joined(separator: ", ")).font(.subheadline).foregroundStyle(Color.quiet)
        .lineLimit(2)
    }
    if let call = h.call,
      h.callEntry(for: room) == .unavailable || h.calls.contains(where: { $0.path != call.endpoint })
    {
      Text(localCopy("End this call before joining another.")).font(.subheadline).foregroundStyle(Color.quiet)
    } else if h.call == nil, active == nil, let ringing = h.serverRings, !ringing || !namedContact {
      Text(
        localCopy(
          ringing
            ? (h.direct ? "Only your contact will ring." : "Join quietly or invite someone to ring them.")
            : "Others must join from Calls. Update the server to ring them.")
      )
      .font(.subheadline).foregroundStyle(Color.quiet)
    }
  }

  private func start(_ room: Room, group: SpaceContents) -> some View {
    let active = h.calls.first(where: { $0.room == room.id && $0.space == group.space.id })
    let wide = height == .compact && !type.isAccessibilitySize
    let layout =
      wide
      ? AnyLayout(HStackLayout(alignment: .top, spacing: CoronaStyle.inset))
      : AnyLayout(VStackLayout(alignment: .leading, spacing: CoronaStyle.inset))
    return layout {
      VStack(alignment: .leading, spacing: CoronaStyle.gap) {
        if !wide && !type.isAccessibilitySize { ribbon }
        title(room, group: group)
        callHint(room, active: active)
      }.frame(maxWidth: .infinity, alignment: .leading)
      if h.callEntry(for: room) != .restore {
        VStack(spacing: CoronaStyle.compact) {
          actions(room, active: active)
          if h.call == nil { CinemaButton() }
        }.frame(maxWidth: .infinity)
      }
    }
  }

  var body: some View {
    let otherCalls = h.calls.filter {
      $0.path != h.call?.endpoint && ($0.space != h.group?.space.id || $0.room != h.selectedCallRoom?.id)
    }
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        if let group = h.group, let room = h.selectedCallRoom {
          start(room, group: group)
          if !otherCalls.isEmpty {
            Divider()
            Text(localCopy("Live now")).font(.title2.weight(.semibold))
          }
          ForEach(otherCalls) { live in
            let entry = h.callEntry(at: live.path)
            Button {
              h.selectCall(live)
            } label: {
              HStack {
                VStack(alignment: .leading) {
                  Text(h.liveTitle(live)).bold()
                  Text(live.peers.map(\.name).joined(separator: ", ")).font(.subheadline)
                    .foregroundStyle(Color.quiet)
                }
                Spacer()
                if entry != .unavailable { Text(localCopy("Join")) }
              }.frame(minHeight: 48)
            }.buttonStyle(TouchFeedback()).disabled(entry == .unavailable)
          }
          RecentCalls()
          let events = group.events.filter { $0.finish > Date() }.prefix(2)
          if !events.isEmpty {
            Text(localCopy("Coming up")).font(.title3.bold()).accessibilityAddTraits(.isHeader)
              .padding(.top, CoronaStyle.compact)
            ForEach(events) { EventRow(item: $0) }
          }
        } else {
          if height != .compact && !type.isAccessibilitySize { ribbon }
          Text(localCopy("Join a space to start calling.")).foregroundStyle(Color.quiet)
          if h.call == nil { CinemaButton() }
        }
      }.frame(maxWidth: 630, alignment: .leading).padding(22).frame(maxWidth: .infinity)
    }.background(Color.coal).navigationTitle(localCopy("Calls")).navigationBarTitleDisplayMode(.inline).toolbar {
      ToolbarItem(placement: .principal) { SpaceButton() }
    }
    .task { await h.getCalls() }
    .refreshable { await h.getCalls() }
  }
}
// JSONSerialization also represents JSON booleans as NSNumber.
private func watchNumber(_ value: Any?) -> Int? {
  guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
  return Int(number.stringValue)
}

private func watchFlag(_ value: Any?) -> Bool? {
  guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
  return number.boolValue
}

// A provider can navigate only its own player for the current video. Its
// document never inherits the call page's origin or native privileges.
private struct WatchSource: Equatable {
  let id, kind, source: String
  let stream: MovieInfo?
  let sending: Bool

  init?(_ value: Any) {
    guard let info = value as? [String: Any], let id = info["id"] as? String, !id.isEmpty,
      let kind = info["kind"] as? String, let source = info["source"] as? String
    else { return nil }
    if kind == "stream" {
      guard id.utf8.count == 16, let match = try? Regex("[a-zA-Z0-9_-]{16}"), id.wholeMatch(of: match) != nil,
        let size = watchNumber(info["size"]), let mime = info["mime"] as? String,
        let metadata = MovieInfo(size: size, mime: mime), let own = watchFlag(info["own"])
      else { return nil }
      stream = metadata
      sending = own
    } else {
      stream = nil
      sending = false
    }
    let pattern: String
    switch kind {
    case "youtube": pattern = "^[a-zA-Z0-9_-]{11}$"
    case "vimeo", "drive": pattern = "^[1-9][0-9]{0,18}$"
    case "rutube": pattern = "^[a-f0-9]{32}$"
    case "vk": pattern = "^-?[1-9][0-9]{0,18}_[1-9][0-9]{0,18}$"
    case "stream", "local", "timer": pattern = "^$"
    default: return nil
    }
    guard source.utf8.count <= 40, let match = try? Regex(pattern), source.wholeMatch(of: match) != nil else {
      return nil
    }
    self.id = id
    self.kind = kind
    self.source = source
  }

  func permits(_ url: URL) -> Bool {
    guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
      parts.scheme == "https", parts.port == nil || parts.port == 443,
      parts.user == nil, parts.password == nil, let host = parts.host
    else { return false }
    let path = parts.percentEncodedPath
    switch (kind, host) {
    case ("youtube", "www.youtube-nocookie.com"): return path == "/embed/" + source
    case ("vimeo", "player.vimeo.com"): return path == "/video/" + source
    case ("rutube", "rutube.ru"): return path == "/play/embed/" + source || path == "/play/embed/" + source + "/"
    case ("vk", "vkvideo.ru"), ("vk", "vk.com"):
      let ids = source.split(separator: "_")
      let items = parts.queryItems ?? []
      return path == "/video_ext.php" && ids.count == 2
        && items.filter { $0.name == "oid" }.map(\.value) == [String(ids[0])]
        && items.filter { $0.name == "id" }.map(\.value) == [String(ids[1])]
    default: return false
    }
  }
}

extension CallDestination {
  // Always resolve the space from the call, never the tab open behind it.
  fileprivate func driveVideoPath(_ file: Int) throws -> String {
    let parts = endpoint.split(separator: "/")
    guard parts.count == 5, let space = Int(parts[1]), space > 0, id > 0, file > 0,
      endpoint == "/spaces/\(space)/rooms/\(id)/call"
    else { throw URLError(.badURL) }
    return "/spaces/\(space)/files/\(file)?preview=1"
  }
}

// An explicit selection grants a private preview only. The server must
// confirm this same start before it can request a block from that file.
@MainActor private final class MovieOffer {
  let file: SharedMovie
  let playback: MoviePlayback
  var starting = false
  var session: String?
  var requested: Range<Int>?
  var demand: Task<Void, Never>?
  var transfer: Task<Void, Never>?

  init(_ file: SharedMovie) {
    self.file = file
    playback = MoviePlayback(file: file)
  }
}

private enum PickedMovie {
  case local(URL)
  case share(SharedMovie)
  case unsupported

  func discard() {
    if case .local(let file) = self { removeDownload(file) }
  }
}

// A movie is selected locally, never recorded. Only the chosen asset is
// imported and the WebView receives a File without the original path.
@MainActor
private final class MoviePicker: NSObject, PHPickerViewControllerDelegate, UIDocumentPickerDelegate,
  UIAdaptivePresentationControllerDelegate
{
  private var completion: ((PickedMovie?) -> Void)?
  private weak var presented: UIViewController?
  private var loading: Progress?
  private var documentLoad: Task<PickedMovie?, Never>?
  let sharing: Bool

  init(sharing: Bool = false) { self.sharing = sharing }

  func show(in view: WKWebView, from host: UIViewController, completion: @escaping (PickedMovie?) -> Void) {
    self.completion = completion
    let menu = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
    menu.addAction(
      UIAlertAction(title: localCopy("Photos"), style: .default) { [weak self, weak host] _ in
        guard let self, let host else { return }
        var options = PHPickerConfiguration()
        options.filter = .videos
        options.selectionLimit = 1
        options.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: options)
        picker.delegate = self
        openSource(picker, from: host)
      })
    menu.addAction(
      UIAlertAction(title: localCopy("Files"), style: .default) { [weak self, weak host] _ in
        guard let self, let host else { return }
        var types: [UTType] = [.movie]
        if sharing, let webm = UTType(filenameExtension: "webm") { types.append(webm) }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: false)
        picker.delegate = self
        openSource(picker, from: host)
      })
    menu.addAction(UIAlertAction(title: localCopy("Cancel"), style: .cancel) { [weak self] _ in self?.finish(nil) })
    if view.traitCollection.userInterfaceIdiom == .pad {
      menu.popoverPresentationController?.sourceView = view
      menu.popoverPresentationController?.sourceRect = CGRect(
        x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
    }
    present(menu, from: host)
  }

  private func openSource(_ picker: UIViewController, from host: UIViewController) {
    // UIKit can run the action while dismissing the menu. A late transition
    // must not reopen a picker after a watch change or a hangup.
    let menu = presented
    presented = nil
    let show = { [weak self, weak host] in
      guard let self, completion != nil, presented == nil else { return }
      guard let host, host.viewIfLoaded?.window != nil, host.presentedViewController == nil else {
        return finish(nil)
      }
      present(picker, from: host)
    }
    if let menu, menu.isBeingDismissed, let transition = menu.transitionCoordinator {
      transition.animate(alongsideTransition: nil) { _ in
        Task { @MainActor in show() }
      }
    } else if let menu, menu.presentingViewController != nil {
      menu.dismiss(animated: true, completion: show)
    } else {
      show()
    }
  }

  private func present(_ next: UIViewController, from host: UIViewController) {
    presented = next
    next.presentationController?.delegate = self
    host.present(next, animated: true)
  }
  func presentationControllerDidDismiss(_ controller: UIPresentationController) {
    if controller.presentedViewController === presented { finish(nil) }
  }
  func cancel() {
    loading?.cancel()
    documentLoad?.cancel()
    presented?.dismiss(animated: false)
    finish(nil)
  }
  private func finish(_ movie: PickedMovie?) {
    guard let completion else {
      movie?.discard()
      return
    }
    self.completion = nil
    loading = nil
    documentLoad = nil
    presented = nil
    completion(movie)
  }

  private nonisolated static func select(_ source: URL, share: Bool) -> PickedMovie {
    // Sharing retains the open descriptor, never a second copy of the film.
    if share { return SharedMovie(source).map(PickedMovie.share) ?? .unsupported }
    let files = FileManager.default
    guard source.isFileURL,
      let properties = try? source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .contentTypeKey]),
      properties.isRegularFile == true, properties.isSymbolicLink != true,
      let type = properties.contentType, type.conforms(to: .movie), let ext = type.preferredFilenameExtension
    else { return .unsupported }
    let copy = files.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? files.removeItem(at: copy) }
    do {
      try files.copyItem(at: source, to: copy)
      return .local(try prepareDownload(copy, name: "Video." + ext))
    } catch { return .unsupported }
  }
  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(nil) }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard completion != nil, presented === controller else { return }
    presented = nil
    guard let source = urls.first, urls.count == 1 else { return finish(nil) }
    let load = Task.detached(priority: .userInitiated) { [sharing] () -> PickedMovie? in
      guard !Task.isCancelled else { return nil }
      let scoped = source.startAccessingSecurityScopedResource()
      defer { if scoped { source.stopAccessingSecurityScopedResource() } }
      var selected: PickedMovie?
      NSFileCoordinator().coordinate(readingItemAt: source, options: [], error: nil) {
        if !Task.isCancelled { selected = Self.select($0, share: sharing) }
      }
      return selected ?? .unsupported
    }
    documentLoad = load
    // Always consume a completed copy, even when cancellation won the race.
    Task { finish(await load.value) }
  }
  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    guard completion != nil, presented === picker else { return }
    presented = nil
    picker.dismiss(animated: true) { [self] in
      guard completion != nil else { return }
      guard let item = results.first?.itemProvider, results.count == 1 else { return finish(nil) }
      loading = item.loadFileRepresentation(forTypeIdentifier: UTType.movie.identifier) { [self] url, _ in
        // Photos releases the source as soon as this callback returns.
        let selection = url.map { Self.select($0, share: sharing) } ?? .unsupported
        Task { @MainActor in finish(selection) }
      }
    }
  }
}

struct RoomPage: UIViewRepresentable {
  private static let baseURL = Bundle.main.bundleIdentifier.flatMap { URL(string: "https://\($0.lowercased())/") }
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
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    if #unavailable(iOS 18.4) {
      // Earlier WebKit has no open-panel delegate. Route the bundled
      // input to Files without the system camera or a capture attribute.
      let policy = """
        addEventListener('click', event => {
          const input = event.composedPath().find(node => node instanceof HTMLInputElement && node.type === 'file');
          if (!input) return;
          if (window !== top) {
            event.preventDefault();
            event.stopImmediatePropagation();
            return;
          }
          input.removeAttribute('capture');
          input.accept = 'application/octet-stream';
        }, true);
        """
      config.userContentController.addUserScript(
        WKUserScript(source: policy, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
    }
    config.userContentController.add(context.coordinator, name: "corona")
    config.setURLSchemeHandler(context.coordinator.movies, forURLScheme: "corona-movie")
    let view = WKWebView(frame: .zero, configuration: config)
    context.coordinator.bind(view)
    view.uiDelegate = context.coordinator
    view.navigationDelegate = context.coordinator
    view.isOpaque = false
    view.accessibilityViewIsModal = !minimized
    view.backgroundColor = UIColor(Color.coal)
    view.scrollView.isScrollEnabled = false
    if let baseURL = Self.baseURL, let page = Bundle.main.url(forResource: "call", withExtension: "html"),
      let html = try? String(contentsOf: page, encoding: .utf8)
    {
      view.loadHTMLString(html, baseURL: baseURL)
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
    private var watch: WatchSource?
    private var watchVersion = -1
    let movies = MovieScheme()
    private var offer: MovieOffer?
    private var moviePicker: MoviePicker?
    private var localMovie: URL? {
      didSet { if let oldValue, oldValue != localMovie { removeDownload(oldValue) } }
    }
    var ended = false
    init(route: CallDestination, minimize: @escaping () -> Void, exit: @escaping () -> Void) {
      self.route = route
      self.minimize = minimize
      self.exit = exit
    }
    private func matchesRoom(_ origin: WKSecurityOrigin) -> Bool {
      origin.protocol == "https" && origin.host == RoomPage.baseURL?.host && (origin.port == 0 || origin.port == 443)
    }
    func webView(
      _ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
      initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
      decisionHandler(.deny)
    }
    private func trusted(_ view: WKWebView, _ frame: WKFrameInfo) -> Bool {
      !ended && pageReady && view === roomView && frame.isMainFrame && matchesRoom(frame.securityOrigin)
    }
    private var opening = true
    func webView(
      _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
      guard !ended, view === roomView, let frame = action.targetFrame, let url = action.request.url,
        !action.shouldPerformDownload, action.navigationType == .other, action.request.httpMethod == "GET"
      else { return decisionHandler(.cancel) }
      if frame.isMainFrame {
        // loadHTMLString is the sole top-level navigation for this WebView.
        guard opening, action.sourceFrame.isMainFrame,
          url == RoomPage.baseURL || url.absoluteString == "about:blank"
        else { return decisionHandler(.cancel) }
        opening = false
        return decisionHandler(.allow)
      }
      decisionHandler(pageReady && leave != nil && watch?.permits(url) == true ? .allow : .cancel)
    }
    func webView(
      _ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
      decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
      guard !ended, view === roomView, response.canShowMIMEType, let url = response.response.url else {
        return decisionHandler(.cancel)
      }
      if response.isForMainFrame {
        let bundled = url == RoomPage.baseURL || url.absoluteString == "about:blank"
        return decisionHandler(!pageReady && bundled ? .allow : .cancel)
      }
      decisionHandler(pageReady && leave != nil && watch?.permits(url) == true ? .allow : .cancel)
    }
    func webView(
      _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
      for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
      nil
    }
    @available(iOS 18.4, *)
    func webView(
      _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
      completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
    ) {
      guard trusted(webView, frame), !hidden, leave != nil, moviePicker == nil, watch == nil || watch?.kind == "local",
        !parameters.allowsMultipleSelection, !parameters.allowsDirectories,
        UIApplication.shared.applicationState == .active, let host = webView.window?.rootViewController,
        host.presentedViewController == nil
      else { return completionHandler(nil) }
      let picker = MoviePicker()
      moviePicker = picker
      let selection = watch
      picker.show(in: webView, from: host) { [weak self, weak picker] movie in
        guard let self, let picker, moviePicker === picker else {
          movie?.discard()
          return completionHandler(nil)
        }
        moviePicker = nil
        guard !ended, !hidden, leave != nil, watch == selection, watchVersion != .max, case .local(let file) = movie
        else {
          movie?.discard()
          return completionHandler(nil)
        }
        localMovie = file
        completionHandler([file])
      }
    }
    private var pageReady = false
    private var joinedPage = false
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      guard webView === roomView, !ended else { return }
      close()
      exit()
    }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
      guard !ended, view === roomView, !pageReady else { return }
      opening = false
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
      guard trusted(webView, frame), matchesRoom(origin) else {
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
      movies.browser = webView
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
    private func currentPeer(_ body: [String: Any]) -> Bool {
      guard let peer = leave?["peer"] as? String, let key = leave?["key"] as? String else { return false }
      return body["peer"] as? String == peer && body["key"] as? String == key
    }
    private func setWatch(_ source: WatchSource?, version: Int, startingLocal: Bool = false) {
      watchVersion = version
      if watch != source || version == .max || version < 0 {
        let startingShare =
          watch == nil && source?.sending == true && offer?.starting == true && source?.stream == offer?.file.info
        if !startingShare { releaseMovies() }
        moviePicker?.cancel()
        if !startingLocal { localMovie = nil }
        watch = source
      }
    }
    private func observeWatch(_ payload: [String: Any]) {
      // Missing means unchanged. A newer null snapshot revokes an earlier
      // grant even when an old long poll finishes after the stop command.
      guard let snapshot = payload["watch"], let version = watchNumber(payload["version"]), version > watchVersion
      else {
        return
      }
      // Only our own start can adopt a file chosen before a watch ID
      // existed. Another participant might have started a movie first.
      let next = WatchSource(snapshot)
      let own = watchFlag((snapshot as? [String: Any])?["own"]) == true
      setWatch(next, version: version, startingLocal: watch == nil && next?.kind == "local" && own)
    }
    private func movieReply(_ id: Int, _ data: Any) {
      guard !ended else { return }
      roomView?.callAsyncJavaScript(
        "complete(id,{data:value})", arguments: ["id": id, "value": data], in: nil, in: .page,
        completionHandler: nil)
    }

    private func movieError(_ id: Int, code: Int = 409) {
      guard !ended else { return }
      let reason = code == 409 ? "This viewing session has ended." : "Could not download this item."
      roomView?.callAsyncJavaScript(
        "complete(id,{error:message,code:code})", arguments: ["id": id, "message": localCopy(reason), "code": code],
        in: nil, in: .page, completionHandler: nil)
    }

    private func releaseMovies() {
      if moviePicker?.sharing == true { moviePicker?.cancel() }
      offer?.demand?.cancel()
      offer?.transfer?.cancel()
      offer?.transfer = nil
      offer = nil
      movies.replace(with: nil)
    }

    private func pickSharedMovie(_ id: Int, in view: WKWebView) {
      guard !hidden, leave != nil, watchVersion != .max, watch == nil, moviePicker == nil, offer?.starting != true,
        UIApplication.shared.applicationState == .active, let host = view.window?.rootViewController,
        host.presentedViewController == nil
      else { return movieReply(id, NSNull()) }
      releaseMovies()
      let picker = MoviePicker(sharing: true)
      moviePicker = picker
      picker.show(in: view, from: host) { [weak self, weak picker] result in
        guard let self, let picker, moviePicker === picker else {
          result?.discard()
          return
        }
        moviePicker = nil
        guard !ended, !hidden, leave != nil, watchVersion != .max, watch == nil, let result else {
          result?.discard()
          return movieReply(id, NSNull())
        }
        guard case .share(let file) = result else {
          result.discard()
          return movieError(id, code: 415)
        }
        let preview = MovieOffer(file)
        offer = preview
        movies.replace(with: preview.playback)
        movieReply(id, ["url": preview.playback.url, "size": file.info.size, "mime": file.info.mime])
      }
    }

    private func playMovie(_ body: [String: Any], id: Int) {
      guard leave != nil, let active = watch, body["id"] as? String == active.id else { return movieError(id) }
      let playback: MoviePlayback
      if active.sending {
        guard let offer, offer.session == active.id else { return movieError(id) }
        playback = offer.playback
      } else if let stream = active.stream {
        playback = MoviePlayback(
          service: route.transport, path: route.endpoint + "/playback/" + active.id, expected: stream)
      } else if active.kind == "drive", let file = Int(active.source), let path = try? route.driveVideoPath(file) {
        playback = MoviePlayback(service: route.transport, path: path, expected: nil)
      } else {
        return movieError(id)
      }
      movies.replace(with: playback)
      movieReply(id, ["url": playback.url])
    }

    // The local feed action consumes exactly one unspent server demand.
    // JS supplies neither bytes nor a path, and never receives the file data.
    private func supplyMovie(_ body: [String: Any], id: Int, next: Bool) {
      let command = next ? body["data"] as? [String: Any] : body
      guard leave != nil, let active = watch, active.sending, command?["id"] as? String == active.id,
        let offer, offer.session == active.id, offer.file.info == active.stream, !next || currentPeer(body)
      else { return movieError(id) }
      guard (next ? offer.demand : offer.transfer) == nil else { return movieError(id, code: 429) }
      let requested = offer.requested
      offer.requested = nil
      if !next {
        guard let requested, watchNumber(body["offset"]) == requested.lowerBound,
          watchNumber(body["limit"]) == requested.count
        else { return movieError(id) }
      }
      let job = Task {
        defer {
          if next { offer.demand = nil } else { offer.transfer = nil }
        }
        do {
          try Task.checkCancellation()
          if next {
            let raw = try await route.transport.raw(route.endpoint, "POST", json: body)
            guard !Task.isCancelled, self.offer === offer, watch == active,
              let reply = try JSONSerialization.jsonObject(with: raw) as? [String: Any]
            else { return movieError(id) }
            if watchFlag(reply["idle"]) == true { return movieReply(id, ["idle": true]) }
            guard let offset = watchNumber(reply["offset"]), let limit = watchNumber(reply["limit"]),
              offer.file.info.accepts(offset: offset, limit: limit)
            else { return movieError(id) }
            offer.requested = offset..<(offset + limit)
            movieReply(id, ["offset": offset, "limit": limit])
          } else if let requested {
            let bytes = try await offer.file.read(at: requested.lowerBound)
            guard !Task.isCancelled, self.offer === offer, watch == active, bytes.count == requested.count else {
              return movieError(id)
            }
            let path = route.endpoint + "/playback/\(active.id)/\(requested.lowerBound)"
            let raw = try await route.transport.raw(path, "POST", bytes: bytes)
            guard !Task.isCancelled, self.offer === offer, watch == active,
              let reply = try JSONSerialization.jsonObject(with: raw) as? [String: Any], watchFlag(reply["ok"]) == true
            else { return movieError(id) }
            movieReply(id, ["ok": true])
          }
        } catch {
          let status =
            (error as? AppIssue)?.status ?? ((error as? URLError)?.code == .userAuthenticationRequired ? 401 : 0)
          movieError(id, code: status)
        }
      }
      if next { offer.demand = job } else { offer.transfer = job }
    }
    private func releaseAudio() {
      setWatch(nil, version: .max)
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
      guard message.name == "corona", let view = message.webView, trusted(view, message.frameInfo),
        let string = message.body as? String, string.utf8.count < 68000,
        let packet = try? JSONSerialization.jsonObject(with: Data(string.utf8)) as? [String: Any],
        let id = packet["id"] as? Int, let body = packet["body"] as? [String: Any],
        let action = body["action"] as? String
      else { return }
      if action == "close" {
        close()
        exit()
        return
      }
      if action == "watchPick" {
        guard watchFlag(body["share"]) == true else { return movieReply(id, NSNull()) }
        return pickSharedMovie(id, in: view)
      }
      if action == "watchStream" { return playMovie(body, id: id) }
      if action == "watchRelease" {
        // A stopped player can finish after a replacement was opened. A
        // URL-scoped release must never revoke an active host's descriptor.
        if body["url"] == nil {
          releaseMovies()
        } else if let url = body["url"] as? String, movies.current?.url == url, offer?.session == nil,
          offer?.starting != true
        {
          releaseMovies()
        }
        return movieReply(id, true)
      }
      if action == "watchFeed" { return supplyMovie(body, id: id, next: false) }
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
      if action == "leave", currentPeer(body) { setWatch(nil, version: .max) }
      guard
        [
          "join", "signal", "media", "poll", "leave", "hand", "contacts", "route", "ring", "link", "admit", "revoke",
          "transfer", "choice", "watch",
        ].contains(action)
      else {
        return
      }
      var starting: MovieOffer?
      if action == "watch", let command = body["data"] as? [String: Any] {
        if command["op"] as? String == "next" { return supplyMovie(body, id: id, next: true) }
        if command["op"] as? String == "start", command["kind"] as? String == "stream" {
          guard currentPeer(body), let offer, !offer.starting, watch == nil, watchVersion != .max,
            command["source"] as? String == "", watchNumber(command["size"]) == offer.file.info.size,
            command["mime"] as? String == offer.file.info.mime
          else { return movieError(id) }
          offer.starting = true
          starting = offer
        }
      }
      Task { [weak view, weak starting] in
        defer { starting?.starting = false }
        var answer: [String: Any]
        do {
          let data = try await route.transport.raw(route.endpoint, "POST", json: body)
          var payload = try JSONSerialization.jsonObject(with: data)
          if action == "join", var details = payload as? [String: Any] {
            let relay = details.removeValue(forKey: "videoRelay") as? [String: Any]
            if let store = view?.configuration.websiteDataStore {
              store.proxyConfigurations = []
              if let relay, let proxy = videoProxy(relay) {
                store.proxyConfigurations = [proxy]
                details["videoRelay"] = true
              }
            }
            payload = details
          }
          if action == "join", let info = payload as? [String: Any],
            let peer = info["peer"] as? String, let key = info["key"] as? String
          {
            if !currentPeer(info) { setWatch(nil, version: -1) }
            leave = ["peer": peer, "key": key, "action": "leave"]
            if ended {
              close()
              return
            }
            nativeHeartbeat = info["keepalive"] as? Bool == true
            observeWatch(info)
            lastPoll = .now
            try? startAudio()
            renewWhileNeeded()
          }
          if action == "poll" || action == "watch", currentPeer(body), let info = payload as? [String: Any] {
            observeWatch(info)
            // A poll may have announced this watch first. Only the matching
            // start reply can promote the preview to a source for the room.
            if let starting, offer === starting, let snapshot = info["watch"], let acknowledged = WatchSource(snapshot),
              acknowledged == watch, acknowledged.sending, acknowledged.stream == starting.file.info
            {
              starting.session = acknowledged.id
            }
          }
          if action == "leave", currentPeer(body) {
            leave = nil
            releaseAudio()
          }
          answer = ["data": payload]
        } catch {
          let status =
            (error as? AppIssue)?.status ?? ((error as? URLError)?.code == .userAuthenticationRequired ? 401 : 0)
          if action == "poll", currentPeer(body), [401, 403, 404, 410].contains(status) {
            setWatch(nil, version: .max)
          }
          answer = ["error": error.localizedDescription, "code": status]
        }
        guard !ended else { return }
        view?.callAsyncJavaScript(
          "complete(id,response)", arguments: ["id": id, "response": answer], in: nil, in: .page,
          completionHandler: nil)
      }
    }

    // Isolate player traffic in the call's ephemeral store. Never accept a
    // proxy hostname or a list of destinations from a remote workspace.
    private func videoProxy(_ grant: [String: Any]) -> ProxyConfiguration? {
      guard let url = URL(string: route.transport.origin), url.scheme == "https", let host = url.host,
        let number = watchNumber(grant["port"]), (1...65535).contains(number),
        let port = NWEndpoint.Port(rawValue: UInt16(number)),
        let user = grant["user"] as? String, let ticket = grant["ticket"] as? String,
        ticket.utf8.count == 43, user.utf8.count <= 80
      else { return nil }
      var config = ProxyConfiguration(
        httpCONNECTProxy: .hostPort(host: NWEndpoint.Host(host), port: port),
        tlsOptions: NWProtocolTLS.Options())
      config.matchDomains = [
        "youtube-nocookie.com", "youtube.com", "googlevideo.com", "ytimg.com", "youtubei.googleapis.com",
        "vimeo.com", "vimeocdn.com", "rutube.ru", "rutubelist.ru", "vkvideo.ru", "vk.com", "vk.ru", "vkuser.net",
        "vk-cdn.net",
      ]
      config.allowFailover = false
      config.applyCredential(username: user, password: ticket)
      return config
    }
  }
}
