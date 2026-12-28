import AVKit
import CoreBluetooth
import MultipeerConnectivity
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct CinemaButton: View {
  @State private var showing = false
  var body: some View {
    Button {
      showing = true
    } label: {
      Label(localCopy("Watch nearby"), systemImage: "play.rectangle.on.rectangle")
        .font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 46)
    }
    .buttonStyle(TouchFeedback())
    .fullScreenCover(isPresented: $showing) { NearbyCinema() }
  }
}

private struct CinemaFile: Transferable {
  let url: URL

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .movie) { file in
      try CinemaFile(source: file.file)
    }
  }

  init(source: URL, fileExtension: String? = nil) throws {
    let ext = fileExtension ?? source.pathExtension.lowercased()
    guard ["mov", "m4v", "mp4"].contains(ext), source.isFileURL else {
      throw URLError(.cannotDecodeContentData)
    }
    url = FileManager.default.temporaryDirectory.appendingPathComponent("screening-\(UUID().uuidString).\(ext)")
    try FileManager.default.copyItem(at: source, to: url)
    guard SharedMovie(url) != nil else {
      discard()
      throw URLError(.cannotDecodeContentData)
    }
  }

  func discard() { try? FileManager.default.removeItem(at: url) }
}

private struct NearbyCinema: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @StateObject private var room = CinemaRoom()
  @State private var selection: PhotosPickerItem?
  @State private var bluetooth = false

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 20) {
          if room.stage == .choose {
            Picker(localCopy("Watch nearby"), selection: $bluetooth) {
              Text("Wi-Fi").tag(false)
              Text("Bluetooth").tag(true)
            }.pickerStyle(.segmented)
            Image(systemName: bluetooth ? "waveform" : "play.rectangle.on.rectangle")
              .font(.system(size: 50, weight: .light)).foregroundStyle(Color.iris)
              .frame(height: 100).contentTransition(.symbolEffect(.replace))
            Text(localCopy("No internet needed")).font(.title2.bold())
            Text(
              bluetooth
                ? localCopy("Both phones need the same movie. Bluetooth sends only the playback time.")
                : localCopy("Send a temporary copy to another iPhone. Keep both apps open.")
            )
            .foregroundStyle(Color.quiet)
            PhotosPicker(selection: $selection, matching: .videos, preferredItemEncoding: .current) {
              Label(localCopy("Choose from Photos"), systemImage: "photo.on.rectangle")
                .frame(maxWidth: .infinity, minHeight: 42)
            }.buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
            if !bluetooth {
              Button(localCopy("Join nearby")) { room.start(host: false, bluetooth: false) }
                .frame(minHeight: 46)
            }
          } else {
            if let player = room.player {
              VideoPlayer(player: player).aspectRatio(16 / 9, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 18))
                .allowsHitTesting(room.stage == .playing && room.host)
            }
            if room.stage == .preview {
              Button(localCopy("Host a screening")) { room.start(host: true, bluetooth: bluetooth) }
                .buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
              if bluetooth {
                Button(localCopy("Join nearby")) { room.start(host: false, bluetooth: true) }.frame(minHeight: 44)
              }
            } else if room.stage == .search {
              Text(room.code).font(.system(.largeTitle, design: .rounded).bold()).monospacedDigit()
              Text(localCopy("Check the number on the other phone before joining.")).foregroundStyle(Color.quiet)
              if !room.host {
                ForEach(room.found.sorted(), id: \.self) { code in
                  Button {
                    room.join(code)
                  } label: {
                    Label(code, systemImage: "play.circle.fill").font(.title3.monospacedDigit())
                      .frame(maxWidth: .infinity, minHeight: 44)
                  }.buttonStyle(.bordered)
                }
              }
              if let incoming = room.invitation {
                Button(localCopy("Send this video to") + " " + incoming) { room.accept(true) }
                  .buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
                Button(localCopy("Cancel")) { room.accept(false) }
              }
            }
            if let progress = room.progress {
              ProgressView(progress).tint(Color.iris)
            } else if room.stage == .loading || room.stage == .waiting {
              ProgressView()
            }
            if !room.status.isEmpty { Text(room.status).font(.callout).foregroundStyle(Color.quiet) }
            if room.stage == .failed {
              Button(localCopy("Try again")) {
                selection = nil
                room.stop()
              }
            }
          }
        }
        .frame(maxWidth: 620).padding(22).multilineTextAlignment(.center)
        .animation(reduced ? nil : .snappy(duration: 0.26), value: room.stage)
        .animation(reduced ? nil : .snappy(duration: 0.24), value: bluetooth)
      }
      .background(Color.coal).navigationTitle(localCopy("Watch nearby")).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button(localCopy("Close")) { dismiss() } }
    }
    .preferredColorScheme(.dark)
    .task(id: selection) {
      guard let selection else { return }
      room.stage = .loading
      let movie = try? await selection.loadTransferable(type: CinemaFile.self)
      guard !Task.isCancelled else {
        movie?.discard()
        return
      }
      await room.prepare(movie, preview: true)
    }
    .onChange(of: phase) { _, value in if value != .active { room.player?.pause() } }
    .onDisappear { room.stop() }
  }
}

// The same transport-independent clock fits a single 20-byte BLE notification.
// No file name, account, invitation or media is included.
struct CinemaTick {
  let position, duration: Double
  let playing: Bool

  init?(position: Double, duration: Double, playing: Bool) {
    guard duration.isFinite, duration > 0, duration <= 604800, position >= 0, position <= duration else { return nil }
    self.position = position
    self.duration = duration
    self.playing = playing
  }

  var data: Data {
    var bytes = Data([1, playing ? 1 : 0])
    for seconds in [position, duration] {
      var value = UInt32((seconds * 1000).rounded()).bigEndian
      withUnsafeBytes(of: &value) { bytes.append(contentsOf: $0) }
    }
    return bytes
  }

  init?(_ bytes: Data) {
    let values = Array(bytes)
    guard values.count == 10, values[0] == 1, values[1] < 2 else { return nil }
    func time(_ start: Int) -> Double {
      Double(values[start..<(start + 4)].reduce(UInt32(0)) { ($0 << 8) | UInt32($1) }) / 1000
    }
    self.init(position: time(2), duration: time(6), playing: values[1] == 1)
  }
}

@MainActor private final class CinemaRoom: NSObject, ObservableObject {
  enum Stage { case choose, loading, preview, search, waiting, playing, failed }
  @Published var stage = Stage.choose
  @Published var status = ""
  @Published var player: AVPlayer?
  @Published var found: Set<String> = []
  @Published var invitation: String?
  @Published var progress: Progress?
  private(set) var code = ""
  private(set) var host = false
  private var file: CinemaFile?
  private var duration = 0.0
  private var loop: Task<Void, Never>?
  private var lastTick = ContinuousClock.now
  private var connecting: Task<Void, Never>?
  private var session: MCSession?
  private var advertiser: MCNearbyServiceAdvertiser?
  private var browser: MCNearbyServiceBrowser?
  private var peers = [String: MCPeerID]()
  private var selected: MCPeerID?
  private var respond: ((Bool, MCSession?) -> Void)?
  private var bluetooth: CinemaBluetooth?
  private let service = "corona-film"

  func prepare(_ movie: CinemaFile?, preview: Bool) async {
    guard let movie else { return fail(localCopy("This recording could not be opened.")) }
    file = movie
    let asset = AVURLAsset(url: movie.url)
    let length = try? await asset.load(.duration).seconds
    let playable = try? await asset.load(.isPlayable)
    guard !Task.isCancelled, file?.url == movie.url else { return }
    guard let length, length.isFinite, length > 0, length <= 604800, playable == true else {
      return fail(localCopy("This recording could not be opened."))
    }
    duration = length
    player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
    if preview {
      stage = .preview
      return
    }
    guard let session, let selected else { return fail() }
    do {
      try session.send(Data([0]), toPeers: [selected], with: .reliable)
      connected()
    } catch { fail() }
  }

  func start(host: Bool, bluetooth: Bool) {
    self.host = host
    code = String(Int.random(in: 100000...999999))
    status = host ? localCopy("Looking for a viewer…") : localCopy("Looking for a screening…")
    stage = .search
    if bluetooth {
      let radio = CinemaBluetooth(room: self)
      self.bluetooth = radio
      radio.start()
      return
    }
    let me = MCPeerID(displayName: code)
    let channel = MCSession(peer: me, securityIdentity: nil, encryptionPreference: .required)
    session = channel
    channel.delegate = self
    if host {
      advertiser = MCNearbyServiceAdvertiser(peer: me, discoveryInfo: nil, serviceType: service)
      advertiser?.delegate = self
      advertiser?.startAdvertisingPeer()
    } else {
      browser = MCNearbyServiceBrowser(peer: me, serviceType: service)
      browser?.delegate = self
      browser?.startBrowsingForPeers()
    }
  }

  func join(_ code: String) {
    if let bluetooth {
      bluetooth.join(code)
    } else if let peer = peers[code], let session {
      selected = peer
      browser?.invitePeer(peer, to: session, withContext: nil, timeout: 40)
      browser?.stopBrowsingForPeers()
    } else {
      return
    }
    stage = .waiting
    status = localCopy("Joining nearby…")
    connecting = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(45)) } catch { return }
      if self?.stage == .waiting && self?.progress == nil { self?.fail() }
    }
  }

  func accept(_ yes: Bool) {
    invitation = nil
    if yes {
      advertiser?.stopAdvertisingPeer()
      stage = .waiting
      status = localCopy("Joining nearby…")
    } else {
      selected = nil
    }
    respond?(yes, yes ? session : nil)
    respond = nil
  }

  func connected() {
    guard stage == .waiting || stage == .search else { return }
    progress = nil
    status = host ? "" : localCopy("Host controls playback")
    stage = .playing
    connecting?.cancel()
    lastTick = .now
    loop = Task { [weak self] in
      while !Task.isCancelled {
        guard let self else { break }
        if host { sendClock() } else if ContinuousClock.now - lastTick > .seconds(3) { player?.pause() }
        do { try await Task.sleep(for: .milliseconds(250)) } catch { break }
      }
    }
  }

  private func sendClock() {
    guard let player,
      let tick = CinemaTick(
        position: player.currentTime().seconds, duration: duration,
        playing: player.timeControlStatus == .playing)
    else { return }
    if let bluetooth {
      bluetooth.send(tick.data)
    } else if let session, let selected {
      do { try session.send(tick.data, toPeers: [selected], with: .unreliable) } catch { fail() }
    }
  }

  func receive(_ data: Data) {
    guard stage == .playing, !host, let player, let tick = CinemaTick(data) else { return }
    lastTick = .now
    guard abs(duration - tick.duration) < 0.5 else {
      return fail(localCopy("Choose the same recording on both phones."))
    }
    let gap = tick.position - player.currentTime().seconds
    if abs(gap) > (tick.playing ? 0.32 : 0.06) {
      let target = CMTime(seconds: min(tick.position, duration), preferredTimescale: 600)
      player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
    }
    if !tick.playing { player.pause() } else if player.rate == 0 { player.play() }
  }

  func fail(_ message: String? = nil) {
    stop()
    status = message ?? localCopy("Connection ended. Open the screening again.")
    stage = .failed
  }

  func stop() {
    connecting?.cancel()
    connecting = nil
    loop?.cancel()
    loop = nil
    progress?.cancel()
    progress = nil
    bluetooth?.stop()
    bluetooth = nil
    respond?(false, nil)
    respond = nil
    invitation = nil
    browser?.stopBrowsingForPeers()
    advertiser?.stopAdvertisingPeer()
    browser = nil
    advertiser = nil
    let old = session
    session = nil
    old?.disconnect()
    peers.removeAll()
    selected = nil
    found.removeAll()
    player?.pause()
    player = nil
    file?.discard()
    file = nil
    status = ""
    stage = .choose
  }
}

private func cinemaCode(_ value: String) -> Bool {
  value.utf8.count == 6 && value.utf8.allSatisfy { (48...57).contains($0) }
}

extension CinemaRoom: MCNearbyServiceAdvertiserDelegate, MCNearbyServiceBrowserDelegate, MCSessionDelegate {
  nonisolated func advertiser(
    _ source: MCNearbyServiceAdvertiser, didReceiveInvitationFromPeer peer: MCPeerID,
    withContext context: Data?, invitationHandler: @escaping (Bool, MCSession?) -> Void
  ) {
    Task { @MainActor in
      guard source === advertiser, host, stage == .search, selected == nil, cinemaCode(peer.displayName) else {
        return invitationHandler(false, nil)
      }
      selected = peer
      invitation = peer.displayName
      respond = invitationHandler
    }
  }

  nonisolated func advertiser(_ source: MCNearbyServiceAdvertiser, didNotStartAdvertisingPeer error: Error) {
    Task { @MainActor in if source === advertiser { fail() } }
  }

  nonisolated func browser(_ source: MCNearbyServiceBrowser, didNotStartBrowsingForPeers error: Error) {
    Task { @MainActor in if source === browser { fail() } }
  }

  nonisolated func browser(
    _ source: MCNearbyServiceBrowser, foundPeer peer: MCPeerID,
    withDiscoveryInfo info: [String: String]?
  ) {
    Task { @MainActor in
      guard source === browser, cinemaCode(peer.displayName), stage == .search else { return }
      peers[peer.displayName] = peer
      found.insert(peer.displayName)
    }
  }

  nonisolated func browser(_ source: MCNearbyServiceBrowser, lostPeer peer: MCPeerID) {
    Task { @MainActor in
      guard source === browser, peers[peer.displayName] == peer else { return }
      peers.removeValue(forKey: peer.displayName)
      found.remove(peer.displayName)
    }
  }

  nonisolated func session(_ channel: MCSession, peer peerID: MCPeerID, didChange state: MCSessionState) {
    Task { @MainActor in
      guard channel === session, peerID == selected else { return }
      if state == .notConnected { return fail() }
      guard state == .connected, stage == .waiting else { return }
      guard host, let file else {
        status = localCopy("Waiting for the video…")
        return
      }
      status = localCopy("Transferring video…")
      progress = channel.sendResource(at: file.url, withName: "clip." + file.url.pathExtension, toPeer: peerID) {
        [weak room = self] error in
        Task { @MainActor in
          guard let room, channel === room.session else { return }
          if error != nil {
            room.fail()
          } else if room.stage == .waiting {
            room.status = localCopy("Waiting for the viewer…")
          }
        }
      }
    }
  }

  nonisolated func session(_ channel: MCSession, didReceive data: Data, fromPeer peerID: MCPeerID) {
    guard data.count <= 10 else { return }
    Task { @MainActor in
      guard channel === session, selected == peerID else { return }
      if host && data == Data([0]) { connected() } else { receive(data) }
    }
  }

  nonisolated func session(
    _ channel: MCSession, didStartReceivingResourceWithName name: String,
    fromPeer peerID: MCPeerID, with progress: Progress
  ) {
    Task { @MainActor in
      guard channel === session, !host, selected == peerID, stage == .waiting, self.progress == nil,
        ["clip.mov", "clip.m4v", "clip.mp4"].contains(name)
      else {
        progress.cancel()
        return
      }
      self.progress = progress
      status = localCopy("Transferring video…")
    }
  }

  nonisolated func session(
    _ channel: MCSession, didFinishReceivingResourceWithName name: String,
    fromPeer peerID: MCPeerID, at localURL: URL?, withError error: Error?
  ) {
    // The transport removes its URL when the delegate returns.
    let ext = ["clip.mov", "clip.m4v", "clip.mp4"].contains(name) ? String(name.dropFirst(5)) : ""
    let movie =
      error == nil && !ext.isEmpty ? localURL.flatMap { try? CinemaFile(source: $0, fileExtension: ext) } : nil
    Task { @MainActor in
      guard channel === session, !host, selected == peerID, stage == .waiting, file == nil else {
        movie?.discard()
        return
      }
      await prepare(movie, preview: false)
    }
  }

  nonisolated func session(
    _ channel: MCSession, didReceive stream: InputStream, withName name: String,
    fromPeer peerID: MCPeerID
  ) { stream.close() }
}

// Only playback state uses Bluetooth. The viewer selects a local file first.
@MainActor
private final class CinemaBluetooth: NSObject, @preconcurrency CBCentralManagerDelegate,
  @preconcurrency CBPeripheralManagerDelegate, @preconcurrency CBPeripheralDelegate
{
  private weak var room: CinemaRoom?
  private let service = CBUUID(string: "8EEDE373-3605-4207-9DDC-4405DF0A8149")
  private let clock = CBUUID(string: "0B0B0403-FC81-4097-AE26-37A517462410")
  private var sender: CBPeripheralManager?
  private var scanner: CBCentralManager?
  private var radio: CBPeripheral?
  private var viewer: CBCentral?
  private var devices: [String: CBPeripheral] = [:]
  private var channel: CBMutableCharacteristic?

  init(room: CinemaRoom) { self.room = room }

  func start() {
    if room?.host == true {
      sender = CBPeripheralManager(delegate: self, queue: .main)
    } else {
      scanner = CBCentralManager(delegate: self, queue: .main)
    }
  }
  func stop() {
    room = nil
    scanner?.stopScan()
    if let radio { scanner?.cancelPeripheralConnection(radio) }
    sender?.stopAdvertising()
    sender?.removeAllServices()
  }
  private func available(_ state: CBManagerState) -> Bool {
    if state == .poweredOn { return true }
    if state != .unknown && state != .resetting {
      room?.fail(localCopy("Bluetooth is unavailable. Check access and turn it on."))
    }
    return false
  }
  func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
    guard available(peripheral.state) else { return }
    let item = CBMutableCharacteristic(
      type: clock, properties: [.notify, .notifyEncryptionRequired],
      value: nil, permissions: [])
    channel = item
    let group = CBMutableService(type: service, primary: true)
    group.characteristics = [item]
    peripheral.add(group)
  }
  func peripheralManager(_ peripheral: CBPeripheralManager, didAdd group: CBService, error: Error?) {
    guard let room else { return }
    if error != nil {
      room.fail()
      return
    }
    peripheral.startAdvertising([
      CBAdvertisementDataLocalNameKey: room.code, CBAdvertisementDataServiceUUIDsKey: [service],
    ])
  }
  func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
    if error != nil { room?.fail() }
  }
  func peripheralManager(
    _ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic
  ) {
    guard viewer == nil, characteristic.uuid == clock else { return }
    viewer = central
    peripheral.stopAdvertising()
    room?.connected()
  }
  func peripheralManager(
    _ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic
  ) {
    if viewer == central { room?.fail() }
  }
  func send(_ bytes: Data) {
    guard let channel, let viewer else { return }
    // A missed tick is superseded by the next one. Never queue stale seeks.
    _ = sender?.updateValue(bytes, for: channel, onSubscribedCentrals: [viewer])
  }
  func centralManagerDidUpdateState(_ central: CBCentralManager) {
    if available(central.state) { central.scanForPeripherals(withServices: [service]) }
  }
  func centralManager(
    _ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
    advertisementData: [String: Any], rssi: NSNumber
  ) {
    let data = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]
    let code = data?[service].flatMap { String(data: $0, encoding: .ascii) }
    guard let name = code ?? advertisementData[CBAdvertisementDataLocalNameKey] as? String, cinemaCode(name) else {
      return
    }
    devices[name] = peripheral
    room?.found.insert(name)
  }
  func join(_ code: String) {
    guard let device = devices[code] else { return }
    scanner?.stopScan()
    radio = device
    device.delegate = self
    scanner?.connect(device)
  }
  func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
    peripheral.discoverServices([service])
  }
  func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
    room?.fail()
  }
  func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
    room?.fail()
  }
  func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
    guard let group = peripheral.services?.first(where: { $0.uuid == service }) else {
      room?.fail()
      return
    }
    peripheral.discoverCharacteristics([clock], for: group)
  }
  func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor group: CBService, error: Error?) {
    guard let tick = group.characteristics?.first(where: { $0.uuid == clock }) else {
      room?.fail()
      return
    }
    peripheral.setNotifyValue(true, for: tick)
  }
  func peripheral(
    _ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic,
    error: Error?
  ) {
    if characteristic.isNotifying { room?.connected() } else { room?.fail() }
  }
  func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
    guard characteristic.uuid == clock, let data = characteristic.value else { return }
    room?.receive(data)
  }
}
