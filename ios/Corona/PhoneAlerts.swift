import AVFoundation
import CallKit
import PushKit
import SwiftUI
import UserNotifications

private struct PushOptions: Decodable {
  let apns: Bool
}

struct AlertSettings: View {
  @EnvironmentObject private var alerts: PhoneAlerts
  @EnvironmentObject private var hub: Hub
  var body: some View {
    Section {
      Toggle(localCopy("Incoming calls"), isOn: Binding(get: { alerts.ringing }, set: { alerts.setRinging($0) }))
      Toggle(localCopy("Notifications"), isOn: Binding(get: { alerts.enabled }, set: { alerts.setEnabled($0) }))
        .disabled(alerts.changing)
    } footer: {
      Text(
        hub.serverRings == false
          ? localCopy("Others must join from Calls. Update the server to ring them.") : alerts.deliveryStatus)
    }
  }
}

// Incoming activity never carries a session credential. Refresh the authorized
// roster before answering, including after a cold launch from the lock screen.
@MainActor
final class PhoneAlerts: NSObject, ObservableObject, UIApplicationDelegate, @preconcurrency PKPushRegistryDelegate,
  @preconcurrency CXProviderDelegate,
  UNUserNotificationCenterDelegate
{
  private weak var hub: Hub?
  private let defaults = UserDefaults.standard
  private let center = UNUserNotificationCenter.current()
  private var device: String { defaults.string(forKey: "alert.device") ?? "" }
  private var builtForPush: Bool {
    (Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String])?.contains("voip") == true
  }
  @Published private(set) var enabled = UserDefaults.standard.bool(forKey: "alert.enabled")
  @Published private(set) var ringing = !UserDefaults.standard.bool(forKey: "alert.silent")
  @Published private(set) var changing = false
  @Published private var status = localCopy("Calls ring while Corona is open.")
  @Published private var deliveryProblem: String?
  var deliveryStatus: String {
    if changing { return localCopy("Checking notifications…") }
    if let deliveryProblem { return deliveryProblem }
    if !enabled && !ringing { return localCopy("Off") }
    if !builtForPush { return localCopy("Only while open. This build has no Apple push support.") }
    return status
  }
  private var registry: PKPushRegistry?
  private var pendingRoute: [String: String]?
  private var systemID: UUID?
  private var systemAudio: SystemCallAudio?
  private var answering: UUID?
  private var pendingDecline: UUID?
  private var restoringAfterUnlock = false
  private var systemTimeout: Task<Void, Never>?
  private var timeout: Task<Void, Never>?
  private var tokens = [String: String]()
  private var synced = Set<String>()
  private var checking = false
  private var chime: CallChime?
  private var ringDeadline: ContinuousClock.Instant?
  private var ringID: String?
  private var retryChime: Task<Void, Never>?
  private var verifyRing: Task<Void, Never>?
  private lazy var provider: CXProvider = {
    let config = CXProviderConfiguration()
    config.supportsVideo = true
    config.maximumCallGroups = 1
    config.maximumCallsPerCallGroup = 1
    config.supportedHandleTypes = [.generic]
    config.includesCallsInRecents = false
    let value = CXProvider(configuration: config)
    value.setDelegate(self, queue: .main)
    return value
  }()

  func application(
    _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    center.delegate = self
    restoringAfterUnlock = !application.isProtectedDataAvailable
    if enabled && builtForPush { subscribe() }
    return true
  }
  func attach(_ hub: Hub) {
    self.hub = hub
    hub.alerts = self
    if hub.session == nil && restoringAfterUnlock && UIApplication.shared.isProtectedDataAvailable
      && !Credential.fixture
    {
      restoringAfterUnlock = false
      hub.session = Credential.get()
    }
    guard hub.session != nil else { return }
    restoringAfterUnlock = false
    if enabled { subscribe() }
    if let pendingRoute {
      self.pendingRoute = nil
      navigate(pendingRoute)
    }
    if let answering { answer(answering) }
    if let pendingDecline { decline(pendingDecline) }
  }
  func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
    if let hub, restoringAfterUnlock { attach(hub) }
  }
  func setRinging(_ value: Bool) {
    ringing = value
    defaults.set(!value, forKey: "alert.silent")
    if !value {
      hub?.incoming = nil
      silence()
      ended()
    }
    synced.removeAll()
    if enabled { subscribe() }
  }
  func setEnabled(_ value: Bool) {
    guard !changing, let hub, hub.session != nil else { return }
    deliveryProblem = nil
    changing = true
    let client = hub.api
    Task {
      defer { changing = false }
      if !value {
        if builtForPush && !device.isEmpty {
          do { try await client.send("/notifications", ["device": device], method: "DELETE") } catch let error
            as AppIssue where error.status == 404
          {} catch {
            deliveryProblem = localCopy("Could not save notification settings. Try again.")
            return
          }
        }
        reset()
        return
      }
      let allowed = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
      guard client.token == hub.session?.token else { return }
      guard allowed else {
        deliveryProblem = localCopy("Allow notifications in Settings to continue.")
        return
      }
      if device.isEmpty { defaults.set(UUID().uuidString, forKey: "alert.device") }
      enabled = true
      defaults.set(true, forKey: "alert.enabled")
      subscribe()
    }
  }
  private func subscribe() {
    guard enabled else { return }
    guard builtForPush else {
      status = localCopy("Notifications while open")
      return
    }
    UIApplication.shared.registerForRemoteNotifications()
    if registry == nil {
      let r = PKPushRegistry(queue: .main)
      r.delegate = self
      registry = r
    }
    registry?.desiredPushTypes = ringing ? [.voIP] : []
    if !ringing {
      tokens.removeValue(forKey: "voip")
      synced.remove("voip")
    }
    register()
  }
  private func register() {
    guard let hub, hub.session != nil, enabled, builtForPush, !device.isEmpty, !checking else { return }
    let client = hub.api
    guard client.origin.hasPrefix("https://") else {
      status = localCopy("Only while open. Push needs an HTTPS server.")
      return
    }
    checking = true
    Task {
      defer { checking = false }
      do {
        let opts: PushOptions = try await client.fetch("/notifications")
        guard enabled, hub.session?.token == client.token else { return }
        guard opts.apns else {
          status = localCopy("Only while open. The server has no APNs configuration.")
          return
        }
        while let key = tokens.keys.first(where: { !synced.contains($0) }), let token = tokens[key] {
          guard enabled, hub.session?.token == client.token else { return }
          try await client.send(
            "/notifications",
            [
              "device": device, "platform": key, "token": token,
              "language": Locale.preferredLanguages.first?.hasPrefix("ru") == true ? "ru" : "en", "messages": true,
              "calls": ringing,
            ])
          if tokens[key] == token { synced.insert(key) }
        }
        guard enabled, hub.session?.token == client.token else { return }
        if synced.contains("apns") && (!ringing || synced.contains("voip")) {
          status = localCopy("Push notifications enabled")
        } else {
          status = localCopy("Waiting for Apple to register this device.")
        }
      } catch {
        if enabled, hub.session?.token == client.token {
          status = localCopy("Only while open. Push registration failed.")
        }
      }
    }
  }
  private func receivedToken(_ token: Data, kind: String) {
    tokens[kind] = token.map { String(format: "%02x", $0) }.joined()
    synced.remove(kind)
    register()
  }
  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    receivedToken(token, kind: "apns")
  }
  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    status = localCopy("Only while open. Push registration failed.")
  }
  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    if type == .voIP && enabled && ringing { receivedToken(credentials.token, kind: "voip") }
  }
  func reset() {
    deliveryProblem = nil
    silence()
    ended()
    enabled = false
    defaults.removeObject(forKey: "alert.device")
    defaults.removeObject(forKey: "alert.enabled")
    registry?.desiredPushTypes = []
    registry = nil
    tokens.removeAll()
    synced.removeAll()
    pendingRoute = nil
    pendingDecline = nil
    restoringAfterUnlock = false
    center.removeAllDeliveredNotifications()
    center.removeAllPendingNotificationRequests()
    status = localCopy("Calls ring while Corona is open.")
  }
  func activity(_ event: Change) {
    guard enabled, hub?.call == nil, let room = event.room, let space = event.space,
      !synced.contains("apns"), event.actor != nil
    else { return }
    if hub?.chatVisible == true && hub?.group?.space.id == space && hub?.room == room && event.kind == "message" {
      return
    }
    let notice = UNMutableNotificationContent()
    notice.title = "Corona"
    notice.body = localCopy("New activity in Corona")
    notice.sound = .default
    notice.userInfo = ["corona": ["kind": event.kind, "space": String(space), "room": String(room), "device": device]]
    center.add(UNNotificationRequest(identifier: "activity-\(space)-\(room)", content: notice, trigger: nil)) { _ in }
  }
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler finish: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let data = notification.request.content.userInfo["corona"] as? [String: String]
    Task { @MainActor in
      guard enabled, let data,
        data["device"] == device,
        hub?.call == nil
      else {
        finish([])
        return
      }
      if let id = data["room"], let room = Int(id), let group = data["space"], let space = Int(group),
        hub?.chatVisible == true, hub?.group?.space.id == space, hub?.room == room, data["kind"] == "message"
      {
        finish([])
        return
      }
      finish([.banner, .sound])
    }
  }
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler finish: @escaping () -> Void
  ) {
    let data = response.notification.request.content.userInfo["corona"] as? [String: String]
    Task { @MainActor in
      if let data { navigate(data) }
      finish()
    }
  }
  private func navigate(_ data: [String: String]) {
    guard enabled, data["device"] == device, let sid = Int(data["space"] ?? ""), let rid = Int(data["room"] ?? "")
    else { return }
    guard let hub, hub.session != nil else {
      pendingRoute = data
      return
    }
    hub.run {
      try await hub.reload(sid) { hub in
        switch data["kind"] {
        case "events": hub.tab = 3
        case "files": hub.tab = 2
        case "ring": hub.tab = 4
        default: hub.showRoom(rid)
        }
      }
    }
  }
  func ring(_ live: LiveRoom?, now: Double) {
    silence()
    guard let ring = live?.incoming else { return }
    let interval = Duration.milliseconds(min(35000, max(0, ring.expires - now)))
    ringDeadline = ContinuousClock.now.advanced(by: interval)
    ringID = ring.id
    if ringing && systemID == nil { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    resumeRinging()
    // Reconcile only while an invitation is visible. A stalled /watch stream
    // must not leave the local player looping until the invitation expires.
    verifyRing = Task { [weak self] in
      while !Task.isCancelled {
        do { try await Task.sleep(for: .milliseconds(1250)) } catch { return }
        guard let self, self.ringID == ring.id, let hub = self.hub, hub.incoming?.incoming?.id == ring.id else {
          return
        }
        await hub.getCalls()
      }
    }
    timeout = Task {
      do { try await Task.sleep(for: interval) } catch { return }
      guard ringID == ring.id else { return }
      stopChime()
      if hub?.incoming?.incoming?.id == ring.id { hub?.incoming = nil }
      await hub?.getCalls()
    }
  }
  func resumeRinging(retry: Bool = true) {
    guard ringing, let ringID, hub?.incoming?.incoming?.id == ringID,
      let ringDeadline, ContinuousClock.now < ringDeadline, hub?.call == nil,
      systemID == nil, UIApplication.shared.applicationState == .active, !Credential.fixture,
      chime?.playing != true
    else { return }
    chime?.stop()
    do { chime = try CallChime() } catch {
      chime = nil
      if retry {
        retryChime?.cancel()
        retryChime = Task { [weak self] in
          do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
          self?.resumeRinging(retry: false)
        }
      }
    }
  }
  func silence() {
    ringID = nil
    ringDeadline = nil
    timeout?.cancel()
    verifyRing?.cancel()
    verifyRing = nil
    stopChime()
  }
  func stopChime() {
    retryChime?.cancel()
    chime?.stop()
    chime = nil
  }
  func pushRegistry(
    _ registry: PKPushRegistry, didReceiveIncomingPushWith payload: PKPushPayload, for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    let packet = payload.dictionaryPayload["corona"] as? [String: String] ?? [:]
    let id = UUID(uuidString: packet["id"] ?? "") ?? UUID()
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: "Corona")
    update.localizedCallerName = localCopy("Incoming call")
    // Answering never turns the camera on. It is an explicit in-call action.
    update.hasVideo = false
    update.supportsGrouping = false
    update.supportsHolding = false
    update.supportsUngrouping = false
    update.supportsDTMF = false
    let expiry = (Double(packet["expires"] ?? "") ?? 0) / 1000 - Date().timeIntervalSince1970
    let valid =
      enabled && ringing && packet["kind"] == "ring" && packet["device"] == device && expiry > 0 && hub?.call == nil
    provider.reportNewIncomingCall(with: id, update: update) { [weak self] error in
      Task { @MainActor in
        defer { completion() }
        guard let self, error == nil else { return }
        guard valid else {
          self.provider.reportCall(with: id, endedAt: Date(), reason: .remoteEnded)
          return
        }
        self.systemID = id
        self.stopChime()
        self.systemTimeout?.cancel()
        self.systemTimeout = Task {
          try? await Task.sleep(for: .seconds(min(35, expiry)))
          if !Task.isCancelled && self.systemID == id && self.hub?.call == nil { self.ended() }
        }
        // Complete PushKit reporting before starting a network round trip.
        Task { await self.hub?.getCalls() }
      }
    }
  }
  func application(
    _ application: UIApplication, didReceiveRemoteNotification payload: [AnyHashable: Any],
    fetchCompletionHandler completion: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    if let packet = payload["corona"] as? [String: String], packet["kind"] == "end", packet["device"] == device,
      let id = UUID(uuidString: packet["id"] ?? "")
    {
      hub?.cancelIncoming(packet["id"] ?? "")
      if id == systemID && answering == nil { ended() }
    }
    completion(.noData)
  }
  func updateSystemCall(_ roster: Roster) {
    guard let id = systemID, answering == nil else { return }
    guard
      let incoming = roster.calls.compactMap({ $0.incoming }).first(where: {
        $0.id.lowercased() == id.uuidString.lowercased()
      })
    else {
      ended()
      return
    }
    let info = CXCallUpdate()
    info.localizedCallerName = incoming.name
    provider.reportCall(with: id, updated: info)
  }
  private func answer(_ id: UUID) {
    guard let hub, hub.session != nil, answering == id else { return }
    let client = hub.api
    Task {
      let roster: Roster? = try? await client.fetch("/calls")
      guard answering == id, hub.session?.token == client.token, hub.call == nil else { return }
      guard let match = roster?.calls.first(where: { $0.incoming?.id.lowercased() == id.uuidString.lowercased() })
      else {
        ended()
        return
      }
      hub.selectCall(match, mode: "audio", answering: true, systemAudio: systemAudio)
    }
  }
  func ended() {
    systemAudio = nil
    systemTimeout?.cancel()
    if let id = systemID { provider.reportCall(with: id, endedAt: Date(), reason: .remoteEnded) }
    answering = nil
    systemID = nil
  }
  private func decline(_ id: UUID) {
    pendingDecline = id
    guard let hub, let token = hub.session?.token else { return }
    pendingDecline = nil
    Task {
      if !hub.calls.contains(where: { $0.incoming?.id.lowercased() == id.uuidString.lowercased() }) {
        await hub.getCalls()
      }
      guard hub.session?.token == token,
        let live = hub.calls.first(where: { $0.incoming?.id.lowercased() == id.uuidString.lowercased() })
      else { return }
      hub.decline(live)
    }
  }
  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    systemAudio?.setActive(true)
  }
  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    systemAudio?.setActive(false)
  }
  func providerDidReset(_ provider: CXProvider) {
    systemAudio = nil
    if answering != nil { hub?.call = nil }
    systemID = nil
    answering = nil
  }
  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    guard action.callUUID == systemID else {
      action.fail()
      return
    }
    do {
      try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP])
    } catch {
      action.fail()
      ended()
      return
    }
    systemAudio = SystemCallAudio()
    answering = action.callUUID
    action.fulfill()
    answer(action.callUUID)
  }
  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    if action.callUUID == systemID {
      if answering != nil {
        hub?.call = nil
      } else {
        decline(action.callUUID)
      }
    }
    if action.callUUID == systemID {
      systemAudio = nil
      systemID = nil
      answering = nil
      systemTimeout?.cancel()
    }
    action.fulfill()
  }
}

// In-app ringing respects silent mode. The lock-screen ringtone belongs to CallKit.
@MainActor private final class CallChime {
  private let player: AVAudioPlayer
  var playing: Bool { player.isPlaying }

  init() throws {
    guard let url = Bundle.main.url(forResource: "dialogue", withExtension: "wav") else {
      throw CocoaError(.fileNoSuchFile)
    }
    let session = AVAudioSession.sharedInstance()
    player = try AVAudioPlayer(contentsOf: url)
    player.numberOfLoops = -1
    player.volume = 0
    try session.setCategory(.ambient, mode: .default, options: [])
    try session.setActive(true)
    guard player.prepareToPlay(), player.play() else {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      throw CocoaError(.fileReadUnknown)
    }
    player.setVolume(1, fadeDuration: 0.09)
  }

  func stop() {
    player.stop()
    let session = AVAudioSession.sharedInstance()
    if session.category == .ambient { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
  }
}
