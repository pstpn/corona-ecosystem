import Foundation
import SwiftUI

@MainActor final class Hub: ObservableObject {
  @Published var session = Credential.get()
  @Published var groups: [Space] = []
  @Published var group: SpaceContents?
  @Published var room = 0 {
    didSet {
      guard room != oldValue else { return }
      if oldValue != 0 && (!draft.text.isEmpty || draft.reply != nil || draft.sending) {
        drafts[oldValue] = draft
      }
      draft = drafts.removeValue(forKey: room) ?? MessageDraft()
      locate = nil
      historyEnd = nil
      newDuringHistory = false
    }
  }
  @Published var messages: [Post] = []
  @Published var calls: [LiveRoom] = []
  @Published var serverRings: Bool?
  @Published var call: CallDestination? {
    didSet { if call == nil { minimized = false } }
  }
  @Published var minimized = false
  @Published private(set) var resolvedSpaces = false
  @Published var incoming: LiveRoom?
  @Published var missed: [MissedCall] = []
  @Published var switching = false
  weak var alerts: PhoneAlerts?
  var callRevision = 0
  private var pickerNext: Sheet?
  private var savedRooms: [Int: Int] = [:]
  func leavePicker(for next: Sheet) {
    pickerNext = next
    switching = false
  }
  func finishPicker() {
    if let next = pickerNext, session != nil, call == nil { sheet = next }
    pickerNext = nil
  }
  @Published var find = false
  @Published var locate: MessageTarget?
  @Published var earlier = false
  @Published private(set) var historyEnd: Int?
  @Published private(set) var newDuringHistory = false
  @Published var tab = 0
  @Published var error: String?
  @Published var online = true
  @Published var sheet: Sheet?
  private var drafts: [Int: MessageDraft] = [:]
  private(set) var draft = MessageDraft()
  let thumbnails = PhotoThumbnails()
  @Published var photo: OpenPhoto? {
    didSet {
      if let oldValue, oldValue.id != photo?.id { removeDownload(oldValue.url) }
    }
  }
  @Published var busy = false
  var revision = 0
  var chatRevision = 0
  private var pendingSpace: Int?
  private var lastGroupSync = Date.distantPast
  var needsGroupSync: Bool { !online || group == nil || Date().timeIntervalSince(lastGroupSync) > 30 }
  var api: Service { Service(origin: session?.origin ?? "", token: session?.token ?? "") }
  var base: String { "/spaces/\(group?.space.id ?? 0)" }
  var channel: String { "\(base)/rooms/\(room)" }
  var me: Int { session?.user.id ?? 0 }
  var owner: Bool { group?.space.owner == me }
  var direct: Bool { (group?.space.peer ?? 0) > 0 }
  var paused: Bool { group?.space.paused == 1 }
  var person: Member? { session?.user }
  var current: Room? { group?.rooms.first { $0.id == room } }
  var key: String { "selected-\(api.origin)-\(me)" }

  func report(_ e: Error) {
    if e is CancellationError || (e as? URLError)?.code == .cancelled { return }
    if (e as? URLError)?.code == .userAuthenticationRequired {
      forget()
      error = localCopy("Sign in again to continue.")
      return
    }
    error = e.localizedDescription
  }
  func run(_ body: @escaping @MainActor () async throws -> Void) {
    Task { do { try await body() } catch { report(error) } }
  }
  // MARK: - Session and invitations

  func signIn(_ origin: String, path: String, fields: [String: String]) async throws {
    let access: SessionInfo = try await Service(origin: origin).fetch(path, "POST", fields)
    let saved = Session(origin: origin, token: access.token, user: access.user)
    try Credential.put(saved)
    session = saved
  }
  func joinAfterSignIn(_ code: String, preview: InvitationPreview?) async throws {
    let client = api
    // The code field stays editable after scanning. Membership in the scanned
    // space only matters while the submitted code still matches that preview.
    let invitation: InvitationPreview?
    if let preview, preview.code == code {
      invitation = preview
    } else {
      invitation = try await client.previewInvitation(code)
    }
    guard session?.token == client.token else { return }
    guard let invitation else {
      throw AppIssue("Signed in. Ask the owner for a new invitation to join this space.")
    }

    let current: Me = try await client.fetch("/me")
    guard session?.token == client.token else { return }
    if current.spaces.contains(where: { $0.id == invitation.spaceID }) {
      try await reload(invitation.spaceID)
      return
    }
    do {
      let joined: NewID = try await client.fetch("/join", "POST", ["invite": invitation.code])
      if session?.token == client.token { try await reload(joined.id) }
    } catch let issue as AppIssue where issue.status == 404 || issue.status == 409 {
      guard session?.token == client.token else { return }
      try await reload(invitation.spaceID)
      if !groups.contains(where: { $0.id == invitation.spaceID }) {
        throw AppIssue("Signed in. Ask the owner for a new invitation to join this space.")
      }
    }
  }

  func forget() {
    resolvedSpaces = false
    thumbnails.clear()
    photo = nil
    alerts?.reset()
    callRevision += 1
    switching = false
    pickerNext = nil
    savedRooms.removeAll()
    incoming = nil
    missed = []
    revision += 1
    chatRevision += 1
    pendingSpace = nil
    Credential.clear()
    group = nil
    groups = []
    messages = []
    room = 0
    tab = 0
    drafts.removeAll()
    draft = MessageDraft()
    sheet = nil
    online = true
    session = nil
    calls = []
    serverRings = nil
    call = nil
    find = false
    locate = nil
  }
  func logout() {
    let client = api
    forget()
    Task { try? await client.send("/logout") }
  }
  // MARK: - Spaces and channels

  func reload(_ selected: Int? = nil, fromPicker: Bool = false) async throws {
    // Joining emits a membership event. A refresh triggered by that event can
    // supersede this request, but must keep the requested space until it loads.
    if let selected { pendingSpace = selected }
    revision += 1
    let ticket = revision
    // On cold launch request the last space alongside the membership list.
    // Never publish that result until the list and the session still match.
    let preferred = pendingSpace ?? group?.space.id ?? UserDefaults.standard.integer(forKey: key)
    let client = api
    let restoring = group == nil && preferred > 0 && !resolvedSpaces
    async let previous: SpaceContents? =
      restoring ? client.fetch("/spaces/\(preferred)") : nil
    // The picker already has the list. Fetch just the selected space, whose
    // endpoint performs a fresh membership check before returning any data.
    let quickSwitch = fromPicker && groups.contains { $0.id == selected }
    if !quickSwitch {
      let result: Me = try await api.fetch("/me")
      guard revision == ticket, session?.token == client.token else { return }
      groups = result.spaces
    }
    guard let target = groups.first(where: { $0.id == preferred }) ?? groups.first else {
      resolvedSpaces = true
      pendingSpace = nil
      group = nil
      photo = nil
      thumbnails.clear()
      calls = []
      missed = []
      incoming = nil
      alerts?.silence()
      call = nil
      find = false
      room = 0
      messages = []
      tab = 0
      sheet = nil
      return
    }
    let snapshot: SpaceContents
    do {
      if restoring && target.id == preferred, let saved = try await previous {
        snapshot = saved
      } else {
        snapshot = try await client.fetch("/spaces/\(target.id)")
      }
    } catch {
      if revision == ticket { pendingSpace = nil }
      throw error
    }
    guard revision == ticket, session?.token == client.token else { return }
    pendingSpace = nil
    if group?.space.id != target.id {
      thumbnails.clear()
      photo = nil
      if let previous = group?.space.id, room != 0 { savedRooms[previous] = room }
      messages = []
      room = 0
      earlier = false
      sheet = nil
    }
    group = snapshot
    resolvedSpaces = true
    lastGroupSync = Date()
    if paused && call?.endpoint.hasPrefix(base + "/") == true { call = nil }
    UserDefaults.standard.set(target.id, forKey: key)
    if !snapshot.rooms.contains(where: { $0.id == room }) {
      room = snapshot.rooms.first(where: { $0.id == savedRooms[target.id] })?.id ?? snapshot.rooms.first?.id ?? 0
    }
    if quickSwitch {
      // Dismiss immediately. The global call roster doesn't change on a
      // space switch and incoming call events keep it up to date.
      switching = false
      if direct && tab != 1 { tab = 1 } else if tab == 1 { try await refreshChat() }
      return
    }
    async let callsUpdated: Void = getCalls()
    if tab == 1 { try await refreshChat() }
    await callsUpdated
  }
  func openDirect(_ uid: Int) async throws {
    let target: NewID = try await api.fetch(base + "/direct", "POST", ["user": uid])
    sheet = nil
    try await reload(target.id)
    if let room = group?.rooms.first, group?.space.id == target.id { showRoom(room.id) }
  }
  func showRoom(_ id: Int, locating message: Int? = nil) {
    if room != id {
      messages = []
      earlier = false
    }
    room = id
    locate = message.map(MessageTarget.searchResult)
    if tab == 1 {
      if message == nil { run { try await self.refreshChat(.latest) } }
    } else {
      tab = 1
    }
  }

  // MARK: - Message history

  func revealMessage(_ target: MessageTarget) async throws {
    let path = channel
    let id = target.id
    // Search also opens from Spaces, where the conversation is not kept live.
    // A cached match says nothing about posts that arrived while away.
    switch target {
    case .searchResult: try await refreshChat(.latest)
    case .quote: break
    }
    guard !Task.isCancelled, channel == path, locate == target, !messages.contains(where: { $0.id == id }) else {
      return
    }
    let page: Page = try await api.fetch(path + "/messages?before=\(id + 1)")
    guard !Task.isCancelled, channel == path, locate == target else { return }
    guard page.messages.last?.id == id else { throw AppIssue("Message no longer available.") }
    chatRevision += 1
    historyEnd = id
    messages = page.messages
    earlier = page.more
  }

  enum HistoryUpdate { case current, older, newer, latest }
  func refreshChat(_ update: HistoryUpdate = .current) async throws {
    if room == 0 { return }
    // A quote can be years behind the live conversation. Don't fetch every
    // intervening page on the next arrival or replace the page being read.
    if historyEnd != nil && update == .newer {
      newDuringHistory = true
      return
    }
    chatRevision += 1
    let ticket = chatRevision
    let endpoint = channel
    var suffix = ""
    if update == .older, let first = messages.first {
      suffix = "?before=\(first.id)"
    } else if let historyEnd, update != .latest {
      suffix = "?before=\(historyEnd + 1)"
    } else if update == .newer, let last = messages.last {
      suffix = "?after=\(last.id)"
    }
    let page: Page = try await api.fetch(endpoint + "/messages" + suffix)
    guard endpoint == channel, chatRevision == ticket else { return }
    if update == .latest {
      historyEnd = nil
      newDuringHistory = false
    }
    if update == .older {
      messages = page.messages + messages
      earlier = page.more
    } else if update == .newer && !suffix.isEmpty {
      let existing = Set(messages.map(\.id))
      messages.append(contentsOf: page.messages.filter { !existing.contains($0.id) })
      if page.more { try await refreshChat(.newer) }
    } else if page.more, let first = page.messages.first,
      messages.contains(where: { $0.id == first.id })
    {
      messages = messages.prefix(while: { $0.id < first.id }) + page.messages
    } else {
      messages = page.messages
      earlier = page.more
    }
  }

  func react(to post: Post, with emoji: String) {
    let path = channel
    let client = api
    let endpoint = base + "/messages/\(post.id)/react"
    run {
      try await client.send(endpoint, ["emoji": emoji])
      if self.channel == path && self.session?.token == client.token { try await self.refreshChat() }
    }
  }

  func readThrough(_ id: Int, in roomID: Int) async -> Bool {
    guard tab == 1, room == roomID, historyEnd == nil, id == messages.last?.id else { return false }
    let path = channel
    let client = api
    do { try await client.send(path + "/read", ["last": id]) } catch { return false }
    // Keep the channel and space badges current without reloading the entire space.
    guard session?.token == client.token, channel == path, var snapshot = group,
      let index = snapshot.rooms.firstIndex(where: { $0.id == roomID }),
      snapshot.rooms[index].latest <= id, snapshot.rooms[index].unread > 0
    else { return true }
    snapshot.rooms[index].unread = 0
    snapshot.space.unread = snapshot.rooms.reduce(0) { $0 + $1.unread }
    group = snapshot
    if let index = groups.firstIndex(where: { $0.id == snapshot.space.id }) {
      groups[index].unread = snapshot.space.unread
    }
    return true
  }
  // MARK: - Live updates

  func stream() async {
    guard session != nil else { return }
    let client = api
    var backoff: Double = 2
    while !Task.isCancelled && session?.token == client.token {
      do {
        try await reload()
        var req = try client.request("/watch")
        req.timeoutInterval = 70
        let (bytes, response) = try await client.network.bytes(for: req)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
          throw AppIssue(localCopy("Server not available."))
        }
        online = true
        backoff = 2
        for try await line in bytes.lines {
          if Task.isCancelled || session?.token != client.token { return }
          guard line.hasPrefix("data: "), let data = String(line.dropFirst(6)).data(using: .utf8),
            let event = try? JSONDecoder().decode(Change.self, from: data)
          else { continue }
          if event.kind == "ready" {
            await getCalls()
            continue
          }
          if event.kind == "call" || event.kind == "ring" {
            if let ended = event.endedInvite { cancelIncoming(ended) }
            await getCalls()
            continue
          }
          if event.actor != me && ["message", "events", "files"].contains(event.kind) {
            alerts?.activity(event)
          }
          if event.kind == "message" && tab == 1 && event.space == group?.space.id
            && event.room == room
          {
            try await refreshChat(.newer)
          } else {
            try await reload()
          }
        }
      } catch {
        if Task.isCancelled { return }
        if (error as? URLError)?.code == .userAuthenticationRequired {
          report(error)
          return
        }
        online = false
      }
      try? await Task.sleep(for: .seconds(backoff))
      backoff = min(backoff * 1.7, 25)
    }
  }
  // MARK: - File transfers

  func upload(_ url: URL, to roomID: Int) async throws {
    let scope = url.startAccessingSecurityScopedResource()
    defer { if scope { url.stopAccessingSecurityScopedResource() } }
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    guard size <= 67_108_864 else { throw AppIssue(localCopy("Choose a file up to 64 MB.")) }
    let name =
      url.lastPathComponent.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
    let path = base + "/files?name=" + name + "&room=\(roomID)"
    let data = try await Task.detached { try Data(contentsOf: url, options: .mappedIfSafe) }.value
    _ = try await api.raw(path, "POST", bytes: data)
    try await reload()
  }
  func openFile(_ file: SharedFile, sharing: Bool = false) {
    guard !busy else { return }
    let path = base + "/files/\(file.id)"
    busy = true
    run {
      defer { self.busy = false }
      try await self.download(path, name: file.name, preview: file.image && !sharing)
    }
  }

  func download(_ path: String, name: String, preview: Bool = false) async throws {
    let client = api
    let space = base
    let req = try client.request(path)
    let (source, response) = try await client.network.download(for: req)
    defer { try? FileManager.default.removeItem(at: source) }
    guard !Task.isCancelled, client.token == session?.token, base == space else { return }
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw AppIssue(localCopy("Could not download this item."))
    }
    let target = try prepareDownload(source, name: name)
    if preview { photo = OpenPhoto(url: target) } else { sheet = .share(target) }
  }
}
