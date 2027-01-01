#!/bin/bash
# Run the iOS navigation and gesture logic offline on macOS, with a service
# that can fail or complete requests out of order, even after cancellation.
set -euo pipefail
cd "$(dirname "$0")/.."
temp=$(mktemp -d "${TMPDIR:-/tmp}/corona-ios.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
export TMPDIR="$temp/"
{
  echo 'import SwiftUI'
  echo 'import AVFoundation'
  sed -n '/^struct AppIssue:/,/^\/\/ MARK: - Session storage/p' ios/Corona/Service.swift
  sed '/^  func openFile(/,$d' ios/Corona/Hub.swift
  echo '}'
  sed -n '/^@MainActor @Observable final class MessageDraft {/,/^}/p' ios/Corona/MessageComposer.swift
  sed -n '/^struct CallFold {/,/^}/p' ios/Corona/CoronaApp.swift
  sed -n '/^struct ReplyPull:/,/^}/p' ios/Corona/Chat.swift
  sed -n '/^enum ReactionSymbol:/,/^}/p' ios/Corona/Chat.swift
  sed -n '/^struct ReactionSummary:/,/^}/p' ios/Corona/Chat.swift
  sed -n '/^struct MessageRun:/,/^}/p' ios/Corona/Chat.swift
  sed -n '/^struct ChatPhotoFrame {/,/^}/p' ios/Corona/Chat.swift
  sed -n '/^enum CoronaStyle {/,/^}/p' ios/Corona/Glow.swift
  sed -n '/^struct AttachmentTiles:/,/^}/p' ios/Corona/MessageComposer.swift
  sed -n '/^extension Color {/,/^}/p; /^enum RecordingLayout {/,/^}/p; /^private struct RecordingEnvelope:/,/^}/p' ios/Corona/InlineAudio.swift
  sed -n '/^struct PhotoPull:/,/^}/p; /^struct PhotoFraming {/,/^}/p' ios/Corona/MediaPreview.swift
  sed -n '/^private let downloadPrefix/,/^\/\/ A chat and Drive/p; /^enum FilmSource {/,/^private struct FilmPicture:/p' ios/Corona/MediaPreview.swift | sed '$d'
  sed -n '/^struct RecordingScrub {/,/^}/p' ios/Corona/InlineAudio.swift
  sed -n '/^enum TranscriptState:/,/^}/p; /^@MainActor @Observable final class VoiceNotes {/,/^}/p; /^struct TranscriptReveal {/,/^}/p' ios/Corona/VoiceNote.swift
  sed -n '/^enum CallEntry /,/^  func cancelIncoming/p' ios/Corona/Conversations.swift | sed '$d'
  echo '}'
  echo '@MainActor final class ServerCheck {'
  sed -n '/^  private struct Probe:/,/^  }/p; /^  func connect()/,/^  func authenticate(/p' ios/Corona/SignIn.swift | sed '$d'
  cat <<'SWIFT'
  private var probe: Probe?
  var address = "", invite = ""
  var working = false, addressFocused = false, signInHint = false, registering = false
  var connectionIssue: String?, health: Health?, preview: InvitationPreview?
  func start(_ endpoint: String) -> Task<Void, Never> {
    address = endpoint
    connect()
    let request = probe!
    return Task { await inspect(request) }
  }
  func cancel() { probe = nil }
}
func localCopy(_ text: String) -> String { text }
struct CallDestination { let endpoint: String }
struct LiveRoom {}
struct Sheet { let id: String }
struct OpenPhoto { let id: Int; let url: URL }
struct PhotoThumbnails { func clear() {} }
class PhoneAlerts { func silence() {}; func reset() {}; func activity(_ event: Change) {} }
SWIFT
  sed -n '/^struct MissedCall:/,/^}/p' ios/Corona/CallInbox.swift
  echo 'extension Hub {'
  sed -n '/^  func callBack(/,/^  }/p' ios/Corona/CallInbox.swift
  cat <<'SWIFT'
  func getCalls() async {}
  func cancelIncoming(_ id: String) {}
  func openCall(_ room: Room) {
    let endpoint = "\(base)/rooms/\(room.id)/call"
    if !handleExistingCall(at: endpoint) { call = CallDestination(endpoint: endpoint) }
  }
}

// No Keychain, defaults, network session or device.
enum Credential {
  static func get() -> Session? { nil }
  static func put(_ session: Session) throws { fatalError("unexpected sign-in") }
  static func clear() {}
}
struct UserDefaults {
  static let standard = UserDefaults()
  func integer(forKey: String) -> Int { 0 }
  func set(_ value: Int, forKey: String) {}
}

@MainActor final class Server {
  static let shared = Server()
  let user = Member(id: 1, name: "Alex", handle: "alex")
  let post = Post(id: 12, user: 2, name: "Iris", text: "Meet at six?", created: 0, edited: nil,
                  file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [])
  let file = SharedFile(id: 1, user: 2, size: 10, name: "moonrise.jpg", mime: "image/jpeg")
  let event = Gathering(id: 2, user: 2, room: 7, title: "Walk", location: "", details: "", start: 86_400_000, end: 90_000_000)
  let files = SharedFile(id: 3, user: 1, size: 8, name: "field-kit.md", mime: "text/plain")
  let quote = "/spaces/1/rooms/7/messages?after=11&before=13"
  var blocked: String?
  var waiting: CheckedContinuation<Void, Never>?
  var failing: String?
  var deleted = false
  var removeAfterCheck = false
  var attempts: [(path: String, text: String, reply: Int, client: String)] = []
  var delivered: [String: Post] = [:]
  var legacy = false
  var edits: [(id: Int, text: String, previous: Int64)] = []
  var editStatus: Int?
  var reactions: [(emoji: String, selected: Bool)] = []
  var postReads: [String] = []
  var receipts = [String]()
  var uploads: [(path: String, data: Data)] = []
  var pages = [String: Page]()
  var reads = 0
  var noSpaces = false
  var events: AsyncThrowingStream<String, Error>?
  var watchStatus = 200
  var watches = 0

  func space(_ id: Int) -> Space {
    Space(id: id, owner: 1, color: id, count: 2, unread: 0, peer: id == 4 ? 2 : nil, paused: 0, pausedByMe: 0,
          name: ["", "Afterglow", "Weekend", "Studio", "Iris"][id], about: "")
  }
  func snapshot(_ id: Int) -> SpaceContents {
    let rooms = [Room(id: 7, latest: 12, unread: 0, name: "general"), Room(id: 8, latest: 0, unread: 0, name: "other")]
    return SpaceContents(space: space(id), members: [user], rooms: rooms, files: [file, files], events: [event], responses: [])
  }
  func release() {
    blocked = nil
    let gate = waiting
    waiting = nil
    gate?.resume()
  }
  func delay(_ path: String) async {
    if path == blocked { await withCheckedContinuation { waiting = $0 } }
  }
  func create(_ path: String, _ body: [String: Any]) async throws -> Post {
    let text = body["text"] as! String
    let quote = body["reply"] as! Int
    let key = body["client"] as! String
    attempts.append((path, text, quote, key))
    let id = 100 + attempts.count
    await delay(path)
    if path == failing { failing = nil; throw URLError(.timedOut) }
    if removeAfterCheck { throw AppIssue("That reply is no longer available.", status: 400) }
    if let prior = delivered[key] { return prior }
    let post = Post(id: id, user: user.id, name: user.name, text: text, created: Double(id), edited: nil,
                    file: nil, event: nil, reply: quote == 0 ? nil : quote, replyText: nil,
                    replyName: nil, reactions: [], client: legacy ? nil : key)
    delivered[key] = post
    return post
  }
  func react(_ path: String, _ body: [String: Any]) async throws -> Data {
    precondition(path == "/spaces/1/messages/12/react")
    let selected = body["selected"] as! Bool
    reactions.append((body["emoji"] as! String, selected))
    await delay(path)
    if path == failing { failing = nil; throw URLError(.timedOut) }
    if legacy { return Data(#"{"ok":true}"#.utf8) }
    return try JSONSerialization.data(withJSONObject: ["ok": true, "selected": selected])
  }
  func respond(_ path: String) async throws -> Any {
    if path.contains("/messages") { postReads.append(path) }
    // Capture the server's view before delaying delivery to the client.
    let page = pages.removeValue(forKey: path)
    await delay(path)
    if let page { return page }
    if path == failing { failing = nil; throw URLError(.timedOut) }
    if path.hasSuffix("/status") {
      return Health(name: "Corona", version: path, localTest: nil, needsSetup: false, setupCodeRequired: false, demo: true)
    }
    if path == "/me" {
      reads += 1
      return Me(user: user, spaces: noSpaces ? [] : (1...4).map(space))
    }
    if path == "/spaces/1/direct" { return NewID(id: 4) }
    for id in 1...4 {
      if path == "/spaces/\(id)" { return snapshot(id) }
      if path.hasPrefix("/spaces/\(id)/rooms/") && path.contains("/messages") {
        return Page(messages: id == 1 && !deleted && !path.hasSuffix("after=12") ? [post] : [], more: false)
      }
    }
    fatalError("Unexpected route \(path)")
  }
}
// A local copy of the bundled silent movie stands in for an authenticated
// download. No request leaves this process.
struct MovieFixture {
  struct Watch { let lines: AsyncThrowingStream<String, Error> }
  @MainActor func bytes(for request: URLRequest) async throws -> (Watch, URLResponse) {
    let server = Server.shared
    let url = request.url!
    precondition(url.host == "fixture.invalid" && url.path == "/watch")
    server.watches += 1
    let response = HTTPURLResponse(url: url, statusCode: server.watchStatus, httpVersion: nil, headerFields: nil)!
    return (Watch(lines: server.events!), response)
  }
  static let url = URL(fileURLWithPath: "kit/eclipse.mp4")
  func download(for request: URLRequest) async throws -> (URL, URLResponse) {
    let url = request.url!
    precondition(url.path == "/spaces/1/files/77")
    precondition(request.value(forHTTPHeaderField: "Authorization") == "Bearer fixture")
    let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.copyItem(at: Self.url, to: target)
    return (target, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
  }
}

@MainActor final class SpeechEngine {
  typealias Reader = () async throws -> Data
  enum ReaderError: String, Error { case noTrack, format, long, silent }
  enum Operation { case transcribe }
  struct Event { var type: String; var text, language, code: String? }
  var runs = 0
  var receive: ((Event) -> Void)?
  func run(_ operation: Operation, language: String, reader: Reader?, receive: @escaping (Event) -> Void) {
    self.receive = receive
    runs += 1
  }
  func cancel() { receive = nil }
  func close() { cancel() }
}

@MainActor final class RecordingPlayer {
  let film = FilmPlayback()
  var current, loading, failed: Int?
  func stop() { film.close() }
  func play(_ file: SharedFile, in hub: Hub) { fatalError("Unexpected audio playback") }
  func openVideo(_ source: FilmSource, in hub: Hub, ready: (() -> Void)?) {
    stop()
    film.open(source, in: hub, autoplay: false, ready: ready)
  }
}

struct Service {
  let origin: String
  var token = ""
  var network: MovieFixture { MovieFixture() }
  func recording(_ file: SharedFile, in space: Int) async throws -> Data { fatalError("Unexpected read") }
  func request(_ path: String) throws -> URLRequest {
    var request = URLRequest(url: URL(string: "https://fixture.invalid" + path)!)
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    return request
  }
  static func address(_ raw: String) throws -> (String, String) { (raw, "") }
  func previewInvitation(_ code: String) async throws -> InvitationPreview? { nil }
  @MainActor func upload(_ path: String, from file: URL, preview: AudioPreview? = nil) async throws {
    let server = Server.shared
    await server.delay("upload")
    try Task.checkCancellation()
    if path == server.failing { server.failing = nil; throw URLError(.timedOut) }
    server.uploads.append((path, try Data(contentsOf: file)))
  }
  func fetch<T: Decodable>(_ path: String, _ method: String = "GET", _ body: [String: Any]? = nil) async throws -> T {
    if method == "POST", path.hasSuffix("/react"), let body {
      let data = try await Server.shared.react(path, body)
      return try JSONDecoder().decode(T.self, from: data)
    }
    if method == "POST", path.hasSuffix("/messages"), let body {
      return try await Server.shared.create(path, body) as! T
    }
    if method == "PATCH", path.contains("/messages/"), let body {
      try await send(path, body, method: method)
      let reply = await Server.shared.legacy ? #"{"ok":true}"# : #"{"ok":true,"edited":900}"#
      return try JSONDecoder().decode(T.self, from: Data(reply.utf8))
    }
    let route = path == "/status" ? origin + path : path
    guard let value = try await Server.shared.respond(route) as? T else { fatalError("Wrong result for \(route)") }
    return value
  }
  @MainActor func send(_ path: String, _ body: [String: Any] = [:], method: String = "POST") async throws {
    let server = Server.shared
    if path == "/me" && method == "PATCH" { return }
    if path.hasSuffix("/read") { server.receipts.append(path); return }
    precondition(method == "PATCH" && path.contains("/messages/"), path)
    let id = Int(path.split(separator: "/").last!)!
    server.edits.append((id, body["text"] as! String, body["previousEdit"] as! Int64))
    await server.delay(path)
    if let status = server.editStatus {
      server.editStatus = nil
      throw AppIssue("Edit rejected", status: status)
    }
  }
}

@main @MainActor struct Checks {
  static func until(_ ready: () -> Bool, line: UInt = #line) async {
    let limit = ContinuousClock.now + .seconds(4)
    while !ready() {
      precondition(.now < limit, "Timeout at line \(line)")
      try? await Task.sleep(for: .milliseconds(5))
    }
  }

  static func main() async throws {
    let server = Server.shared, hub = Hub()
    let check = ServerCheck()
    server.blocked = "first/status"
    let cancelled = check.start("first")
    await until { server.waiting != nil }
    check.cancel()
    server.release()
    await cancelled.value
    precondition(check.health == nil && check.connectionIssue == nil)
    server.blocked = "first/status"
    let late = check.start("first")
    await until { server.waiting != nil }
    await check.start("second").value
    server.release()
    await late.value
    precondition(check.address == "second" && check.health?.version == "second/status")
    print("Cancelled and superseded server probes passed")

    let target = "/spaces/2/rooms/7/messages"
    let source = "/spaces/1/rooms/7/messages"
    hub.session = Session(origin: "fixture", token: "A", user: server.user)
    try await hub.reload(1)
    hub.tab = 1
    let upload = hub.uploadTarget
    precondition(upload?.space == 1 && upload?.room == 7)
    let draft = hub.draft
    draft.text = "I'll be there"
    draft.reply = server.post
    let home = hub.context
    home.fileFilter = "Moon"
    home.files = .photos
    home.day = server.event.date
    home.query = "Iris"
    home.kind = .person
    home.firstResult = "person2"
    home.callRoom = 8
    precondition(home.matchingFiles(in: hub.group).map(\.id) == [server.file.id])
    precondition(home.matchingEvents(in: hub.group).map(\.id) == [server.event.id])

    // Cancel with the destination's history still delayed. Simulate an
    // unrelated watch refresh and a response that ignores cancellation.
    server.blocked = target
    hub.switching = true
    hub.chooseSpace(server.space(2))
    await until { server.waiting != nil }
    try await hub.reload()
    precondition(hub.changingSpace && !hub.canSend && hub.uploadTarget == nil && hub.group?.space.id == 1)
    draft.send(in: hub) { fatalError("Should never post under the picker") }
    hub.switching = false
    server.release()
    await until { server.reads == 2 }
    precondition(hub.group?.space.id == 1 && hub.draft === draft && draft.reply?.id == 12 && hub.canSend)
    precondition(server.attempts.isEmpty)
    print("Picker cancellation and deferred refresh passed")

    server.blocked = "/spaces/2"
    let notification = Task { try await hub.reload(2) }
    await until { server.waiting != nil }
    precondition(!hub.canSend)
    hub.switching = true
    hub.chooseSpace(server.space(1))
    server.release()
    try await notification.value
    precondition(hub.group?.space.id == 1 && hub.draft === draft && hub.canSend)

    // Both calls belong to the space already on screen. Checking the space
    // number after a superseded request cannot distinguish their destinations.
    server.blocked = "/spaces/1"
    let first = Task { try await hub.reload(1) { _ in fatalError("Superseded route committed") } }
    await until { server.waiting != nil }
    let stale = server.waiting!
    server.waiting = nil
    hub.callBack(MissedCall(id: "m", name: "Iris", label: "other", room: 8, space: 1, at: 0))
    await until { server.waiting != nil }
    stale.resume()
    try await first.value
    precondition(hub.call == nil && hub.changingSpace)
    server.release()
    await until { hub.call != nil }
    precondition(hub.call?.endpoint == "/spaces/1/rooms/8/call")
    hub.call = nil

    server.blocked = "/spaces/1"
    let cancelledRoute = Task { try await hub.reload(1) { _ in fatalError("Cancelled notification reopened") } }
    await until { server.waiting != nil }
    hub.switching = true
    hub.chooseSpace(server.space(1))
    server.release()
    try await cancelledRoute.value
    precondition(hub.room == 7 && !hub.changingSpace)

    var navigations = 0
    server.blocked = "/spaces/1"
    let pending = Task { try await hub.reload(1) { _ in navigations += 1 } }
    await until { server.waiting != nil }
    server.blocked = nil
    try await hub.reload()
    server.release()
    try await pending.value
    precondition(navigations == 1 && !hub.changingSpace)
    print("Superseded callbacks, same-space cancellation and inherited navigation passed")

    // A second choice wins without ever flashing the older selection.
    server.blocked = "/spaces/2"
    hub.switching = true
    hub.chooseSpace(server.space(2))
    await until { server.waiting != nil }
    hub.chooseSpace(server.space(3))
    await until { !hub.switching }
    server.release()
    for _ in 0..<12 { await Task.yield() }
    precondition(hub.group?.space.id == 3 && hub.previousSpace == 1)
    precondition(hub.draft !== draft && hub.draft.text.isEmpty && hub.draft.reply == nil)
    precondition(hub.uploadTarget != upload)
    precondition(hub.context.fileFilter.isEmpty && hub.context.day == nil && hub.context.query.isEmpty)
    draft.send(in: hub) { fatalError("Inactive draft posted to a different space") }
    precondition(!draft.sending && server.attempts.isEmpty)
    hub.call = CallDestination(endpoint: "/spaces/1/rooms/7/call")
    hub.minimized = true
    precondition(hub.callEntry(for: hub.current!) == .unavailable)
    precondition(hub.selectedCallRoom?.id == 7)
    print("Last selection wins; identical room numbers stay separate")

    server.failing = target
    hub.switching = true
    hub.chooseSpace(server.space(2))
    await until { hub.pickerFailure?.id == 2 }
    precondition(hub.switching && hub.pickerTarget == nil && hub.group?.space.id == 3)
    hub.chooseSpace(server.space(2))
    await until { !hub.switching }
    precondition(hub.group?.space.id == 2 && hub.pickerFailure == nil)
    hub.switching = true
    hub.chooseSpace(server.space(1))
    await until { !hub.switching }
    precondition(hub.draft === draft && draft.reply?.id == 12 && !draft.replyUnavailable)
    precondition(hub.callEntry(for: hub.current!) == .restore)
    precondition(hub.selectedCallRoom?.id == 8 && hub.callEntry(for: hub.selectedCallRoom!) == .unavailable)
    precondition(hub.context === home && home.fileFilter == "Moon" && home.files == .photos)
    precondition(home.query == "Iris" && home.firstResult == "person2" && home.day == server.event.date)
    hub.selectTab(2)
    hub.selectTab(2)
    precondition(home.firstFile == 1 && home.fileFilter == "Moon")
    hub.selectTab(3)
    hub.selectTab(3)
    precondition(home.firstEvent == 2 && home.day == server.event.date)
    hub.selectTab(1)
    print("Failure, retry, exact call identity and per-space restoration passed")

    server.blocked = "/spaces/1/direct"
    hub.sheet = Sheet(id: "members")
    let delayedDirect = Task { try await hub.openDirect(2) }
    await until { server.waiting != nil }
    hub.sheet = nil
    hub.sheet = Sheet(id: "members")
    server.release()
    try await delayedDirect.value
    precondition(hub.group?.space.id == 1 && hub.draft === draft && hub.sheet?.id == "members")
    hub.sheet = nil

    server.blocked = server.quote
    draft.send(in: hub) { fatalError("Reply was cancelled while checking") }
    await until { server.waiting != nil }
    draft.reply = nil
    server.release()
    await until { !draft.sending }
    precondition(draft.text == "I'll be there" && server.attempts.isEmpty)
    draft.reply = server.post
    print("Dismissed conversations, file destination and reply cancellation passed")

    for action in 0..<4 {
      server.blocked = server.quote
      let destination = hub.uploadTarget
      draft.send(in: hub) { fatalError("A stale quote check sent a message") }
      await until { server.waiting != nil }
      switch action {
      case 0: draft.reply = nil; draft.reply = server.post
      case 1: draft.text = "Never mind"; draft.text = "I'll be there"
      case 2: hub.room = 8; hub.room = 7
      default: hub.selectTab(2); hub.selectTab(1)
      }
      server.release()
      await until { !draft.sending }
      if action >= 2 { precondition(hub.uploadTarget != destination) }
      precondition(hub.draft === draft && draft.reply?.id == 12 && draft.text == "I'll be there")
      precondition(server.attempts.isEmpty)
    }

    try await hub.refreshChat()
    let oldScreen = hub.screenRevision
    hub.chooseAttachment()
    let covered = await hub.readThrough(12, on: hub.screenRevision)
    precondition(!covered && !hub.chatVisible)
    hub.attachment = nil
    hub.minimized = false
    let behindCall = await hub.readThrough(12, on: hub.screenRevision)
    precondition(!behindCall && hub.uploadTarget == nil)
    draft.send(in: hub) { fatalError("Inactive composer sent a message") }
    precondition(!draft.sending)
    hub.minimized = true
    let staleRead = await hub.readThrough(12, on: oldScreen)
    precondition(!staleRead && server.receipts.isEmpty)
    let visible = await hub.readThrough(12, on: hub.screenRevision)
    precondition(visible && server.receipts == ["/spaces/1/rooms/7/read"])
    print("Restored edits, destination changes and covered read receipts passed")

    // A pending quote check must not post after a move to a direct message.
    server.blocked = server.quote
    draft.send(in: hub) { fatalError("Changed destination during quote check") }
    await until { server.waiting != nil }
    hub.switching = true
    hub.chooseSpace(server.space(4))
    await until { !hub.switching }
    server.release()
    await until { !draft.sending }
    precondition(hub.direct && hub.tab == 1 && server.attempts.isEmpty)
    hub.switching = true
    hub.chooseSpace(server.space(1))
    await until { !hub.switching }
    precondition(hub.previousDirect == 4 && hub.previousSpace == 2)
    precondition(hub.draft === draft && draft.text == "I'll be there" && draft.reply?.id == 12)
    let newer = Post(id: 90, user: 2, name: "Iris", text: "Latest", created: 0, edited: nil,
                 file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [])
    draft.reconcile(Page(messages: [newer], more: true))
    draft.reconcile(Page(messages: [], more: false), through: 11)
    precondition(!draft.replyUnavailable)
    server.failing = source
    draft.send(in: hub) { fatalError("Failed post must not look sent") }
    await until { !draft.sending }
    precondition(draft.text == "I'll be there" && draft.reply?.id == 12)
    var sent = 0
    draft.send(in: hub) { sent += 1 }
    draft.send(in: hub) { fatalError("Duplicate post") }
    await until { !draft.sending }
    precondition(sent == 1 && server.attempts.count == 2 && draft.text.isEmpty && draft.reply == nil)
    precondition(server.attempts[0].client == server.attempts[1].client)
    precondition(server.attempts.allSatisfy { $0.path == source && $0.reply == 12 })
    print("Reply preflight, page boundaries and idempotent retry passed")

    draft.text = "Keep this"
    draft.reply = server.post
    server.deleted = true
    draft.send(in: hub) { fatalError("Removed original was silently dropped") }
    await until { !draft.sending }
    precondition(draft.replyUnavailable && draft.reply?.id == 12 && draft.text == "Keep this")
    precondition(server.attempts.count == 2)
    draft.reply = nil
    precondition(!draft.replyUnavailable && draft.text == "Keep this")
    server.deleted = false
    draft.reply = server.post
    server.removeAfterCheck = true
    draft.send(in: hub) { fatalError("Server rejected a raced deletion") }
    await until { !draft.sending }
    precondition(server.attempts.count == 3 && draft.replyUnavailable && draft.text == "Keep this")

    server.removeAfterCheck = false
    draft.reply = nil
    draft.reply = server.post
    server.blocked = source
    draft.send(in: hub) { sent += 1 }
    await until { server.waiting != nil }
    draft.text = "A second answer"
    server.release()
    await until { !draft.sending }
    precondition(sent == 2 && draft.text == "A second answer" && draft.reply == nil)
    print("A late acknowledgement kept the next line without inheriting the submitted quote")

    server.blocked = target
    hub.switching = true
    hub.chooseSpace(server.space(2))
    await until { server.waiting != nil }
    hub.forget()
    hub.session = Session(origin: "fixture", token: "B", user: server.user)
    try await hub.reload(1)
    server.release()
    for _ in 0..<12 { await Task.yield() }
    precondition(hub.draft.text.isEmpty && hub.context !== home && hub.context.kind == .all && hub.context.day == nil)
    precondition(hub.group?.space.id == 1 && hub.previousSpace == nil && hub.previousDirect == nil)
    server.blocked = "/me"
    let previousProfile = Task { try await hub.updateName("Old profile") }
    await until { server.waiting != nil }
    hub.forget()
    hub.session = Session(origin: "fixture", token: "C", user: server.user)
    server.release()
    try await previousProfile.value
    precondition(hub.session?.token == "C" && hub.group == nil)

    server.blocked = "transfer"
    var finished = false
    hub.transfer {
      await server.delay("transfer")
      finished = true
    }
    await until { server.waiting != nil }
    precondition(hub.busy)
    hub.forget()
    precondition(!hub.busy)
    server.release()
    await until { finished }
    print("Deleted originals and account isolation passed")
    try await checkAttachments()
    try await checkPostActions()
    try await checkHistoryLoading()
    try await checkHistoryRaces()
    try await checkWatchHistory()
    try await checkDeliveryOrder()
    try await checkBursts()
    try await checkInlineEdit()
    try await checkReactions()
    try await checkFilms()
    checkChatFeedback()
    gestures()
  }

  static func message(_ id: Int, _ text: String, by member: Int = 1, edited: Double? = nil,
                      client: String? = nil, date: Double = 0) -> Post {
    Post(id: id, user: member, name: "Member", text: text, created: date, edited: edited,
         file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [], client: client)
  }

  static func checkHistoryLoading() async throws {
    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "loading", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    let route = hub.channel + "/messages"
    let draft = hub.draft
    draft.text = "Keep typing"
    server.blocked = route
    server.failing = route
    let opening = Task { try await hub.refreshChat() }
    await until { server.waiting != nil }
    precondition(hub.messages.isEmpty && hub.chatLoad == .loading && !hub.historyCaughtUp)
    server.release()
    try await opening.value
    guard case .failed(let reason) = hub.chatLoad else { fatalError("Missing inline retry") }
    precondition(!reason.isEmpty && hub.error == nil && hub.draft === draft && !hub.historyCaughtUp)
    server.postReads = []
    server.pages[route] = Page(messages: [], more: false)
    server.blocked = route
    hub.retryChat()
    hub.retryChat()
    await until { server.waiting != nil }
    precondition(hub.chatLoad == .loading && server.postReads == [route])
    server.release()
    await until { hub.chatLoad == .ready }
    precondition(hub.messages.isEmpty && hub.historyCaughtUp && draft.text == "Keep typing")

    // A watch event queued behind a failing initial snapshot must still
    // get a chance to fetch its message without another event or user tap.
    server.blocked = route
    server.failing = route
    let interrupted = Task { try await hub.refreshChat(.latest) }
    await until { server.waiting != nil }
    try await hub.refreshChat(.newer)
    server.release()
    try await interrupted.value
    precondition(hub.messages.map(\.id) == [12] && hub.chatLoad == .ready)

    server.blocked = route
    server.failing = route
    let stale = Task { try await hub.refreshChat() }
    await until { server.waiting != nil }
    hub.showRoom(8)
    await until { hub.chatLoad == .ready }
    server.blocked = nil
    server.pages[route] = Page(messages: [server.post], more: true)
    hub.showRoom(7)
    await until { hub.chatLoad == .ready }
    server.release()
    try await stale.value
    precondition(hub.chatLoad == .ready && hub.earlier && hub.draft === draft && hub.error == nil)

    server.blocked = route + "?before=12"
    let earlier = Task { try await hub.refreshChat(.older) }
    await until { server.waiting != nil }
    hub.chooseAttachment()
    precondition(hub.attachment != nil)
    server.noSpaces = true
    try await hub.reload()
    server.noSpaces = false
    server.release()
    try await earlier.value
    precondition(hub.group == nil && hub.room == 0 && hub.messages.isEmpty && !hub.earlier)
    precondition(hub.attachment == nil && hub.draft !== draft && !hub.draft.hasContent && hub.error == nil)
    print("Loading, retry, empty history, stale errors and membership removal passed")
  }

  static func checkHistoryRaces() async throws {
    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "paging", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    let route = hub.channel + "/messages"
    func page(_ ids: ClosedRange<Int>, more: Bool = false) -> Page {
      Page(messages: ids.map { message($0, "Post \($0)", by: 2) }, more: more)
    }
    server.pages[route] = page(12...12, more: true)
    try await hub.refreshChat()

    // Both arrival orders must keep both ends. Two taps must not fetch
    // the same preceding page twice.
    server.blocked = route + "?after=12"
    server.pages[route + "?after=12"] = page(13...13)
    server.pages[route + "?before=12"] = page(11...11, more: true)
    let newer = Task { try await hub.refreshChat(.newer) }
    await until { server.waiting != nil }
    try await hub.refreshChat(.older)
    server.release()
    try await newer.value
    precondition(hub.messages.map(\.id) == [11, 12, 13] && hub.earlier)
    server.blocked = route + "?before=11"
    server.pages[route + "?before=11"] = page(10...10)
    server.pages[route + "?after=13"] = page(14...14)
    let older = Task { try await hub.refreshChat(.older) }
    await until { server.waiting != nil }
    try await hub.refreshChat(.older)
    hub.reconcilePost(12, with: message(12, "Edited during paging", edited: 1))
    try await hub.refreshChat(.newer)
    server.release()
    try await older.value
    precondition(hub.messages.map(\.id) == Array(10...14) && !hub.earlier && hub.latestArrival == 14)
    precondition(hub.messages[2].text == "Edited during paging")

    server.pages[route + "?after=14"] = page(15...15, more: true)
    server.pages[route + "?after=15"] = page(16...16)
    server.blocked = route + "?after=15"
    let catchup = Task { try await hub.refreshChat(.newer) }
    await until { server.waiting != nil }
    let premature = await hub.readThrough(15, on: hub.screenRevision)
    precondition(!premature && !hub.historyCaughtUp)
    server.pages[route + "?after=16"] = page(17...17)
    try await hub.refreshChat(.newer)
    try await hub.refreshChat(.newer)
    server.release()
    try await catchup.value
    precondition(hub.messages.map(\.id) == Array(10...17) && hub.historyCaughtUp && hub.latestArrival == 14)

    // A changed row may be absent from the UI while its page is in flight.
    server.pages[route + "?after=17"] = page(18...18)
    server.blocked = route + "?after=17"
    let incoming = Task { try await hub.refreshChat(.newer) }
    await until { server.waiting != nil }
    server.pages[route + "?after=17"] = Page(messages: [message(18, "Revised", edited: 2)], more: false)
    try await hub.refreshPost(18)
    server.release()
    try await incoming.value
    precondition(hub.messages.last?.text == "Revised")

    let original = MessageTarget.quote(5)
    hub.locate = original
    server.pages[route + "?before=6"] = page(1...5)
    try await hub.revealMessage(original)
    hub.locate = nil
    hub.selectTab(2)
    let arrival = Change(kind: "message", endedInvite: nil, space: 1, room: 7, actor: 2, id: 19, reaction: nil)
    let handled = try await hub.receiveChatEvent(arrival)
    precondition(!handled) // Space and tab badges also need a refresh.
    hub.selectTab(1)
    precondition(hub.historyEnd == 5 && hub.newDuringHistory && hub.messages.last?.id == 5)
    server.pages[route] = page(16...18, more: true)
    server.blocked = route
    let returning = Task { try await hub.refreshChat(.latest) }
    await until { server.waiting != nil }
    let sent = message(20, "Already delivered")
    hub.acceptSent(sent)
    server.pages[route + "?after=18"] = Page(messages: [message(19, "Between", by: 2), sent], more: false)
    server.release()
    try await returning.value
    precondition(hub.historyEnd == nil && !hub.newDuringHistory && hub.historyCaughtUp)
    precondition(hub.messages.map(\.id) == Array(16...20))

    // A late POST callback cannot revive a deleted message or hold read
    // receipts open forever. A newer POST may be beyond the next page.
    hub.acceptSent(message(23, "Later"))
    hub.acceptSent(message(21, "Removed"))
    server.pages[route + "?after=20"] = page(22...22, more: true)
    server.pages[route + "?after=22"] = page(23...23)
    try await hub.refreshChat(.newer)
    hub.acceptSent(message(21, "Removed"))
    precondition(hub.messages.suffix(3).map(\.id) == [20, 22, 23] && hub.historyCaughtUp)
    print("Independent paging, catch-up receipts, edits in flight and returning from a quote passed")
  }

  static func checkWatchHistory() async throws {
    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "watch", user: server.user)
    hub.selectTab(1)
    let route = "/spaces/1/rooms/7/messages"
    let (events, feed) = AsyncThrowingStream<String, Error>.makeStream()
    server.events = events
    server.blocked = route
    let watch = Task { await hub.stream() }
    await until { server.waiting != nil }
    precondition(server.watches == 1 && hub.chatLoad == .loading)
    server.pages[route + "?after=12"] = Page(messages: [message(13, "During reload")], more: false)
    feed.yield(#"data: {"kind":"ready"}"#)
    feed.yield(#"data: {"kind":"message","space":1,"room":7,"id":13}"#)
    server.release()
    await until { hub.messages.last?.id == 13 }
    watch.cancel()
    feed.finish()
    await watch.value

    let last = Page(messages: (61...120).map { message($0, "Later") }, more: true)
    let first = (1...60).map { message($0, "Earlier", by: 2) }
    server.pages[route] = last
    server.pages[route + "?before=61"] = Page(messages: first, more: false)
    try await hub.refreshChat()
    try await hub.refreshChat(.older)
    precondition(hub.messages.map(\.id) == Array(1...120))
    hub.draft.reply = first[11]
    hub.selectTab(2)
    let changed = Change(kind: "change", endedInvite: nil, space: 1, room: 7, actor: 2, id: 12, reaction: nil)
    let edit = message(12, "Away", by: 2, edited: 20)
    server.pages[server.quote] = Page(messages: [edit], more: false)
    let handled = try await hub.receiveChatEvent(changed)
    precondition(handled && hub.messages[11].text == "Away" && hub.draft.reply?.text == "Away")
    hub.selectTab(1)
    server.postReads = []
    server.pages[route] = last
    try await hub.refreshChat()
    precondition(server.postReads == [route] && hub.messages[11].text == "Away")

    // After a disconnected interval there is no event for the deletion.
    server.pages[route] = last
    server.pages[route + "?before=61"] = Page(messages: first.filter { $0.id != 12 }, more: false)
    try await hub.resumeWatch()
    precondition(!hub.messages.contains { $0.id == 12 } && hub.messages.count == 119)
    precondition(hub.draft.replyUnavailable && hub.messages.last?.id == 120)
    let fallback = Hub()
    fallback.session = hub.session
    server.watchStatus = 503
    let unavailable = Task { await fallback.stream() }
    await until { !fallback.online }
    unavailable.cancel()
    await unavailable.value
    precondition(fallback.group?.space.id == 1 && fallback.session != nil)
    server.watchStatus = 401
    await hub.stream()
    server.watchStatus = 200
    server.events = nil
    precondition(hub.session == nil && hub.messages.isEmpty && !hub.draft.hasContent)
    print("Subscription before reload, edits beyond the newest page, reconnect and expired credentials passed")
  }

  static func checkDeliveryOrder() async throws {
    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "delivery", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    try await hub.refreshChat()
    let draft = hub.draft
    let route = hub.channel + "/messages"
    var receipts = 0
    let attempts = server.attempts.count
    server.blocked = route
    draft.text = "Same text"
    draft.send(in: hub) { receipts += 1 }
    precondition(draft.text.isEmpty && draft.sending && draft.outbox.count == 1 && draft.submissions == 1)
    let flight = draft.departure(for: draft.outbox[0].id)
    precondition(flight != nil && draft.departure(for: nil) == nil && draft.departure(for: "unrelated") == nil)
    draft.send(in: hub) { fatalError("Second tap must not duplicate delivery") }
    await until { server.waiting != nil }
    precondition(server.attempts.count == attempts + 1)
    let key = server.attempts.last!.client
    let post = message(35, "Same text", client: key)
    server.delivered[key] = post
    draft.text = "Writing the next one"
    hub.messages.append(message(33, "Same text", by: 2, client: key))
    hub.messages.append(message(34, "Same text", client: "unrelated"))
    precondition(draft.sending && draft.outbox.count == 1)
    hub.messages.append(post)
    precondition(draft.departure(for: post.client).map { $0 == flight } ?? true)
    precondition(!draft.sending && draft.outbox.isEmpty && draft.text == "Writing the next one" && draft.submissions == 1)
    server.release()
    await until { receipts == 1 }
    precondition(hub.messages.map(\.id) == [12, 33, 34, 35] && draft.text == "Writing the next one")

    // A server without client keys can only be reconciled by the POST ID.
    server.legacy = true
    server.blocked = route
    draft.send(in: hub) { receipts += 1 }
    await until { server.waiting != nil }
    let legacyID = 100 + server.attempts.count
    hub.messages.append(message(legacyID, "Writing the next one"))
    precondition(draft.sending)
    server.release()
    await until { receipts == 2 }
    server.legacy = false
    precondition(draft.outbox.isEmpty && hub.messages.filter { $0.id == legacyID }.count == 1)

    // Failed delivery persists separately when the user has already typed
    // into the cleared field. An explicit retry reuses its idempotency key.
    server.blocked = route
    draft.text = "Delayed"
    draft.send(in: hub) { fatalError("Failed post must not look delivered") }
    await until { server.waiting != nil }
    let delayedKey = server.attempts.last!.client
    draft.text = "Untouched"
    server.failing = route
    server.release()
    await until { !draft.sending }
    let failed = draft.outbox.first!
    precondition(failed.failure != nil && draft.text == "Untouched" && hub.error == nil)
    server.blocked = route
    draft.retry(failed, in: hub) { receipts += 1 }
    draft.retry(failed, in: hub) { fatalError("Retry applied twice") }
    await until { server.waiting != nil }
    precondition(server.attempts.last?.client == delayedKey && server.attempts.last?.text == "Delayed")
    let retried = message(100 + server.attempts.count, "Delayed", client: delayedKey)
    server.pages[route + "?after=\(legacyID)"] = Page(messages: [retried], more: false)
    server.release()
    await until { receipts == 3 && hub.historyCaughtUp }
    precondition(draft.outbox.isEmpty && draft.text == "Untouched")

    // A timeout may be followed by the original server echo. It settles the
    // restored text only if no subsequent edit has taken its place.
    server.failing = route
    draft.send(in: hub) { fatalError("Timeout must not look delivered") }
    await until { draft.restored != nil }
    let late = draft.restored!
    precondition(draft.text == "Untouched" && draft.outbox.isEmpty)
    hub.messages.append(message(120, "Untouched", client: late.id))
    precondition(draft.text.isEmpty && draft.restored == nil)
    let own = message(122, "Arrived first")
    hub.acceptSent(own)
    hub.acceptSent(own)
    let premature = await hub.readThrough(122, on: hub.screenRevision)
    precondition(!hub.historyCaughtUp && !premature)
    server.pages[route + "?after=120"] = Page(messages: [message(121, "Between", by: 2), own], more: false)
    try await hub.refreshChat(.newer)
    precondition(hub.messages.suffix(3).map(\.id) == [120, 121, 122])
    precondition(hub.historyCaughtUp)
    let complete = await hub.readThrough(122, on: hub.screenRevision)
    precondition(complete)
    print("Immediate pending state, own echoes, legacy POST IDs, independent retries and backfill passed")
  }

  static func checkBursts() async throws {
    let server = Server.shared
    let hub = Hub()
    hub.session = Session(origin: "fixture", token: "burst", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    try await hub.refreshChat()
    let draft = hub.draft
    let route = hub.channel + "/messages"
    let attempts = server.attempts.count
    let first = hub.messages.first!
    var receipts = 0
    draft.selectReply(first, in: hub)
    draft.composerOrigin = CGPoint(x: 350, y: 420)
    server.blocked = route
    draft.text = "First"
    draft.send(in: hub) { receipts += 1 }
    precondition(draft.outbox.first?.target == first.id && draft.reply == nil && !draft.checking)
    precondition(draft.departure(for: draft.outbox.first?.id)?.origin == CGPoint(x: 350, y: 420))
    for text in ["Second", "Third"] {
      draft.text = text
      draft.send(in: hub) { receipts += 1 }
      precondition(draft.text.isEmpty && draft.reply == nil)
    }
    draft.text = "Still typing"
    await until { server.waiting != nil }
    precondition(draft.outbox.map(\.body) == ["First", "Second", "Third"])
    precondition(server.attempts.count == attempts + 1)
    server.failing = route
    server.release()
    await until { !draft.sending && receipts == 2 }
    let burst = server.attempts.suffix(3)
    precondition(burst.map(\.reply) == [first.id, 0, 0] && burst.map(\.text) == ["First", "Second", "Third"])
    precondition(Set(burst.map(\.client)).count == 3 && draft.text == "Still typing")
    precondition(draft.outbox.count == 1 && draft.outbox[0].failure != nil)
    draft.dismissFailure(draft.outbox[0])
    server.blocked = route
    draft.send(in: hub)
    await until { server.waiting != nil }
    let next = server.attempts.count
    draft.text = "Stay in this room"
    draft.send(in: hub)
    hub.room = 8
    server.release()
    await until { !draft.sending }
    precondition(draft.text == "Stay in this room" && hub.draft.text.isEmpty && next == server.attempts.count)
    hub.forget()
    print("Fast replies, ordering, delivery failure, independent draft and room isolation passed")
  }

  static func checkInlineEdit() async throws {
    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "editing", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    let draft = hub.draft
    let original = message(60, "Before")
    let changed = message(60, "After", edited: 900)
    let newer = message(60, "Another device", edited: 901)
    let path = "/spaces/1/messages/60"
    let lookup = hub.channel + "/messages?after=59&before=61"
    hub.messages = [server.post, original]
    draft.text = "My draft"
    draft.reply = server.post
    draft.beginEdit(server.post, in: hub)
    precondition(draft.editing == nil)
    draft.beginEdit(original, in: hub)
    precondition(draft.input == original.text && draft.text == "My draft")
    draft.input = "Discard this change"
    draft.send(in: hub) { fatalError("An edit was posted as a new message") }
    draft.cancelEdit()
    precondition(draft.input == "My draft" && draft.reply?.id == 12)
    draft.beginEdit(original, in: hub)
    draft.saveEdit(in: hub)
    draft.input = String(repeating: "a", count: 8001)
    draft.saveEdit(in: hub)
    draft.input = "  "
    draft.saveEdit(in: hub)
    precondition(server.edits.isEmpty)
    draft.input = "After"
    hub.room = 8
    precondition(hub.draft.editing == nil && hub.draft.input.isEmpty)
    hub.room = 7
    precondition(hub.draft === draft && draft.input == "After")
    server.blocked = path
    draft.saveEdit(in: hub)
    draft.saveEdit(in: hub)
    await until { server.waiting != nil }
    precondition(server.edits.count == 1 && server.edits[0].previous == 0 && server.edits[0].text == "After")
    server.release()
    await until { hub.messages.last?.text == "After" }
    precondition(draft.editing == nil && draft.text == "My draft" && draft.reply?.id == 12)
    draft.beginEdit(changed, in: hub)
    draft.input = "Keep my revision"
    server.pages[lookup] = Page(messages: [newer], more: false)
    server.editStatus = 409
    draft.saveEdit(in: hub)
    await until { draft.editing?.saving == false && draft.editing?.blocked == true }
    precondition(server.edits.last?.previous == 900 && hub.messages.last?.text == newer.text)
    hub.acceptEdit(60, text: "Stale edit", edited: 900)
    precondition(hub.messages.last?.text == newer.text)
    precondition(draft.input == "Keep my revision" && draft.editing?.issue != nil)
    draft.saveEdit(in: hub)
    precondition(server.edits.count == 2 && draft.text == "My draft")
    draft.cancelEdit()
    draft.beginEdit(newer, in: hub)
    draft.input = "Retry later"
    server.editStatus = 503
    draft.saveEdit(in: hub)
    await until { draft.editing?.saving == false && draft.editing?.issue != nil }
    precondition(draft.input == "Retry later" && draft.editing?.blocked == false)
    hub.reconcilePost(60, with: nil)
    precondition(draft.editing?.blocked == true)
    draft.cancelEdit()
    precondition(draft.input == "My draft" && draft.reply?.id == 12)
    print("Inline edits, version conflicts, draft restoration and missing originals passed")
  }

  static func checkReactions() async throws {
    let catalog = ReactionSymbol.allCases
    precondition(catalog.map(\.rawValue) == ["❤️", "👍", "😂", "🔥", "🙌", "✅"])
    precondition(catalog.map(\.asset) == ["reaction_heart", "reaction_like", "reaction_laugh",
                                          "reaction_fire", "reaction_cheer", "reaction_done"])
    precondition(catalog.map(\.title) == ["Heart", "Like", "Laughter", "Fire", "Applause", "Done"])
    let decoder = JSONDecoder()
    let old = try decoder.decode(Change.self, from: Data(#"{"kind":"change","id":12}"#.utf8))
    let new = try decoder.decode(Change.self, from: Data(#"{"kind":"change","id":12,"reaction":true}"#.utf8))
    precondition(old.reaction == nil && new.reaction == true)

    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "reaction", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    hub.messages = [server.post]
    let route = "/spaces/1/messages/12/react"
    let heart = ReactionSymbol.heart.rawValue
    let like = ReactionSymbol.like.rawValue
    let mine = Reaction(emoji: heart, user: 1)
    let other = Reaction(emoji: like, user: 2)
    let together = Post(id: 12, user: 2, name: "Iris", text: "Older copy", created: 0, edited: nil,
                        file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [mine, other])
    func selected() -> Bool {
      hub.reactions(for: hub.messages[0]).contains { $0.user == 1 && $0.emoji == heart }
    }
    server.postReads = []
    server.blocked = route
    hub.react(to: 12, with: heart, selected: true)
    hub.react(to: 12, with: heart, selected: true)
    precondition(selected() && hub.messages[0].reactions.isEmpty)
    precondition(hub.pendingReaction(12, symbol: heart) == true && hub.pendingReaction(12, symbol: like) == nil)
    await until { server.waiting != nil }
    hub.react(to: 12, with: heart, selected: false)
    precondition(!selected())
    precondition(hub.pendingReaction(12, symbol: heart) == false)
    hub.react(to: 12, with: heart, selected: true)
    precondition(selected() && server.reactions.count == 1)
    server.release()
    await until { hub.messages[0].reactions.count == 1 }
    precondition(server.reactions.count == 1 && server.postReads.isEmpty)
    precondition(hub.pendingReaction(12, symbol: heart) == nil)

    server.blocked = route
    hub.react(to: 12, with: heart, selected: false)
    await until { server.waiting != nil }
    hub.react(to: 12, with: heart, selected: true)
    server.pages[server.quote] = Page(messages: [together], more: false)
    hub.scheduleReactionRead(12)
    hub.scheduleReactionRead(12)
    server.release()
    await until { hub.messages[0].reactions.count == 2 }
    precondition(server.reactions.map(\.selected) == [true, false, true])
    precondition(server.postReads == [server.quote] && selected())
    precondition(hub.messages[0].text == server.post.text)

    server.legacy = true
    hub.react(to: 12, with: heart, selected: false)
    await until { hub.messages[0].reactions.isEmpty }
    server.legacy = false
    precondition(!selected() && server.reactions.count == 4 && server.postReads.count == 2)
    server.failing = route
    hub.react(to: 12, with: heart, selected: true)
    precondition(selected())
    await until { hub.error != nil }
    precondition(!selected() && server.reactions.count == 5)
    hub.error = nil
    server.pages[server.quote] = Page(messages: [together], more: false)
    server.failing = route
    hub.react(to: 12, with: heart, selected: true)
    await until { hub.messages[0].reactions.count == 2 }
    precondition(selected() && hub.error == nil && server.reactions.count == 6)
    precondition(server.postReads.allSatisfy { $0 == server.quote })
    hub.react(to: 12, with: "unsupported", selected: true)
    hub.react(to: 99, with: heart, selected: true)
    hub.tab = 2
    hub.react(to: 12, with: heart, selected: false)
    precondition(server.reactions.count == 6 && selected())
    hub.tab = 1
    server.blocked = route
    hub.react(to: 12, with: heart, selected: false)
    await until { server.waiting != nil }
    hub.room = 8
    hub.room = 7
    hub.messages = [together]
    server.release()
    for _ in 0..<12 { await Task.yield() }
    precondition(selected() && server.reactions.count == 7)
    print("Reaction symbols, instant selection, last intent, one-row refresh, legacy replies and rollback passed")
  }

  static func checkFilms() async throws {
    let source = MovieFixture.url
    let count = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize!
    let file = SharedFile(id: 77, user: 2, size: count, name: "Затмение.mp4", mime: "video/mp4")
    func classify(_ name: String, _ mime: String) -> SharedFile {
      SharedFile(id: 77, user: 2, size: count, name: name, mime: mime)
    }
    let movie = classify("film.MOV", "application/octet-stream")
    precondition(file.video && movie.video && classify("video.mov", "video/quicktime").video)
    for audio in [classify("note.M4A", "video/mp4"), classify("note.weba", "video/webm")] {
      precondition(audio.audio && !audio.video)
    }
    let server = Server.shared, hub = Hub()
    hub.session = Session(origin: "fixture", token: "fixture", user: server.user)
    hub.group = SpaceContents(space: server.space(1), members: [server.user], rooms: server.snapshot(1).rooms,
                              files: [file], events: [], responses: [])
    hub.room = 7
    hub.tab = 1
    hub.messages = [Post(id: 4, user: 2, name: "Iris", text: "", created: 0, edited: nil,
                         file: file.id, event: nil, reply: nil, reactions: [])]
    let notes = VoiceNotes()
    let film = notes.audio.film
    notes.toggle(file, post: 4, in: hub)
    await until { !film.loading }
    precondition(film.player?.rate == 0 && !film.running && !film.failed)
    precondition(notes.visible[file.id] == .problem("noTrack") && notes.engine.runs == 0)
    let privateCopy = film.clip(for: file.id)!.asset.url
    precondition(privateCopy.isFileURL && privateCopy != source && FileManager.default.fileExists(atPath: privateCopy.path))
    precondition(film.clip(for: file.id)!.asset.referenceRestrictions == .forbidAll)
    let player = film.player!
    film.expanded = true
    film.expanded = false
    precondition(player === film.player && player.rate == 0)
    var drag = RecordingScrub(x: 20, width: 100)
    drag.update(x: 50, dy: 0, width: 100)
    drag.update(x: 80, dy: 25, width: 100)
    drag.update(x: 90, dy: 25, width: 100)
    precondition(abs(drag.fraction - 0.52) < 0.001 && film.target == nil)
    film.seek(4)
    await until { film.target == nil && abs(player.currentTime().seconds - 4) < 0.12 }
    precondition(!film.running && player.rate == 0)
    notes.remove(file.id)
    precondition(player.currentItem == nil && film.player == nil && film.source == nil)
    await until { !FileManager.default.fileExists(atPath: privateCopy.path) }
    notes.toggle(file, post: 4, in: hub)
    notes.close()
    await Task.yield()
    precondition(film.source == nil && !film.loading && notes.visible.isEmpty)

    // Keep each run's generated media beside its disposable test executable.
    let folder = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
    let wav = folder.appendingPathComponent("silence.wav")
    var silence = Data(base64Encoded: "UklGRiRxAgBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQBxAgA=")!
    silence.append(Data(count: 160_000))
    try silence.write(to: wav)
    let invalid = try AttachmentFile(source: wav)
    do {
      _ = try await FilmClip.open(.selection(invalid), space: 1, service: hub.api)
      fatalError("A non-video file reached the player")
    } catch is URLError {}
    let composition = AVMutableComposition()
    let length = CMTimeRange(start: .zero, duration: CMTime(seconds: 2, preferredTimescale: 600))
    let tracks = [(AVURLAsset(url: source), AVMediaType.video), (AVURLAsset(url: wav), AVMediaType.audio)]
    for (asset, kind) in tracks {
      let original = try await asset.loadTracks(withMediaType: kind).first!
      let track = composition.addMutableTrack(withMediaType: kind, preferredTrackID: kCMPersistentTrackID_Invalid)!
      try track.insertTimeRange(length, of: original, at: .zero)
      if kind == .video { track.preferredTransform = CGAffineTransform(rotationAngle: .pi / 2) }
    }
    let rotated = folder.appendingPathComponent("portrait.mov")
    let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetHighestQuality)!
    try await export.export(to: rotated, as: .mov)
    let selected = try AttachmentFile(source: rotated)
    let portrait = try await FilmClip.open(.selection(selected), space: 1, service: hub.api)
    precondition(portrait.aspect < 1 && portrait.audio != nil)
    let data = try await portrait.speech()
    let decoded = try AVAudioPlayer(data: data)
    precondition(abs(decoded.duration - 2) < 0.1 && decoded.numberOfChannels == 1)
    precondition(data.dropFirst(44).allSatisfy { $0 == 0 })
    let cancelled = Task { try await portrait.speech() }
    cancelled.cancel()
    do { _ = try await cancelled.value; fatalError("Cancelled extraction returned bytes") } catch is CancellationError {}
    print("Local MP4, rotated MOV, audio routing, silence, paused seek, cancellation and private cleanup passed")
    let text = String(repeating: "Слушай,  это раз.\nЕщё два! ", count: 100)
    let reveal = TranscriptReveal(file: file.id, text: text)
    precondition(reveal.chunks.joined() == text && reveal.chunks.count <= 66 && reveal.duration <= 1.32)
    precondition(reveal.chunks.prefix(14).allSatisfy { $0.split(whereSeparator: \.isWhitespace).count == 1 })
    precondition(reveal.delays[0] == 0.054 && reveal.delays[13] == 0.564)
    let short = TranscriptReveal(file: file.id, text: "Встретимся в семь?")
    precondition(short.delays == [0.054, 0.142, 0.230])
    let audio = classify("sample.wav", "audio/wave")
    hub.group = SpaceContents(space: server.space(1), members: [server.user], rooms: server.snapshot(1).rooms,
                              files: [audio], events: [], responses: [])
    notes.toggle(audio, post: 4, in: hub)
    notes.engine.receive?(.init(type: "result", text: text))
    let first = notes.reveal!.start
    notes.toggle(audio, post: 4, in: hub)
    precondition(notes.visible[file.id] == nil)
    notes.toggle(audio, post: 4, in: hub)
    precondition(notes.reveal!.chunks.joined() == text && notes.reveal!.start >= first && notes.engine.runs == 1)
    hub.messages = []
    notes.removeMissing(in: hub)
    precondition(notes.visible.isEmpty && notes.reveal == nil)
    print("Full transcript, progressive grouping, cached replay and removal passed")
  }

  static func checkChatFeedback() {
    let incoming = message(1, "First", by: 2)
    let next = message(2, "Same sender", by: 2)
    let nextDay = message(3, "Next day", by: 2, date: 86_400_000)
    precondition(MessageRun(incoming, after: nil, member: 1, direct: false).showsName)
    precondition(!MessageRun(next, after: incoming, member: 1, direct: false).showsName)
    precondition(!MessageRun(incoming, after: nil, member: 1, direct: true).showsName)
    precondition(!MessageRun(message(4, "Mine"), after: incoming, member: 1, direct: false).showsName)
    precondition(MessageRun(nextDay, after: next, member: 1, direct: false).newDay)
    let phone = CGSize(width: 393, height: 852)
    let portrait = ChatPhotoFrame(area: phone, image: CGSize(width: 800, height: 1200), direct: true)
    let wide = ChatPhotoFrame(area: phone, image: CGSize(width: 1800, height: 600), direct: true)
    let rotated = ChatPhotoFrame(area: CGSize(width: 852, height: 393), image: CGSize(width: 800, height: 1200),
                                 direct: false)
    precondition(!portrait.fit && portrait.size.width == 361 && portrait.size.height <= phone.height * 0.42)
    precondition(wide.fit && abs(wide.size.width / wide.size.height - 3) < 0.001)
    precondition(rotated.fit && abs(rotated.size.width / rotated.size.height - 2 / 3) < 0.001)
    let smile = Reaction(emoji: "😂", user: 2)
    let like = Reaction(emoji: "👍", user: 3)
    let mine = Reaction(emoji: "👍", user: 1)
    let displayed = ReactionSummary.group([smile, like], for: 1)
    precondition(ReactionSummary.group([], for: 1).isEmpty)
    precondition(displayed == ReactionSummary.group([like, smile], for: 1))
    let added = ReactionSummary.group([mine, smile, like], for: 1)
    precondition(added.count == 2 && added.filter { !displayed.contains($0) }.count == 1)
    let changed = added.first(where: { $0.id == "👍" })!
    precondition(changed.count == 2 && changed.selected)
    let replaced = ReactionSummary.group([smile, mine], for: 1)
    precondition(replaced != displayed && replaced.map(\.count) == displayed.map(\.count))
    let gap = CoronaStyle.compact
    let compact = AttachmentTiles.minimumWidth(count: 2, label: 112, gap: gap)
    let full = AttachmentTiles.minimumWidth(count: 3, label: 96, gap: gap)
    let long = AttachmentTiles.minimumWidth(count: 3, label: 124, gap: gap)
    precondition(compact <= 320 - 2 * CoronaStyle.inset)
    precondition(full > 320 - 2 * CoronaStyle.inset && full <= 393 - 2 * CoronaStyle.inset)
    precondition(long > 393 - 2 * CoronaStyle.inset)
    let unnamed = RecordingLayout(name: "  ")
    precondition(!unnamed.isFile && unnamed.trackHeight == 48 && unnamed.plotHeight == 38)
    let named = RecordingLayout(name: "Встреча в 19.30.m4a")
    guard case .file(let title) = named else { fatalError("Missing file title") }
    precondition(title == "Встреча в 19.30" && named.trackHeight == 53 && named.plotHeight == 45)
    for width: CGFloat in [44, 228, 324, 510] {
      let size = CGSize(width: width, height: named.plotHeight)
      precondition(RecordingEnvelope(levels: [], size: size).bars().isEmpty)
      let bars = RecordingEnvelope(levels: [0, 0.4, 1, 0.2], size: size).bars()
      var count = 0
      bars.forEach { if case .closeSubpath = $0 { count += 1 } }
      precondition(count == Int(width / 6.4) && bars.boundingRect.width >= width - 3)
    }
    print("Reaction change identity and compact attachment layouts passed")
  }

  static func checkAttachments() async throws {
    let server = Server.shared, hub = Hub()
    precondition(AudioPreview(milliseconds: -1, base64: nil) == nil)
    precondition(AudioPreview(milliseconds: Int.max, base64: nil) == nil)
    precondition(AudioPreview(duration: .nan, levels: []) == nil)
    precondition(AudioPreview(duration: .infinity, levels: []) == nil)
    let levels: [CGFloat] = [.nan, -.infinity, 0.1, 0.9]
    let signal = AudioPreview(duration: 1.095, levels: levels)!
    precondition(signal.durationMs == 1095 && signal.waveform?.count == 64)
    precondition(signal.levels.first == 0 && signal.levels.last == 1)
    let silence = AudioPreview(duration: 1, levels: [0])!
    precondition(silence.waveform == Data(repeating: 0, count: 64))
    var upload = URLRequest(url: URL(string: "https://fixture.invalid/files")!)
    signal.apply(to: &upload)
    precondition(upload.value(forHTTPHeaderField: "X-Corona-Audio-Duration-Ms") == "1095")
    let encoded = upload.value(forHTTPHeaderField: "X-Corona-Audio-Waveform")
    precondition(encoded?.utf8.count == 88 && AudioPreview(milliseconds: 1095, base64: encoded) == signal)
    for bad in ["***", Data(repeating: 0, count: 65).base64EncodedString(), String(repeating: "A", count: 88)] {
      let ignored = AudioPreview(milliseconds: 3000, base64: bad)
      precondition(ignored?.waveform == nil && ignored?.duration == 3)
    }
    let json = #"{"id":7,"user":2,"size":20,"name":"voice.m4a","mime":"audio/mp4","voice":true,"durationMs":1095,"waveform":"\#(encoded!)"}"#
    let decoded = try JSONDecoder().decode(SharedFile.self, from: Data(json.utf8))
    precondition(decoded.audioPreview == signal)
    precondition(server.file.audioPreview == nil)
    print("Audio preview headers, 64 samples, invalid hints and legacy files passed")
    let files = FileManager.default
    let folder = files.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try files.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? files.removeItem(at: folder) }
    let source = folder.appendingPathComponent("day & night.mov")
    let original = Data("first version".utf8)
    try original.write(to: source)
    precondition((try? AttachmentFile(source: folder)) == nil)
    let large = folder.appendingPathComponent("big.bin")
    precondition(files.createFile(atPath: large.path, contents: nil))
    let handle = try FileHandle(forWritingTo: large)
    try handle.truncate(atOffset: UInt64(AttachmentFile.limit + 1))
    do {
      _ = try AttachmentFile(source: large)
      fatalError("Oversized input accepted")
    } catch let error as AppIssue {
      precondition(error.errorDescription == "Choose a file up to 64 MB.")
    }
    try handle.truncate(atOffset: UInt64(AttachmentFile.limit))
    try handle.close()
    do {
      let accepted = try AttachmentFile(source: large)
      precondition(accepted.size == 64 * 1024 * 1024)
    }
    let photo = try AttachmentFile(photo: Data([1, 2, 3]))
    precondition(photo.name.hasSuffix(".jpg") && photo.size == 3)
    var pending: AttachmentFile? = try await AttachmentFile.document(source)
    let copy = pending!.url
    try Data("second version".utf8).write(to: source)
    let reviewed = try Data(contentsOf: copy)
    precondition(reviewed == original)

    hub.session = Session(origin: "fixture", token: "upload", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    hub.room = 8
    hub.chooseMicrophone()
    precondition(hub.attachment?.recording == true && hub.attachment?.target.room == 8)
    hub.attachment = nil
    hub.draft.text = "Keep this draft"
    hub.draft.reply = server.post
    hub.chooseMicrophone()
    precondition(hub.attachment == nil && hub.draft.text == "Keep this draft")
    hub.chooseAttachment()
    let cancelled = hub.attachment!
    precondition(cancelled.destination == "Afterglow · # other" && cancelled.fromChat)
    hub.chooseAttachment()
    precondition(hub.attachment?.id == cancelled.id && server.uploads.isEmpty)
    hub.attachment = nil
    hub.chooseAttachment()
    let stale = hub.attachment!
    do {
      try await hub.upload(pending!, for: cancelled)
      fatalError("Cancelled request sent to a reopened panel")
    } catch is AppIssue {}
    hub.room = 7
    hub.room = 8
    do {
      try await hub.upload(pending!, for: stale)
      fatalError("Returning to the same room revived a stale transfer")
    } catch is AppIssue {}
    precondition(server.uploads.isEmpty && !hub.busy)
    hub.attachment = nil
    hub.chooseAttachment()
    let request = hub.attachment!
    let path = "/spaces/1/files?name=day%20%26%20night%2Emov&room=8"
    server.failing = path
    do {
      try await hub.upload(pending!, for: request)
      fatalError("Failed upload did not preserve the preview")
    } catch let error as URLError { precondition(error.code == .timedOut) }
    precondition(hub.attachment?.id == request.id && !hub.busy && server.uploads.isEmpty)
    server.blocked = "upload"
    let transfer = Task { [pending] in try await hub.upload(pending!, for: request) }
    await until { server.waiting != nil }
    do {
      try await hub.upload(pending!, for: request)
      fatalError("Double tap sent a duplicate")
    } catch is CancellationError {}
    server.release()
    try await transfer.value
    precondition(server.uploads.count == 1 && server.uploads.first?.path == path)
    precondition(server.uploads.first?.data == original)
    precondition(hub.attachment == nil && !hub.busy)
    precondition(hub.draft.text == "Keep this draft" && hub.draft.reply?.id == server.post.id)
    pending = nil
    precondition(!files.fileExists(atPath: copy.path))
    hub.draft.text = ""
    hub.chooseMicrophone()
    precondition(hub.attachment?.reply == server.post.id)
    hub.attachment = nil
    precondition(hub.draft.reply?.id == server.post.id)
    hub.chooseMicrophone()
    let audioReply = hub.attachment!
    let sample = try AttachmentFile(source: source, voice: true)
    try await hub.upload(sample, for: audioReply)
    precondition(server.uploads.last?.path == "/spaces/1/messages/\(server.post.id)/files?room=8&name=voice.m4a&voice=1")
    precondition(hub.attachment == nil && hub.draft.reply == nil)
    hub.selectTab(2)
    hub.chooseMicrophone()
    precondition(hub.attachment == nil)
    hub.chooseAttachment()
    let drive = hub.attachment!
    precondition(!drive.fromChat && drive.target.room == 7 && drive.destination == "Afterglow · # general")
    server.blocked = "upload"
    let abort = Task { try await hub.upload(photo, for: drive) }
    await until { server.waiting != nil }
    abort.cancel()
    server.release()
    do {
      try await abort.value
      fatalError("Cancelled upload completed")
    } catch is CancellationError {}
    precondition(server.uploads.count == 2 && !hub.busy)
    hub.forget()
    precondition(hub.attachment == nil)
    print("Attachment snapshots, size boundaries, cancellation, retry, target identity and cleanup passed")
  }

  static func checkPostActions() async throws {
    let server = Server.shared, hub = Hub()
    let json = #"{"id":12,"user":2,"name":"Iris","text":"Mirrored post","created":0,"reactions":[],"source":"github"}"#
    let external = try JSONDecoder().decode(Post.self, from: Data(json.utf8))
    precondition(!external.editable(by: 2, paused: false) && external.removable(by: 2, owner: false))
    precondition(!external.removable(by: 1, owner: false) && external.removable(by: 1, owner: true))
    precondition(server.post.editable(by: 2, paused: false) && !server.post.editable(by: 1, paused: false))
    precondition(!server.post.editable(by: 2, paused: true) && server.post.removable(by: 2, owner: false))
    let quote = Post(id: 13, user: 1, name: "Alex", text: "OK", created: 1, edited: nil,
                     file: nil, event: nil, reply: 12, replyText: server.post.text, replyName: "Iris", reactions: [])
    let edited = Post(id: 12, user: 2, name: "Iris", text: "Meet at seven?", created: 0, edited: 500,
                      file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [])
    hub.session = Session(origin: "fixture", token: "changes", user: server.user)
    try await hub.reload(1)
    hub.selectTab(1)
    try await hub.refreshChat()
    precondition(hub.latestArrival == nil)
    let history = hub.channel + "/messages"
    server.pages[history + "?after=12"] = Page(messages: [quote], more: false)
    try await hub.refreshChat(.newer)
    precondition(hub.latestArrival == 13 && hub.messages.count == 2)
    server.pages[history + "?after=13"] = Page(messages: [quote], more: false)
    try await hub.refreshChat(.newer)
    precondition(hub.latestArrival == 13 && hub.messages.count == 2)
    hub.draft.text = "Travel plans"
    hub.draft.reply = server.post
    server.pages[server.quote] = Page(messages: [edited], more: false)
    try await hub.refreshPost(12)
    precondition(hub.messages.first?.text == edited.text && hub.messages.last?.replyText == edited.text)
    precondition(hub.draft.reply?.text == edited.text && hub.draft.text == "Travel plans")
    server.blocked = server.quote
    let staleEdit = Task { try await hub.refreshPost(12) }
    await until { server.waiting != nil }
    hub.reconcilePost(12, with: nil)
    server.release()
    try await staleEdit.value
    precondition(hub.messages.map(\.id) == [13] && hub.messages.first?.replyName == nil)
    precondition(hub.latestRemoval == 12 && hub.draft.replyUnavailable && hub.draft.text == "Travel plans")
    let empty = Page(messages: [], more: false)
    server.pages[history] = empty
    try await hub.refreshChat()
    precondition(hub.latestArrival == 13 && hub.latestRemoval == 12)
    server.pages[history] = Page(messages: [server.post, quote], more: false)
    try await hub.refreshChat(.newer)
    precondition(hub.latestArrival == 13)
    let tail = Post(id: 14, user: 2, name: "Iris", text: "Last one", created: 3, edited: nil,
                    file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [])
    let final = Post(id: 15, user: 2, name: "Iris", text: "End", created: 4, edited: nil,
                     file: nil, event: nil, reply: nil, replyText: nil, replyName: nil, reactions: [])
    server.pages[history + "?after=13"] = Page(messages: [tail], more: true)
    server.pages[history + "?after=14"] = Page(messages: [final], more: false)
    try await hub.refreshChat(.newer)
    precondition(hub.messages.last?.id == 15 && hub.latestArrival == 13)
    server.pages[history] = Page(messages: [tail, final], more: true)
    try await hub.refreshChat()
    precondition(hub.latestArrival == 13)
    hub.room = 8
    precondition(hub.latestArrival == nil && hub.latestRemoval == nil)
    print("Post permissions, targeted edits, deletion races, quote updates and history animation triggers passed")
  }

  static func gestures() {
    // The row receives raw screen coordinates and fixes its side only
    // after the movement is large enough to distinguish a swipe from a tap.
    for sign: CGFloat in [-1, 1] {
      var drag = ReplyPull()
      drag.follow(CGSize(width: -3 * sign, height: 2))
      precondition(drag.horizontal == nil && drag.distance == 0)
      drag.follow(CGSize(width: 35 * sign, height: 3), velocity: 820 * sign)
      precondition(drag.side == sign && drag.distance == 35 && !drag.commits(velocity: 0))
      precondition(drag.commits(velocity: 820 * sign * drag.side))
      drag.follow(CGSize(width: 55 * sign, height: 3), velocity: 200 * sign)
      precondition(drag.side == sign && drag.crossed && drag.progress == 1 && drag.returnVelocity == -2)
      precondition(drag.commits(velocity: 0) && !drag.commits(velocity: -260 * sign * drag.side))
      drag.follow(CGSize(width: -50 * sign, height: 3))
      precondition(drag.side == sign && drag.distance == 0 && !drag.commits(velocity: 820))

      var vertical = ReplyPull()
      vertical.follow(CGSize(width: 4 * sign, height: 30))
      vertical.follow(CGSize(width: 75 * sign, height: 31), velocity: 900 * sign)
      precondition(vertical.horizontal == false && !vertical.crossed && vertical.distance == 0)
      precondition(!vertical.commits(velocity: 900))
    }
    var reply = ReplyPull()
    reply.track(CGSize(width: 3, height: 2), sign: 1)
    precondition(reply.horizontal == nil && reply.progress == 0 && !reply.crossed)
    reply.track(CGSize(width: ReplyPull.activation, height: 0), sign: 1)
    precondition(reply.horizontal == true && reply.offset == 0 && reply.progress == 0)
    reply.track(CGSize(width: 42, height: 3), sign: 1)
    precondition(reply.distance == 42 && !reply.commits(velocity: 0) && reply.commits(velocity: 900))
    precondition(reply.offset == 42 - ReplyPull.activation && reply.returnVelocity == nil)
    reply.track(CGSize(width: ReplyPull.threshold, height: 2), sign: 1)
    precondition(reply.progress == 1 && reply.commits(velocity: 0))
    reply.track(CGSize(width: 104, height: 2), sign: 1, velocity: 1500)
    precondition(reply.distance > 56 && reply.distance < 104)
    precondition(reply.progress == 1 && reply.crossed && reply.returnVelocity == -2)
    precondition(reply.commits(velocity: 0) && !reply.commits(velocity: -260))
    reply.track(CGSize(width: 12, height: 2), sign: 1, velocity: -500)
    precondition(reply.crossed && reply.returnVelocity == 8 && !reply.commits(velocity: 0))
    reply.track(.zero, sign: 1)
    precondition(reply.progress == 0 && reply.returnVelocity == nil && !reply.commits(velocity: 1000))
    var scroll = ReplyPull()
    scroll.track(CGSize(width: 6, height: 30), sign: 1)
    scroll.track(CGSize(width: 75, height: 31), sign: 1)
    precondition(!scroll.commits(velocity: 900))
    var rtl = ReplyPull()
    rtl.track(CGSize(width: -65, height: 4), sign: -1, velocity: -200)
    precondition(rtl.commits(velocity: 0) && rtl.returnVelocity == -2 && rtl.progress == 1)
    var pan = PhotoPull()
    pan.track(CGSize(width: 0, height: 200), zoomed: true)
    pan.track(CGSize(width: 0, height: 300), zoomed: false)
    precondition(!pan.dismisses(height: 520, velocity: 1500))
    var pull = PhotoPull()
    pull.track(CGSize(width: 4, height: 32), zoomed: false)
    precondition(pull.distance == 32 && !pull.dismisses(height: 620, velocity: 0))
    precondition(pull.dismisses(height: 620, velocity: 900))
    pull.track(CGSize(width: 0, height: 200), zoomed: false)
    precondition(!pull.dismisses(height: 620, velocity: -480))
    precondition(pull.dismisses(height: 620, velocity: 0))

    for area in [CGSize(width: 320, height: 568), CGSize(width: 393, height: 749),
                 CGSize(width: 720, height: 329), CGSize(width: 1024, height: 744)] {
      let image = CGSize(width: 1600, height: 900)
      let focus = CGPoint(x: 0.62, y: 0.43)
      let geometry = PhotoFraming(image: image, area: area, relativeZoom: 2.5, focus: focus)
      precondition(abs(geometry.zoom / geometry.fit - 2.5) < 0.0001)
      precondition(abs((geometry.offset.x + area.width / 2) / (image.width * geometry.zoom) - focus.x) < 0.0001)
      if image.height * geometry.zoom <= area.height {
        precondition(abs(geometry.offset.y - (image.height * geometry.zoom - area.height) / 2) < 0.0001)
      }
      for bar in [CGRect(x: area.width / 2 - 70, y: 0, width: 140, height: 48),
                  CGRect(x: 12, y: 19, width: area.width - 24, height: 96)] {
        let fold = CallFold(area: area, target: bar)
        precondition(CallFold.opacity(at: 0) == 1 && CallFold.opacity(at: 1) == 0)
        precondition(CallFold.opacity(at: 0.5) == 0.5 && CallFold.opacity(at: 0.75) == 0.25)
        precondition(CallFold.opacity(at: -1) == 1 && CallFold.opacity(at: 2) == 0)
        precondition(fold.window(at: 0) == CGRect(origin: .zero, size: area))
        precondition(fold.window(at: 1) == bar)
        precondition(fold.window(at: -1) == fold.window(at: 0))
        precondition(fold.window(at: 2) == bar)
        let half = fold.window(at: 0.5)
        precondition(half.height == (area.height + bar.height) / 2)
        precondition(half.width == (area.width + bar.width) / 2 && half.origin.y == bar.minY / 2)
      }
    }
    print("Swipe intent, reversal, photo framing and measured call destinations passed")
  }
}
SWIFT
} > "$temp/main.swift"
xcrun swiftc -swift-version 5 -parse-as-library "$temp/main.swift" -o "$temp/check"
"$temp/check"
