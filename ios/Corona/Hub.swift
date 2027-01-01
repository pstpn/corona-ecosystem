import Foundation
import SwiftUI

// Kept only for the signed-in session. Changing a filter must not invalidate
// the chat, call or other tabs on every keystroke.
@MainActor @Observable final class SpaceContext {
  enum Files { case all, photos, videos }
  enum Kind: String, CaseIterable { case all, message, file, event, person, channel }
  var fileFilter = ""
  var files = Files.all
  var firstFile: Int?
  struct RecordingTarget: Equatable { let id, screen: Int }
  var openRecording: RecordingTarget?
  var past = false
  var day: Date?
  var firstEvent: Int?
  var query = ""
  var kind = Kind.all
  var related = true
  var firstResult: String?
  var dismissedPanel = 0
  var callRoom: Int?
  var chatTitleHidden = false

  func matchingFiles(in space: SpaceContents?) -> [SharedFile] {
    let source = space?.files ?? []
    let needle = fileFilter.trimmingCharacters(in: .whitespacesAndNewlines)
    if needle.isEmpty && files == .all { return source }
    return source.filter { file in
      guard needle.isEmpty || file.name.localizedStandardContains(needle) else { return false }
      switch files {
      case .all: return true
      case .photos: return file.image
      case .videos: return file.video
      }
    }
  }

  func matchingEvents(in space: SpaceContents?, now: Date = Date(), calendar: Calendar = .current) -> [Gathering] {
    let source = space?.events ?? []
    if let day { return source.filter { calendar.isDate($0.date, inSameDayAs: day) } }
    if past { return source.reversed().filter { $0.finish < now } }
    return source.filter { $0.finish >= now }
  }
}

@MainActor @Observable private final class ReactionActivity {
  var pending: [Int: [String: Bool]] = [:]
  @ObservationIgnored var refresh = Set<Int>()
  @ObservationIgnored var reading = Set<Int>()
  @ObservationIgnored var revision: [Int: Int] = [:]
}

@MainActor final class Hub: ObservableObject {
  private struct Conversation: Hashable {
    let space, room: Int
  }

  @Published var session = Credential.get()
  @Published var groups: [Space] = []
  @Published var group: SpaceContents?
  @Published var room = 0 {
    didSet {
      guard room != oldValue else { return }
      screenRevision += 1
      let space = group?.space.id ?? 0
      if oldValue != 0 && space != 0 && draft.hasContent {
        drafts[Conversation(space: space, room: oldValue)] = draft
      }
      draft = drafts.removeValue(forKey: Conversation(space: space, room: room)) ?? MessageDraft()
      locate = nil
      historyEnd = nil
      newDuringHistory = false
      latestArrival = nil
      latestRemoval = nil
      chatLoad = .loading
      history = HistoryRead()
      earlier = false
      tailIncomplete = false
      unpaged.removeAll()
      pendingUpdates.removeAll()
      reactionActivity = ReactionActivity()
    }
  }
  @Published var messages: [Post] = [] {
    didSet { draft.receive(messages, member: me) }
  }
  // An individual POST can return before the watch feed. Show the real
  // response immediately, without advancing the history cursor past a gap.
  private var unpaged: Set<Int> = []
  @Published private var tailIncomplete = false
  var historyCaughtUp: Bool { unpaged.isEmpty && !tailIncomplete && chatLoad == .ready }
  private(set) var latestArrival: Int?
  private(set) var latestRemoval: Int?
  enum ChatLoad: Equatable {
    case loading, ready
    case failed(String)
  }
  @Published private(set) var chatLoad = ChatLoad.loading

  // The head and tail of a conversation can load independently. A different
  // room or a jump to a quoted page invalidates both, even after A → B → A.
  private final class HistoryRead {
    var before: Int?
    var earlierChanged = false
    var request: UUID?
    var returning = false
    var needsTail = false
    var verifyEarlier = false
  }
  private var history = HistoryRead()
  private var pendingUpdates: [Int: UUID] = [:]
  private var reactionActivity = ReactionActivity()
  private var postRevision = 0
  @Published var calls: [LiveRoom] = []
  @Published var serverRings: Bool?
  @Published var call: CallDestination? {
    didSet {
      screenRevision += 1
      if call == nil { minimized = false } else { cancelRoute() }
    }
  }
  @Published var minimized = false {
    didSet {
      if minimized != oldValue { screenRevision += 1 }
      if !minimized && call != nil { cancelRoute() }
    }
  }
  @Published private(set) var resolvedSpaces = false
  @Published var incoming: LiveRoom?
  @Published var missed: [MissedCall] = []
  @Published var switching = false {
    didSet {
      if switching != oldValue { screenRevision += 1 }
      if !switching {
        cancelPickerSwitch()
      } else {
        // Opening the chooser supersedes an unfinished notification route,
        // including when the user explicitly keeps the active space.
        cancelRoute()
      }
    }
  }
  @Published private(set) var pickerTarget: Space?
  struct PickerFailure {
    let id: Int
    let message: String
  }
  @Published private(set) var pickerFailure: PickerFailure?
  @Published private(set) var context = SpaceContext()
  private var pickerTask: Task<Void, Never>?
  private var needsRefreshAfterPicker = false
  private var contexts: [Int: SpaceContext] = [:]
  private var recentSpaces: [Int] = []
  private var recentDirects: [Int] = []
  var previousSpace: Int? { recentSpaces.first { $0 != group?.space.id } }
  var previousDirect: Int? { recentDirects.first { $0 != group?.space.id } }
  weak var alerts: PhoneAlerts?
  var callRevision = 0
  private var pickerNext: Sheet?
  private var savedRooms: [Int: Int] = [:]
  func leavePicker(for next: Sheet) {
    pickerNext = next
    switching = false
  }
  func finishPicker() {
    if let next = pickerNext, session != nil, call == nil || minimized {
      sheet = next
    } else {
      context.dismissedPanel += 1
    }
    pickerNext = nil
  }
  @Published var find = false {
    didSet {
      if find != oldValue { screenRevision += 1 }
      if find { cancelRoute() }
    }
  }
  @Published var attachment: UploadRequest?
  @Published var locate: MessageTarget?
  @Published var earlier = false
  @Published private(set) var historyEnd: Int?
  @Published private(set) var newDuringHistory = false
  @Published var tab = 0 {
    didSet { if tab != oldValue { screenRevision += 1 } }
  }
  @Published var error: String?
  @Published var online = true
  @Published private(set) var reconnectAttempt = 0
  @Published private(set) var reconnecting = false
  @Published var sheet: Sheet? {
    didSet {
      if sheet != nil || oldValue != nil { screenRevision += 1 }
      if sheet != nil { cancelRoute() }
    }
  }
  // An operation started before A → B → A still belongs to the old screen.
  private(set) var screenRevision = 0
  private var drafts: [Conversation: MessageDraft] = [:]
  private(set) var draft = MessageDraft()
  let thumbnails = PhotoThumbnails()
  @Published var photo: OpenPhoto? {
    didSet {
      if oldValue?.id != photo?.id { screenRevision += 1 }
      if let oldValue, oldValue.id != photo?.id { removeDownload(oldValue.url) }
    }
  }
  @Published private(set) var busy = false
  var revision = 0
  private struct SpaceRoute {
    let id: Int
    let onArrival: ((Hub) -> Void)?
  }
  @Published private var pendingSpace: SpaceRoute?
  var changingSpace: Bool { pickerTarget != nil || pendingSpace != nil }
  private var workspaceVisible: Bool {
    (call == nil || minimized) && sheet == nil && !find && !switching && photo == nil && !changingSpace
  }
  var chatVisible: Bool { tab == 1 && workspaceVisible && attachment == nil }
  var canSend: Bool {
    session != nil && current != nil && !paused && workspaceVisible
  }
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
  var selectedCallRoom: Room? {
    group?.rooms.first { $0.id == context.callRoom } ?? current ?? group?.rooms.first
  }
  var key: String { "selected-\(api.origin)-\(me)" }

  func selectTab(_ destination: Int) {
    cancelRoute()
    guard tab == destination else {
      tab = destination
      return
    }
    // Reselecting a tab scrolls home without throwing away its filters.
    if tab == 2 { context.firstFile = context.matchingFiles(in: group).first?.id }
    if tab == 3 { context.firstEvent = context.matchingEvents(in: group).first?.id }
  }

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
    let token = session?.token
    Task {
      guard session?.token == token else { return }
      do { try await body() } catch {
        if token == nil || session?.token == token { report(error) }
      }
    }
  }
  // MARK: - Session and invitations

  func signIn(_ origin: String, path: String, fields: [String: String]) async throws {
    let access: SessionInfo = try await Service(origin: origin).fetch(path, "POST", fields)
    let saved = Session(origin: origin, token: access.token, user: access.user)
    try Credential.put(saved)
    session = saved
  }
  func updateName(_ name: String) async throws {
    let client = api
    try await client.send("/me", ["name": name], method: "PATCH")
    guard session?.token == client.token else { return }
    let profile: Me = try await client.fetch("/me")
    guard session?.token == client.token, session?.user.id == profile.user.id else { return }
    let updated = Session(origin: client.origin, token: client.token, user: profile.user)
    try Credential.put(updated)
    session = updated
    try await reload()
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
    needsRefreshAfterPicker = false
    switching = false
    pickerNext = nil
    savedRooms.removeAll()
    contexts.removeAll()
    context = SpaceContext()
    recentSpaces.removeAll()
    recentDirects.removeAll()
    incoming = nil
    missed = []
    revision += 1
    pendingSpace = nil
    attachment = nil
    busy = false
    Credential.clear()
    group = nil
    groups = []
    messages = []
    room = 0
    earlier = false
    error = nil
    tab = 0
    drafts.removeAll()
    draft = MessageDraft()
    sheet = nil
    online = true
    reconnecting = false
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

  // The chooser owns the request until both the destination and its first
  // chat page are ready. A swipe, a second choice or a call cancels the intent.
  func chooseSpace(_ target: Space) {
    guard switching, session != nil, pickerTarget?.id != target.id else { return }
    if group?.space.id == target.id {
      switching = false
      if direct { tab = 1 }
      return
    }
    pickerTask?.cancel()
    pickerFailure = nil
    pendingSpace = nil
    pickerTarget = target
    revision += 1
    let ticket = revision
    let client = api
    pickerTask = Task { [weak self] in
      do {
        let snapshot: SpaceContents = try await client.fetch("/spaces/\(target.id)")
        try Task.checkCancellation()
        guard let self, revision == ticket, session?.token == client.token else { return }
        guard snapshot.space.id == target.id, let roomID = preferredRoom(in: snapshot) else {
          throw AppIssue("This space is no longer available.", status: 404)
        }
        let isDirect = (snapshot.space.peer ?? 0) > 0
        let page: Page? =
          tab == 1 || isDirect
          ? try await client.fetch("/spaces/\(target.id)/rooms/\(roomID)/messages") : nil
        try Task.checkCancellation()
        guard switching, revision == ticket, session?.token == client.token else { return }
        apply(snapshot)
        if let page { installHistory(page) }
        if isDirect { tab = 1 }
        pickerTask = nil
        switching = false
      } catch {
        guard let self, !Task.isCancelled, revision == ticket, session?.token == client.token else { return }
        pickerTask = nil
        pickerTarget = nil
        if (error as? URLError)?.code == .userAuthenticationRequired {
          report(error)
        } else {
          let issue = error as? AppIssue
          let missing = issue?.status == 403 || issue?.status == 404
          pickerFailure = PickerFailure(
            id: target.id,
            message: missing ? localCopy("This space is no longer available.") : localCopy("Couldn’t open this space."))
          refreshAfterPicker()
        }
      }
    }
  }

  func cancelPickerSwitch() {
    guard pickerTask != nil || pickerTarget != nil || pickerFailure != nil || needsRefreshAfterPicker else { return }
    pickerTask?.cancel()
    pickerTask = nil
    pickerTarget = nil
    pickerFailure = nil
    refreshAfterPicker()
  }

  private func refreshAfterPicker() {
    guard needsRefreshAfterPicker else { return }
    needsRefreshAfterPicker = false
    run { try await self.reload() }
  }

  private func preferredRoom(in snapshot: SpaceContents) -> Int? {
    let preferred = group?.space.id == snapshot.space.id ? room : savedRooms[snapshot.space.id]
    return snapshot.rooms.first(where: { $0.id == preferred })?.id ?? snapshot.rooms.first?.id
  }

  private func apply(_ snapshot: SpaceContents) {
    let destination = snapshot.space.id
    let nextRoom = preferredRoom(in: snapshot) ?? 0
    if group?.space.id != destination {
      thumbnails.clear()
      photo = nil
      if let previous = group?.space.id {
        if direct {
          recentDirects = [previous] + recentDirects.filter { $0 != previous }.prefix(1)
        } else {
          recentSpaces = [previous] + recentSpaces.filter { $0 != previous }.prefix(1)
        }
        if room != 0 { savedRooms[previous] = room }
        contexts[previous] = context
      }
      context = contexts.removeValue(forKey: destination) ?? SpaceContext()
      // Stash the old draft before installing the new space, even when both
      // rooms have the same number or the same display name.
      room = 0
      sheet = nil
      find = false
      UserDefaults.standard.set(destination, forKey: key)
    }
    if room != nextRoom { messages = [] }
    group = snapshot
    if room != nextRoom { room = nextRoom }
    if !resolvedSpaces { resolvedSpaces = true }
    lastGroupSync = Date()
    if paused && call?.endpoint.hasPrefix(base + "/") == true { call = nil }
  }

  private func cancelRoute() {
    guard pendingSpace != nil else { return }
    revision += 1
    pendingSpace = nil
  }

  func reload(_ selected: Int? = nil, onArrival: ((Hub) -> Void)? = nil) async throws {
    if pickerTarget != nil && selected == nil {
      // A watch event must neither choose a different space nor get lost.
      needsRefreshAfterPicker = true
      return
    }
    if selected != nil && switching {
      needsRefreshAfterPicker = false
      switching = false
    }
    // Joining emits a membership event. A refresh triggered by that event can
    // supersede this request, but must keep the requested space until it loads.
    if let selected {
      screenRevision += 1
      pendingSpace = SpaceRoute(id: selected, onArrival: onArrival)
    }
    revision += 1
    let ticket = revision
    defer { if ticket == revision && pendingSpace != nil { pendingSpace = nil } }
    do {
      try await fetchSpaces(ticket: ticket)
    } catch {
      guard ticket == revision, !Task.isCancelled else { return }
      throw error
    }
  }

  private func fetchSpaces(ticket: Int) async throws {
    // On cold launch request the last space alongside the membership list.
    // Never publish that result until the list and the session still match.
    let preferred = pendingSpace?.id ?? group?.space.id ?? UserDefaults.standard.integer(forKey: key)
    let client = api
    let restoring = group == nil && preferred > 0 && !resolvedSpaces
    async let previous: SpaceContents? =
      restoring ? client.fetch("/spaces/\(preferred)") : nil
    let result: Me = try await client.fetch("/me")
    guard !Task.isCancelled, revision == ticket, session?.token == client.token else { return }
    if groups != result.spaces { groups = result.spaces }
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
      attachment = nil
      room = 0
      messages = []
      earlier = false
      draft = MessageDraft()
      drafts.removeAll()
      savedRooms.removeAll()
      contexts.removeAll()
      context = SpaceContext()
      recentSpaces.removeAll()
      recentDirects.removeAll()
      tab = 0
      sheet = nil
      return
    }
    let snapshot: SpaceContents
    if restoring && target.id == preferred, let saved = try await previous {
      snapshot = saved
    } else {
      snapshot = try await client.fetch("/spaces/\(target.id)")
    }
    guard !Task.isCancelled, revision == ticket, session?.token == client.token else { return }
    guard snapshot.space.id == target.id else { throw AppIssue("This space is no longer available.") }
    let route = pendingSpace
    if route != nil { pendingSpace = nil }
    apply(snapshot)
    // Only the request that commits this selection may open a chat or call.
    // A watch refresh can inherit it, a newer selection replaces it.
    if let route, route.id == snapshot.space.id { route.onArrival?(self) }
    let memberships = Set(groups.map(\.id))
    recentSpaces.removeAll { !memberships.contains($0) }
    recentDirects.removeAll { !memberships.contains($0) }
    contexts = contexts.filter { memberships.contains($0.key) }
    savedRooms = savedRooms.filter { memberships.contains($0.key) }
    drafts = drafts.filter { memberships.contains($0.key.space) }
    async let callsUpdated: Void = getCalls()
    if tab == 1 { try await refreshChat() }
    await callsUpdated
  }
  func openDirect(_ uid: Int) async throws {
    let client = api
    let origin = context
    let presenting = screenRevision
    let target: NewID = try await client.fetch(base + "/direct", "POST", ["user": uid])
    guard session?.token == client.token, origin === context, presenting == screenRevision, !switching else { return }
    sheet = nil
    try await reload(target.id) { hub in
      if let room = hub.group?.rooms.first { hub.showRoom(room.id) }
    }
  }
  func showRoom(_ id: Int, locating message: Int? = nil) {
    guard group?.rooms.contains(where: { $0.id == id }) == true else { return }
    cancelRoute()
    if room != id { messages = [] }
    room = id
    locate = message.map(MessageTarget.searchResult)
    if tab == 1 {
      if message == nil {
        let selection = history
        run {
          guard self.history === selection, self.tab == 1, self.locate == nil else { return }
          try await self.refreshChat(.latest)
        }
      }
    } else {
      tab = 1
    }
  }

  // MARK: - Message history

  func retryChat() {
    guard case .failed = chatLoad, room != 0, tab == 1 else { return }
    let selection = history
    chatLoad = .loading
    run {
      guard self.history === selection else { return }
      try await self.refreshChat()
    }
  }

  private func noteArrival() {
    if historyEnd != nil { newDuringHistory = true }
    if history.request != nil { history.needsTail = true }
  }

  private func noteChange(_ id: Int) {
    postRevision += 1
    if let first = history.before, id < first { history.earlierChanged = true }
  }

  func acceptSent(_ post: Post) {
    guard post.user == me else { return }
    if historyEnd != nil {
      noteArrival()
      return
    }
    guard post.id > (messages.last(where: { !unpaged.contains($0.id) })?.id ?? 0), !unpaged.contains(post.id)
    else { return }
    unpaged.insert(post.id)
    postRevision += 1
    let position = messages.firstIndex(where: { $0.id > post.id }) ?? messages.endIndex
    messages.insert(post, at: position)
  }

  func acceptEdit(_ id: Int, text: String, edited: Double) {
    // The watch feed can have delivered this edit, or a more recent one,
    // while the save request was awaiting its response.
    guard let post = messages.first(where: { $0.id == id }), post.user == me,
      (post.edited ?? 0) < edited
    else { return }
    let updated = Post(
      id: id, user: post.user, name: post.name, text: text, created: post.created, edited: edited,
      file: post.file, event: post.event, reply: post.reply, replyText: post.replyText, replyName: post.replyName,
      reactions: post.reactions, source: post.source, client: post.client)
    reconcilePost(id, with: updated)
  }

  // Discard both data and errors from a superseded request. The URL alone
  // cannot distinguish an old visit to the same channel or account.
  private func readPage(_ query: String, while current: () -> Bool) async throws -> Page? {
    let selection = history
    let client = api
    let result: Result<Page, Error>
    do {
      result = .success(try await client.fetch(channel + "/messages" + query))
    } catch { result = .failure(error) }
    guard !Task.isCancelled, history === selection, session?.token == client.token, current() else { return nil }
    return try result.get()
  }

  func revealMessage(_ target: MessageTarget) async throws {
    let selection = history
    let id = target.id
    guard id > 0, id < Int.max else { throw AppIssue("Message no longer available.") }
    // Search also opens from Spaces, where the conversation is not kept live.
    // A cached match says nothing about posts that arrived while away.
    switch target {
    case .searchResult:
      try await refreshChat(.latest)
      guard chatLoad == .ready else { throw CancellationError() }
    case .quote: break
    }
    guard !Task.isCancelled, history === selection, locate == target, !messages.contains(where: { $0.id == id }) else {
      return
    }
    while !Task.isCancelled {
      let version = postRevision
      guard let page = try await readPage("?before=\(id + 1)", while: { locate == target }) else { return }
      guard version == postRevision else { continue }
      guard page.messages.last?.id == id else { throw AppIssue("Message no longer available.") }
      history = HistoryRead()
      historyEnd = id
      tailIncomplete = false
      installHistory(page, through: id)
      return
    }
  }

  enum HistoryUpdate { case current, older, newer, latest }

  private func loadEarlier() async throws {
    let selection = history
    guard earlier, let first = messages.first?.id, selection.before == nil else { return }
    selection.before = first
    defer { selection.before = nil }
    while !Task.isCancelled {
      selection.earlierChanged = false
      guard let page = try await readPage("?before=\(first)", while: { messages.first?.id == first }) else { return }
      guard !selection.earlierChanged else { continue }
      draft.reconcile(page, through: first - 1)
      messages = page.messages + messages
      earlier = page.more
      return
    }
  }

  // On reconnect, cached pages can contain edits and deletions the stream
  // missed. Recheck the window the reader already opened, stopping at a gap.
  private func historyWindow(
    _ client: Service, through end: Int?, verifyEarlier: Bool, ticket: UUID
  ) async throws -> Page {
    let path = channel + "/messages"
    let first = verifyEarlier ? messages.first?.id : nil
    let last = messages.last?.id
    let page: Page = try await client.fetch(path + (end.map { "?before=\($0 + 1)" } ?? ""))
    guard let first, let last, page.more, let edge = page.messages.first?.id, edge > first, edge <= last else {
      return page
    }
    var pages = [page]
    var before = edge
    while before > first && pages.last?.more == true {
      guard history.request == ticket else { throw CancellationError() }
      try Task.checkCancellation()
      let older: Page = try await client.fetch(path + "?before=\(before)")
      pages.append(older)
      guard let next = older.messages.first?.id, next < before else {
        if older.more { throw URLError(.badServerResponse) }
        break
      }
      before = next
    }
    return Page(messages: pages.reversed().flatMap(\.messages), more: pages.last?.more == true)
  }

  private func installHistory(_ page: Page, through end: Int? = nil, keepEarlier: Bool = false) {
    draft.reconcile(page, through: end)
    unpaged.removeAll()
    if keepEarlier, page.more, let first = page.messages.first, messages.contains(where: { $0.id == first.id }) {
      messages = messages.prefix(while: { $0.id < first.id }) + page.messages
    } else {
      messages = page.messages
      earlier = page.more
    }
    if chatLoad != .ready { chatLoad = .ready }
  }

  private func appendHistory(_ page: Page, after cursor: Int) throws {
    let rows = page.messages.filter { $0.id > cursor }
    if page.more && rows.isEmpty { throw URLError(.badServerResponse) }
    if unpaged.isEmpty {
      if !rows.isEmpty { messages.append(contentsOf: rows) }
      return
    }
    // The returned range is authoritative. A locally confirmed post may
    // have been removed before its watch echo. Keep only the unread suffix.
    let end = page.more ? rows.last?.id ?? cursor : Int.max
    let pending = page.more ? messages.filter { $0.id > end } : []
    unpaged = Set(pending.map(\.id))
    messages = messages.prefix(while: { $0.id <= cursor }) + rows + pending
  }

  func refreshChat(_ update: HistoryUpdate = .current) async throws {
    guard room != 0, session != nil, !Task.isCancelled else { return }
    if update == .older { return try await loadEarlier() }
    let selection = history
    // A watch event must not displace a page the user is reading, or
    // invalidate a jump back to the latest messages already under way.
    if update == .newer && (historyEnd != nil || selection.request != nil) {
      noteArrival()
      return
    }
    if update == .current && selection.returning {
      selection.needsTail = true
      return
    }
    let client = api
    let ticket = UUID()
    selection.request = ticket
    selection.returning = update == .latest
    selection.needsTail = false
    defer {
      if selection.request == ticket {
        selection.request = nil
        selection.returning = false
      }
    }
    if case .failed = chatLoad { chatLoad = .loading }
    var tail = update == .newer
    var animate = tail && chatLoad == .ready
    var retried = false
    while !Task.isCancelled {
      do {
        let version = postRevision
        let end = selection.returning ? nil : historyEnd
        let after = tail ? messages.last(where: { !unpaged.contains($0.id) })?.id : nil
        let verify = selection.verifyEarlier && (!selection.returning || historyEnd == nil)
        let page: Page
        if let after {
          page = try await client.fetch(channel + "/messages?after=\(after)")
        } else {
          page = try await historyWindow(client, through: end, verifyEarlier: verify, ticket: ticket)
        }
        guard !Task.isCancelled, history === selection, selection.request == ticket, session?.token == client.token
        else { return }
        // Never overwrite a newer edit, deletion or POST response with an
        // earlier snapshot, including the first fetch of an empty room.
        guard version == postRevision else { continue }
        if animate && !page.more && page.messages.count == 1, let first = page.messages.first,
          first.id > (messages.last?.id ?? 0), chatVisible, locate == nil, !draft.matches(first, member: me)
        {
          latestArrival = first.id
        }
        if let after {
          try appendHistory(page, after: after)
        } else {
          if verify { selection.verifyEarlier = false }
          installHistory(page, through: end, keepEarlier: historyEnd == end)
          if selection.returning {
            historyEnd = nil
            newDuringHistory = false
          }
        }
        let more = historyEnd == nil && (selection.needsTail || (after != nil && page.more))
        if tailIncomplete != more { tailIncomplete = more }
        guard more else { return }
        // Many watch events while fetching the same page require only one
        // extra cursor read. Catch-up batches never replay entrance motion.
        selection.needsTail = false
        tail = true
        animate = false
      } catch {
        guard !Task.isCancelled, history === selection, selection.request == ticket, session?.token == client.token
        else { return }
        if (error as? URLError)?.code == .userAuthenticationRequired { throw error }
        if !retried && selection.needsTail && historyEnd == nil {
          // A watch event arrived after the failed request began. Let that
          // event read its own page before exposing the failure.
          retried = true
          selection.needsTail = false
          animate = false
          continue
        }
        if messages.isEmpty && historyEnd == nil {
          chatLoad = .failed(error.localizedDescription)
          return
        }
        throw error
      }
    }
  }

  // Edits can refer to an older page that is still in the scroll view.
  // Fetch only the affected message, including changes to its reactions.
  func refreshPost(_ id: Int) async throws {
    guard id > 0, id < Int.max else { return }
    guard
      draft.reply?.id == id || draft.editing?.post.id == id
        || messages.contains(where: { $0.id == id || $0.reply == id })
    else {
      // An unseen row may already be on its way in a page response.
      if history.request != nil || history.before != nil || locate != nil { noteChange(id) }
      return
    }
    let ticket = UUID()
    pendingUpdates[id] = ticket
    defer { if pendingUpdates[id] == ticket { pendingUpdates[id] = nil } }
    let query = "?after=\(id - 1)&before=\(id + 1)"
    guard let page = try await readPage(query, while: { pendingUpdates[id] == ticket }) else { return }
    reconcilePost(id, with: page.messages.first { $0.id == id })
  }

  func reconcilePost(_ id: Int, with current: Post?) {
    pendingUpdates[id] = nil
    if let current {
      if draft.reply?.id == id { draft.reply = current }
      draft.observeEdit(current)
    } else {
      unpaged.remove(id)
      draft.markRemoved(id)
    }
    var next = messages
    if let index = next.firstIndex(where: { $0.id == id }) {
      if let current {
        next[index] = current
      } else {
        if chatVisible && locate == nil { latestRemoval = id }
        next.remove(at: index)
      }
    }
    for index in next.indices where next[index].reply == id {
      next[index].replyText = current?.text
      next[index].replyName = current?.name
    }
    noteChange(id)
    messages = next
  }

  private struct ReactionResult: Decodable {
    let ok: Bool
    let selected: Bool?
  }

  func reactions(for post: Post) -> [Reaction] {
    guard let pending = reactionActivity.pending[post.id], !pending.isEmpty else { return post.reactions }
    let others = post.reactions.filter { $0.user != me || pending[$0.emoji] == nil }
    return others + pending.compactMap { emoji, wanted in wanted ? Reaction(emoji: emoji, user: me) : nil }
  }

  func pendingReaction(_ id: Int, symbol: String) -> Bool? {
    reactionActivity.pending[id]?[symbol]
  }

  private func confirmReaction(_ id: Int, emoji: String, selected: Bool) {
    guard let post = messages.first(where: { $0.id == id }) else { return }
    let previous = post.reactions.contains { $0.user == me && $0.emoji == emoji }
    guard selected != previous else { return }
    var reactions = post.reactions.filter { $0.user != me || $0.emoji != emoji }
    if selected { reactions.append(Reaction(emoji: emoji, user: me)) }
    applyReactions(reactions, to: id)
  }

  private func applyReactions(_ reactions: [Reaction], to id: Int) {
    guard let index = messages.firstIndex(where: { $0.id == id }) else { return }
    let post = messages[index]
    guard !post.reactions.elementsEqual(reactions, by: { $0.emoji == $1.emoji && $0.user == $1.user }) else { return }
    reactionActivity.revision[id, default: 0] += 1
    noteChange(id)
    messages[index] = Post(
      id: id, user: post.user, name: post.name, text: post.text, created: post.created, edited: post.edited,
      file: post.file, event: post.event, reply: post.reply, replyText: post.replyText, replyName: post.replyName,
      reactions: reactions, source: post.source, client: post.client)
  }

  private func readReactions(_ id: Int) async throws {
    guard id > 0, id < Int.max, messages.contains(where: { $0.id == id }) else { return }
    let activity = reactionActivity
    let version = activity.revision[id]
    let client = api
    let page: Page = try await client.fetch(channel + "/messages?after=\(id - 1)&before=\(id + 1)")
    guard activity === reactionActivity, session?.token == client.token, !Task.isCancelled else { return }
    guard version == activity.revision[id] else {
      scheduleReactionRead(id)
      return
    }
    if let current = page.messages.first(where: { $0.id == id }) {
      applyReactions(current.reactions, to: id)
    } else {
      reconcilePost(id, with: nil)
    }
  }

  // Show the selection at touch-up. Serialize changes to one symbol, keeping
  // only the latest intent if it changes again while a response is in flight.
  func react(to id: Int, with emoji: String, selected: Bool) {
    guard chatVisible, canSend, ReactionSymbol(rawValue: emoji) != nil,
      let post = messages.first(where: { $0.id == id })
    else { return }
    let activity = reactionActivity
    let previous = activity.pending[id]?[emoji]
    let current = previous ?? post.reactions.contains { $0.user == me && $0.emoji == emoji }
    guard current != selected else { return }
    activity.pending[id, default: [:]][emoji] = selected
    guard previous == nil else { return }
    let path = channel
    let client = api
    let endpoint = base + "/messages/\(id)/react"
    run { [self] in
      defer {
        activity.pending[id]?[emoji] = nil
        if activity.pending[id]?.isEmpty == true {
          activity.pending[id] = nil
          if reactionActivity === activity && activity.refresh.contains(id) { scheduleReactionRead(id) }
        }
      }
      while reactionActivity === activity, session?.token == client.token, channel == path, !paused,
        let wanted = activity.pending[id]?[emoji], let current = messages.first(where: { $0.id == id })
      {
        if current.reactions.contains(where: { $0.user == me && $0.emoji == emoji }) == wanted { return }
        do {
          let result: ReactionResult = try await client.fetch(endpoint, "POST", ["emoji": emoji, "selected": wanted])
          guard reactionActivity === activity, session?.token == client.token else { return }
          guard result.ok else { throw URLError(.badServerResponse) }
          if let confirmed = result.selected {
            confirmReaction(id, emoji: emoji, selected: confirmed)
          } else {
            // Older servers toggle the existing state and only return ok.
            activity.refresh.remove(id)
            try await readReactions(id)
          }
        } catch {
          guard reactionActivity === activity, session?.token == client.token else { return }
          if (error as? URLError)?.code == .userAuthenticationRequired { throw error }
          // A timeout may follow a committed change. Read it once, never
          // replay a toggle automatically against an older server.
          activity.refresh.remove(id)
          try? await readReactions(id)
          guard reactionActivity === activity, let latest = activity.pending[id]?[emoji],
            let actual = messages.first(where: { $0.id == id })
          else { return }
          if actual.reactions.contains(where: { $0.user == me && $0.emoji == emoji }) != latest { throw error }
          return
        }
        if activity.pending[id]?[emoji] == wanted { return }
      }
    }
  }

  func scheduleReactionRead(_ id: Int) {
    guard messages.contains(where: { $0.id == id }) else {
      if history.request != nil || history.before != nil || locate != nil { noteChange(id) }
      return
    }
    let activity = reactionActivity
    activity.refresh.insert(id)
    guard activity.pending[id] == nil, activity.reading.insert(id).inserted else { return }
    run { [self] in
      defer { activity.reading.remove(id) }
      while reactionActivity === activity, activity.pending[id] == nil, activity.refresh.remove(id) != nil {
        try await readReactions(id)
      }
    }
  }

  func readThrough(_ id: Int, on screen: Int) async -> Bool {
    guard screen == screenRevision, chatVisible, online, locate == nil, historyEnd == nil, historyCaughtUp,
      id == messages.last?.id
    else { return false }
    let roomID = room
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

  // Keep the selected channel current even when another tab covers it.
  // A normal reload replaces just the last page and can miss older edits.
  func receiveChatEvent(_ event: Change) async throws -> Bool {
    let selected = event.space == group?.space.id && event.room == room && room != 0
    if event.kind == "change", let id = event.id {
      if event.reaction == true {
        if selected { scheduleReactionRead(id) }
        return true
      }
      if selected {
        try await refreshPost(id)
        return true
      }
    }
    if event.kind == "message" && selected {
      if tab == 1 {
        try await refreshChat(.newer)
        return true
      }
      noteArrival()
    }
    return false
  }

  func resumeWatch() async throws {
    history.verifyEarlier = true
    try await reload()
  }

  func retryConnection() {
    guard !online, !reconnecting, session != nil else { return }
    reconnecting = true
    reconnectAttempt += 1
  }

  func stream() async {
    guard session != nil else { return }
    let client = api
    var backoff: Double = 2
    while !Task.isCancelled && session?.token == client.token {
      do {
        var req = try client.request("/watch")
        req.timeoutInterval = 70
        let (bytes, response) = try await client.network.bytes(for: req)
        guard !Task.isCancelled, session?.token == client.token else { return }
        let status = (response as? HTTPURLResponse)?.statusCode
        if status == 401 { throw URLError(.userAuthenticationRequired) }
        guard status == 200 else {
          // A proxy can reject streams but still allow ordinary requests.
          try await resumeWatch()
          throw AppIssue(localCopy("Server not available."))
        }
        // The server adds this subscriber before flushing its response.
        // Events during the initial snapshot now wait in the open stream.
        try await resumeWatch()
        guard !Task.isCancelled, session?.token == client.token else { return }
        online = true
        reconnecting = false
        backoff = 2
        for try await line in bytes.lines {
          if Task.isCancelled || session?.token != client.token { return }
          guard line.hasPrefix("data: "), let data = String(line.dropFirst(6)).data(using: .utf8),
            let event = try? JSONDecoder().decode(Change.self, from: data)
          else { continue }
          if event.kind == "ready" { continue }
          if event.kind == "call" || event.kind == "ring" {
            if let ended = event.endedInvite { cancelIncoming(ended) }
            await getCalls()
            continue
          }
          if event.actor != me && ["message", "events", "files"].contains(event.kind) {
            alerts?.activity(event)
          }
          if try await receiveChatEvent(event) { continue }
          try await reload()
        }
      } catch {
        if Task.isCancelled || session?.token != client.token { return }
        if (error as? URLError)?.code == .userAuthenticationRequired {
          report(error)
          return
        }
      }
      guard !Task.isCancelled, session?.token == client.token else { return }
      online = false
      reconnecting = false
      try? await Task.sleep(for: .seconds(backoff))
      backoff = min(backoff * 1.7, 25)
    }
  }
  // MARK: - File transfers

  func transfer(_ body: @escaping @MainActor () async throws -> Void) {
    guard !busy, let token = session?.token else { return }
    busy = true
    run {
      defer { if self.session?.token == token { self.busy = false } }
      try await body()
    }
  }

  struct UploadTarget: Equatable {
    let token: String
    let space, room, screen: Int
  }

  struct UploadRequest: Identifiable {
    let id = UUID()
    let target: UploadTarget
    let destination: String
    let fromChat: Bool
    let recording: Bool
    let reply: Int?
  }

  var uploadTarget: UploadTarget? {
    guard canSend, tab == 1 || tab == 2, let token = session?.token, let group,
      let id = (tab == 1 ? current : group.rooms.first)?.id
    else { return nil }
    return UploadTarget(token: token, space: group.space.id, room: id, screen: screenRevision)
  }

  func chooseAttachment() {
    beginUpload(recording: false)
  }

  func chooseMicrophone() {
    guard tab == 1, chatVisible, draft.input.isEmpty, !draft.replyUnavailable, draft.editing == nil,
      !draft.checking, !draft.sending, incoming == nil, call == nil
    else { return }
    beginUpload(recording: true)
  }

  private func beginUpload(recording: Bool) {
    guard !busy, attachment == nil, canSend, tab == 1 || tab == 2, let group,
      let destination = tab == 1 ? current : group.rooms.first
    else { return }
    // A quote with text belongs to the draft. Capture an empty reply once
    // so the picker can never acquire a different parent while it is open.
    let quoted = tab == 1 && draft.editing == nil && draft.input.isEmpty
    if quoted && draft.replyUnavailable { return }
    let reply = quoted ? draft.reply?.id : nil
    screenRevision += 1
    guard let target = uploadTarget else { return }
    let label = direct ? group.space.name : group.space.name + " · # " + destination.name
    attachment = UploadRequest(
      target: target, destination: label, fromChat: tab == 1, recording: recording, reply: reply)
  }

  func upload(_ file: AttachmentFile, for request: UploadRequest, preview: AudioPreview? = nil) async throws {
    try Task.checkCancellation()
    let target = request.target
    guard attachment?.id == request.id, target == uploadTarget else {
      throw AppIssue("The destination changed. Choose the file again.")
    }
    guard !busy else { throw CancellationError() }
    guard try file.url.resourceValues(forKeys: [.fileSizeKey]).fileSize == file.size,
      file.size <= AttachmentFile.limit
    else { throw AppIssue("Couldn’t open this file. Choose another.") }
    busy = true
    let client = api
    defer {
      withExtendedLifetime(file) {}
      if client.token == session?.token { busy = false }
    }
    let parent = request.reply.map { "/messages/\($0)" } ?? ""
    let files = "/spaces/\(target.space)\(parent)/files"
    let path: String
    if file.voice {
      guard request.fromChat && request.recording else {
        throw AppIssue("The destination changed. Choose the file again.")
      }
      guard call == nil, incoming == nil else { throw AppIssue("Finish the call before recording.") }
      path = "\(files)?room=\(target.room)&name=voice.m4a&voice=1"
    } else {
      let name = file.name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "file"
      path = "\(files)?name=\(name)&room=\(target.room)"
    }
    try await client.upload(path, from: file.url, preview: preview ?? file.preview)
    guard client.token == session?.token else { return }
    // A failed refresh must not offer to send a delivered file again.
    if attachment?.id == request.id {
      if let reply = request.reply, target == uploadTarget, draft.input.isEmpty, draft.reply?.id == reply {
        draft.reply = nil
      }
      attachment = nil
    }
    run { try await self.reload() }
  }
  func openFile(_ file: SharedFile, sharing: Bool = false, source: Namespace.ID? = nil, frame: CGRect = .zero) {
    guard !busy else { return }
    // A file search result opens the same inline player as the Drive row.
    if (file.audio || file.video) && !sharing {
      tab = 2
      context.files = .all
      context.fileFilter = ""
      context.openRecording = .init(id: file.id, screen: screenRevision)
      return
    }
    let path = base + "/files/\(file.id)"
    let screen = screenRevision
    let preview = file.image && !sharing
    let thumbnail = preview ? thumbnails.cached(file.id, in: base) : nil
    transfer {
      guard self.screenRevision == screen else { return }
      try await self.download(
        path, name: file.name, preview: preview, origin: source, thumbnail: thumbnail, frame: frame)
    }
  }

  func download(
    _ path: String, name: String, preview: Bool = false, origin: Namespace.ID? = nil, thumbnail: UIImage? = nil,
    frame: CGRect = .zero
  ) async throws {
    let client = api
    let space = base
    let screen = screenRevision
    let req = try client.request(path)
    let (source, response) = try await client.network.download(for: req)
    defer { try? FileManager.default.removeItem(at: source) }
    guard !Task.isCancelled, client.token == session?.token, base == space, screen == screenRevision,
      !preview || workspaceVisible
    else { return }
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw AppIssue(localCopy("Could not download this item."))
    }
    let target = try prepareDownload(source, name: name)
    if preview {
      photo = OpenPhoto(url: target, origin: origin, thumbnail: thumbnail, sourceFrame: frame)
    } else {
      sheet = .share(target)
    }
  }
}
