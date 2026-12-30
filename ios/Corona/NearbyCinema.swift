import AVKit
import CoreBluetooth
import CoreImage.CIFilterBuiltins
import Network
import PhotosUI
import Security
import SwiftUI
import UniformTypeIdentifiers

private struct CinemaPresentation: EnvironmentKey {
  static let defaultValue: () -> Void = {}
}

extension EnvironmentValues {
  var presentCinema: () -> Void {
    get { self[CinemaPresentation.self] }
    set { self[CinemaPresentation.self] = newValue }
  }
}

struct CinemaButton: View {
  @Environment(\.presentCinema) private var presentCinema
  var body: some View {
    Button {
      presentCinema()
    } label: {
      Label(localCopy("Watch nearby"), systemImage: "play.rectangle.on.rectangle")
        .font(.body.weight(.medium)).frame(maxWidth: .infinity, minHeight: 46)
    }
    .buttonStyle(TouchFeedback())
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

// A spectator controls the size of the picture. Only the host controls time.
private struct ViewerSurface: UIViewRepresentable {
  final class Picture: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
  }
  let player: AVPlayer
  func makeUIView(context: Context) -> Picture {
    let view = Picture()
    view.backgroundColor = .black
    (view.layer as? AVPlayerLayer)?.videoGravity = .resizeAspect
    return view
  }
  func updateUIView(_ view: Picture, context: Context) {
    guard let layer = view.layer as? AVPlayerLayer, layer.player !== player else { return }
    layer.player = player
  }
}

// The video may extend behind system insets. Keep its controls in the
// unobstructed area and let AVPlayerLayer preserve the movie's aspect ratio.
struct CinemaViewport {
  let size: CGSize
  let offset: CGSize
  let controls: CGSize

  init(area: CGSize, top: CGFloat, leading: CGFloat, bottom: CGFloat, trailing: CGFloat, expanded: Bool) {
    if expanded {
      size = CGSize(width: area.width + leading + trailing, height: area.height + top + bottom)
      offset = CGSize(width: (trailing - leading) / 2, height: (bottom - top) / 2)
      controls = area
    } else {
      let width = max(1, min(area.width - 32, 800))
      size = CGSize(width: width, height: min(width * 9 / 16, max(1, area.height - 110)))
      offset = .zero
      controls = size
    }
  }
}

private struct ViewerScreen: View {
  let player: AVPlayer
  let reconnecting: Bool
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.accessibilityReduceTransparency) private var opaque
  @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
  @Environment(\.dismiss) private var dismiss
  @State private var expanded = false
  @State private var controls = true
  private var hidesControls: Bool { expanded && controls && !voiceOver && !reconnecting }

  var body: some View {
    GeometryReader { geo in
      let edges = geo.safeAreaInsets
      let layout = CinemaViewport(
        area: geo.size, top: edges.top, leading: edges.leading, bottom: edges.bottom,
        trailing: edges.trailing, expanded: expanded)
      ZStack {
        (expanded ? Color.black : Color.coal).ignoresSafeArea()
        Button {
          if expanded { controls.toggle() } else { expanded = true }
        } label: {
          ViewerSurface(player: player)
            .frame(width: layout.size.width, height: layout.size.height)
            .clipShape(RoundedRectangle(cornerRadius: expanded ? 0 : CoronaStyle.radiusLarge))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityHidden(true)
        .offset(layout.offset)
        if !expanded || controls || voiceOver {
          Button {
            expanded.toggle()
            controls = true
          } label: {
            Image(systemName: expanded ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
              .font(.body.weight(.semibold)).frame(width: 46, height: 46)
              .foregroundStyle(.white).background(.black.opacity(opaque ? 1 : 0.72), in: Circle())
              .contentShape(Rectangle())
          }
          .buttonStyle(TouchFeedback())
          .accessibilityLabel(localCopy(expanded ? "Exit full screen" : "Full screen"))
          .accessibilityIdentifier("cinema-size")
          .padding(8)
          .frame(
            width: layout.controls.width, height: layout.controls.height,
            alignment: expanded ? .topLeading : .bottomTrailing
          )
          .transition(.opacity)
        }
      }
      .frame(width: geo.size.width, height: geo.size.height)
      .overlay(alignment: .bottom) {
        if reconnecting || !expanded {
          HStack(spacing: CoronaStyle.compact) {
            if reconnecting {
              Image(systemName: "wifi.slash").accessibilityHidden(true)
            }
            Text(localCopy(reconnecting ? "Reconnecting…" : "Host controls playback"))
              .multilineTextAlignment(.center)
          }
          .font(.callout.weight(.medium)).foregroundStyle(expanded ? Color.white : Color.quiet)
          .padding(.horizontal, CoronaStyle.gap).padding(.vertical, CoronaStyle.compact)
          .background(
            .black.opacity(expanded ? (opaque ? 1 : 0.8) : 0),
            in: RoundedRectangle(cornerRadius: CoronaStyle.radius)
          )
          .padding(.horizontal, CoronaStyle.inset)
          .frame(
            maxHeight: expanded ? nil : max(0, (geo.size.height - layout.size.height) / 2),
            alignment: .top
          )
          .padding(.bottom, expanded ? CoronaStyle.inset : 0)
          .allowsHitTesting(false)
          .transition(.opacity)
        }
      }
    }
    .toolbar(expanded ? .hidden : .visible, for: .navigationBar)
    .statusBarHidden(expanded)
    .persistentSystemOverlays(expanded ? .hidden : .automatic)
    .animation(reduced ? nil : .smooth(duration: CoronaStyle.transition), value: expanded)
    .animation(reduced ? nil : .easeOut(duration: CoronaStyle.response), value: controls)
    .animation(.easeOut(duration: CoronaStyle.response), value: reconnecting)
    .accessibilityAction(.escape) {
      if expanded { expanded = false } else { dismiss() }
    }
    .onChange(of: reconnecting) {
      if reconnecting { AccessibilityNotification.Announcement(localCopy("Reconnecting…")).post() }
    }
    .task(id: hidesControls) {
      guard hidesControls else { return }
      do { try await Task.sleep(for: .seconds(3)) } catch { return }
      controls = false
    }
  }
}

private struct MovieCode: View {
  let text: String
  var body: some View {
    let filter = CIFilter.qrCodeGenerator()
    let _ = filter.setValue(Data(text.utf8), forKey: "inputMessage")
    if let image = filter.outputImage, let bitmap = CIContext().createCGImage(image, from: image.extent) {
      Image(decorative: bitmap, scale: 1).interpolation(.none).resizable().scaledToFit()
        .frame(width: 212, height: 212).padding(20).background(.white, in: RoundedRectangle(cornerRadius: 18))
    }
  }
}

struct NearbyCinema: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.verticalSizeClass) private var height
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.scenePhase) private var phase
  @StateObject private var room = CinemaRoom()
  @State private var selection: PhotosPickerItem?
  @State private var bluetooth = false
  @State private var scanning = false
  @State private var files = false
  @State private var document: URL?
  @State private var priorIdleState: Bool?
  private func chooseMovie(compact: Bool) -> some View {
    let target = CoronaStyle.minimumTarget + (compact ? 0 : CoronaStyle.compact)
    let layout =
      type > .large
      ? AnyLayout(VStackLayout(spacing: CoronaStyle.compact))
      : AnyLayout(HStackLayout(spacing: CoronaStyle.gap))
    return VStack(alignment: .leading, spacing: compact ? CoronaStyle.compact : CoronaStyle.gap) {
      Text(localCopy(bluetooth ? "On both phones" : "On the iPhone with the movie"))
        .font(.headline).accessibilityAddTraits(.isHeader)
      layout {
        PhotosPicker(selection: $selection, matching: .videos, preferredItemEncoding: .current) {
          Label(localCopy("From Photos"), systemImage: "photo.on.rectangle")
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: target)
            .background(Color.iris, in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
            .foregroundStyle(Color.coal)
        }.accessibilityLabel(localCopy("Choose from Photos"))
        Button {
          files = true
        } label: {
          Label(localCopy("From Files"), systemImage: "folder")
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: target)
            .background(Color.raised, in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
        }.accessibilityLabel(localCopy("Choose from Files"))
      }.font(.subheadline.weight(.semibold))
      if !bluetooth {
        Divider().padding(.vertical, compact ? 2 : CoronaStyle.compact)
        Text(localCopy("On the second iPhone")).font(.headline).accessibilityAddTraits(.isHeader)
        Button {
          scanning = true
        } label: {
          Label(localCopy("Scan a code"), systemImage: "qrcode.viewfinder")
            .font(.body.weight(.semibold))
            .frame(maxWidth: .infinity, minHeight: target)
            .foregroundStyle(Color.iris)
            .background(Color.iris.opacity(0.13), in: RoundedRectangle(cornerRadius: CoronaStyle.radius))
        }
      }
    }.foregroundStyle(Color.coronaPearl).multilineTextAlignment(.leading)
  }

  // Keep the scanner and both file sources within reach on short screens.
  // Only the entry screen changes layout. The player keeps its own identity.
  private func entry(in size: CGSize) -> some View {
    let wide = size.width >= 590 && size.width > size.height && !type.isAccessibilitySize
    let short = size.height < 558 || height == .compact || type.isAccessibilitySize
    let layout =
      wide
      ? AnyLayout(HStackLayout(spacing: CoronaStyle.section))
      : AnyLayout(VStackLayout(spacing: short ? CoronaStyle.gap : CoronaStyle.inset))
    return ScrollView {
      layout {
        VStack(spacing: short ? CoronaStyle.gap : CoronaStyle.inset) {
          FilterChoices(
            title: localCopy("Watch nearby"), values: [false, true], selection: $bluetooth, tint: .iris
          ) { $0 ? "Bluetooth" : "Wi-Fi" }
          if !short || (wide && size.height > 260 && type <= .large) {
            CallRibbon(active: !scanning && !files).frame(maxHeight: wide ? 54 : 86)
          }
          VStack(spacing: CoronaStyle.compact) {
            if !type.isAccessibilitySize && (!short || size.height >= 395) {
              Text(localCopy(bluetooth ? "No internet needed" : "One movie, two iPhones"))
                .font(.title2.bold()).accessibilityAddTraits(.isHeader)
            }
            Text(
              bluetooth
                ? localCopy("Open the same downloaded movie on both phones. Bluetooth keeps them in sync.")
                : localCopy("Turn on Wi-Fi on both iPhones. You don’t need internet or a shared hotspot.")
            ).font(short ? .subheadline : .body).foregroundStyle(Color.quiet)
              .fixedSize(horizontal: false, vertical: true)
          }.multilineTextAlignment(.center)
        }.frame(maxWidth: .infinity)
        chooseMovie(compact: short).frame(maxWidth: .infinity)
      }
      .buttonStyle(TouchFeedback())
      .frame(maxWidth: wide ? 860 : 520)
      .padding(.horizontal, CoronaStyle.inset).padding(.vertical, short ? CoronaStyle.gap : CoronaStyle.inset)
      .frame(maxWidth: .infinity)
      .animation(reduced ? nil : .snappy(duration: CoronaStyle.transition), value: bluetooth)
    }
  }

  private func resetSelection() {
    selection = nil
    document = nil
    room.stop()
  }
  private func keepAwake(_ playing: Bool) {
    if playing && priorIdleState == nil {
      priorIdleState = UIApplication.shared.isIdleTimerDisabled
      UIApplication.shared.isIdleTimerDisabled = true
    } else if !playing, let priorIdleState {
      UIApplication.shared.isIdleTimerDisabled = priorIdleState
      self.priorIdleState = nil
    }
  }

  var body: some View {
    NavigationStack {
      Group {
        if let player = room.viewerPlayer {
          // Keep the same AVPlayerLayer and controls through a Wi-Fi handoff.
          ViewerScreen(player: player, reconnecting: room.stage == .waiting)
        } else if room.stage == .choose {
          GeometryReader { area in entry(in: area.size) }
        } else {
          ScrollView {
            VStack(spacing: CoronaStyle.inset) {
              if let player = room.player, room.stage == .preview || (room.host && room.stage == .playing) {
                VideoPlayer(player: player).aspectRatio(16 / 9, contentMode: .fit)
                  .clipShape(RoundedRectangle(cornerRadius: 18))
                  .allowsHitTesting(room.stage == .playing && room.host)
              }
              if room.stage == .preview {
                Button {
                  room.start(host: true, bluetooth: bluetooth)
                } label: {
                  Text(localCopy("Host a screening")).frame(minHeight: CoronaStyle.minimumTarget)
                }.buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
                if bluetooth {
                  Button(localCopy("Join nearby")) { room.start(host: false, bluetooth: true) }
                }
                Button(localCopy("Choose another video")) { resetSelection() }
              } else if room.stage == .search {
                if let text = room.invitationText, room.invitation == nil {
                  MovieCode(text: text)
                  Text(localCopy("Scan this code in Watch nearby on the second iPhone."))
                }
                if room.host || !bluetooth {
                  Text(room.host ? localCopy("Screening number") : localCopy("Your viewer number"))
                    .font(.subheadline).foregroundStyle(Color.quiet)
                  Text(room.code).font(.system(.largeTitle, design: .rounded).bold()).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.6)
                }
                if !room.host && !bluetooth {
                  Button(localCopy("Scan a code"), systemImage: "qrcode.viewfinder") { scanning = true }
                }
                if !room.host && bluetooth {
                  if !room.found.isEmpty { Text(localCopy("Choose the number shown by the host.")) }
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
                  Button {
                    room.accept(true)
                  } label: {
                    Text(localCopy("Watch with viewer") + " " + incoming)
                      .monospacedDigit().frame(minHeight: CoronaStyle.minimumTarget)
                  }.buttonStyle(.borderedProminent).tint(Color.iris).foregroundStyle(Color.coal)
                  Button(localCopy("Cancel")) { room.accept(false) }
                }
              }
              if !room.host && !bluetooth && room.stage == .waiting && !room.approved {
                Text(localCopy("Your viewer number")).foregroundStyle(Color.quiet)
                Text(room.code).font(.largeTitle.bold()).monospacedDigit()
                  .lineLimit(1).minimumScaleFactor(0.6)
              }
              if room.stage == .loading {
                ProgressView(localCopy("Preparing video…"))
                Button(localCopy("Cancel")) { resetSelection() }
              } else if room.stage == .waiting {
                ProgressView()
              }
              if !room.status.isEmpty { Text(room.status).font(.callout).foregroundStyle(Color.quiet) }
              if room.stage == .waiting && !bluetooth {
                Button(localCopy("Cancel")) { room.cancelWaiting() }
              }
              if room.stage == .failed {
                Button(localCopy("Try again")) {
                  selection = nil
                  document = nil
                  if room.canRetryWiFi { room.retryWiFi() } else { room.stop() }
                }
              }
            }
            .buttonStyle(TouchFeedback())
            .frame(maxWidth: 620).padding(CoronaStyle.inset).multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .animation(reduced ? nil : .snappy(duration: CoronaStyle.transition), value: room.stage)
          }
        }
      }
      .background(Color.coal).navigationTitle(localCopy("Watch nearby")).navigationBarTitleDisplayMode(.inline)
      .toolbar { Button(localCopy("Close")) { dismiss() }.keyboardShortcut(.cancelAction) }
    }
    .preferredColorScheme(.dark)
    .sheet(isPresented: $scanning) {
      NavigationStack {
        CodeReader(
          found: { value in
            guard scanning else { return }
            scanning = false
            if room.stage == .choose { room.start(host: false, bluetooth: false) }
            room.scan(value)
          },
          cancelled: {
            guard scanning else { return }
            scanning = false
            room.fail(localCopy("Allow camera access to scan the screening code."))
          }
        )
        .navigationTitle(localCopy("Scan a code")).navigationBarTitleDisplayMode(.inline)
        .toolbar {
          Button(localCopy("Cancel")) {
            scanning = false
            room.stop()
          }
        }
      }
    }
    .fileImporter(isPresented: $files, allowedContentTypes: [.movie]) { result in
      switch result {
      case .success(let url): document = url
      case .failure(let error):
        if (error as? CocoaError)?.code != .userCancelled {
          room.fail(localCopy("This recording could not be opened."))
        }
      }
    }
    .task(id: document) {
      guard let document else { return }
      room.stage = .loading
      let movie = await Task.detached(priority: .userInitiated) { () -> CinemaFile? in
        let access = document.startAccessingSecurityScopedResource()
        defer { if access { document.stopAccessingSecurityScopedResource() } }
        var copy: CinemaFile?
        NSFileCoordinator().coordinate(readingItemAt: document, options: [], error: nil) {
          copy = try? CinemaFile(source: $0)
        }
        return copy
      }.value
      guard !Task.isCancelled else {
        movie?.discard()
        return
      }
      await room.prepare(movie)
    }
    .task(id: selection) {
      guard let selection else { return }
      room.stage = .loading
      let movie = try? await selection.loadTransferable(type: CinemaFile.self)
      guard !Task.isCancelled else {
        movie?.discard()
        return
      }
      await room.prepare(movie)
    }
    .onChange(of: phase) { _, value in if value != .active { room.player?.pause() } }
    .onChange(of: room.stage) { _, value in keepAwake(value == .playing || value == .waiting) }
    .onDisappear {
      keepAwake(false)
      room.stop()
    }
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

// The advertised number identifies a screening. Only the QR carries the
// random TLS key. Do not put that key into Bonjour, diagnostics or defaults.
private struct CinemaTicket {
  let number: String
  let key: Data
  var text: String { "corona://cinema-stream/" + number + "/" + key.map { String(format: "%02x", $0) }.joined() }
  init?(number: String) {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard cinemaCode(number), SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
      return nil
    }
    self.number = number
    key = Data(bytes)
  }
  init?(_ text: String) {
    let prefix = "corona://cinema-stream/"
    guard text.hasPrefix(prefix), text.utf8.count == prefix.utf8.count + 71 else { return nil }
    let parts = text.dropFirst(prefix.count).split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 2, cinemaCode(String(parts[0])), parts[1].utf8.count == 64,
      parts[1].utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
    else { return nil }
    number = String(parts[0])
    var bytes = Data()
    var rest = parts[1]
    while !rest.isEmpty {
      guard let byte = UInt8(rest.prefix(2), radix: 16) else { return nil }
      bytes.append(byte)
      rest = rest.dropFirst(2)
    }
    key = bytes
  }

  func parameters() -> NWParameters {
    let tls = NWProtocolTLS.Options()
    let options = tls.securityProtocolOptions
    let secret = key.withUnsafeBytes { DispatchData(bytes: $0) }
    let identity = Data("corona-film-v2".utf8).withUnsafeBytes { DispatchData(bytes: $0) }
    sec_protocol_options_add_pre_shared_key(options, secret as __DispatchData, identity as __DispatchData)
    sec_protocol_options_append_tls_ciphersuite(
      options, tls_ciphersuite_t(rawValue: UInt16(TLS_PSK_WITH_AES_128_GCM_SHA256))!)
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.enableKeepalive = true
    let params = NWParameters(tls: tls, tcp: tcp)
    params.includePeerToPeer = true
    params.prohibitedInterfaceTypes = [.cellular]
    return params
  }
}

// Clock and media frames share a single ordered TLS connection.
private enum CinemaWire {
  static let formats = ["mp4", "mov", "m4v"]
  static let chunk: Int64 = 256 * 1024
  static func send(_ bytes: Data, on connection: NWConnection) async throws {
    try Task.checkCancellation()
    try await withCheckedThrowingContinuation { (reply: CheckedContinuation<Void, Error>) in
      connection.send(
        content: bytes,
        completion: .contentProcessed { error in
          if let error { reply.resume(throwing: error) } else { reply.resume() }
        })
    }
  }

  static func read(_ count: Int, on connection: NWConnection) async throws -> Data {
    var result = Data()
    while result.count < count {
      try Task.checkCancellation()
      let remaining = count - result.count
      let part: Data = try await withCheckedThrowingContinuation { reply in
        connection.receive(minimumIncompleteLength: remaining, maximumLength: remaining) { data, _, _, error in
          if let data, !data.isEmpty {
            reply.resume(returning: data)
          } else if let error {
            reply.resume(throwing: error)
          } else {
            reply.resume(throwing: URLError(.networkConnectionLost))
          }
        }
      }
      result.append(part)
    }
    return result
  }

  static func header(ext: String, size: UInt64) throws -> Data {
    guard let format = formats.firstIndex(of: ext), size > 0, size <= UInt64(Int64.max) else {
      throw URLError(.cannotDecodeContentData)
    }
    var length = size.bigEndian
    return Data([1, UInt8(format)]) + withUnsafeBytes(of: &length) { Data($0) }
  }
  static func metadata(_ header: Data) throws -> (String, Int64) {
    let bytes = Array(header)
    guard bytes.count == 10, bytes[0] == 1, formats.indices.contains(Int(bytes[1])) else {
      throw URLError(.cannotDecodeContentData)
    }
    let size = bytes.dropFirst(2).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
    guard size > 0, size <= UInt64(Int64.max) else { throw URLError(.cannotDecodeContentData) }
    return (formats[Int(bytes[1])], Int64(size))
  }

  // Type 2 frames contain a block offset. Replies always carry exactly
  // one aligned block, or the remaining bytes at the end of the movie.
  static func request(_ offset: Int64) -> Data {
    var value = offset.bigEndian
    return Data([2, 0]) + withUnsafeBytes(of: &value) { Data($0) }
  }
  static func block(_ frame: Data, size: Int64) throws -> (offset: Int64, length: Int) {
    guard frame.count == 10, frame.prefix(2) == Data([2, 0]) else { throw URLError(.badServerResponse) }
    let offset = frame.dropFirst(2).reduce(Int64(0)) { ($0 << 8) | Int64($1) }
    guard offset >= 0, offset < size, offset.isMultiple(of: chunk) else { throw URLError(.badServerResponse) }
    return (offset, Int(min(chunk, size - offset)))
  }
  static func reply(to request: Data, size: Int64, handle: FileHandle, connection: NWConnection) async throws {
    let range = try block(request, size: size)
    try handle.seek(toOffset: UInt64(range.offset))
    guard let bytes = try handle.read(upToCount: range.length), bytes.count == range.length else {
      throw URLError(.cannotOpenFile)
    }
    try await send(request + bytes, on: connection)
  }
}

// Feed AVFoundation's byte ranges directly from the peer. Keep the loader
// alive on reconnection so a transient network loss doesn't replace the item.
@MainActor private final class CinemaStream: NSObject, @preconcurrency AVAssetResourceLoaderDelegate {
  let size: Int64
  let ext: String
  private var pending = [AVAssetResourceLoadingRequest]()
  private var cache = [Int64: Data]()
  private var recent = [Int64]()
  private var outstanding = Set<Int64>()
  private(set) var link: NWConnection?
  private(set) var received: Int64 = 0
  var interrupted: ((NWConnection) -> Void)?
  var ready: (() -> Void)?
  var failed: (() -> Void)?
  private var observation: NSKeyValueObservation?
  private weak var player: AVPlayer?
  private var refill: Task<Void, Never>?
  private var nextCheck = ContinuousClock.now
  private var budget: Int64 = 4 * CinemaWire.chunk

  init(ext: String, size: Int64) {
    self.ext = ext
    self.size = size
  }

  func makePlayer() -> AVPlayer {
    let url = URL(string: "corona-nearby://movie/\(UUID().uuidString).\(ext)")!
    let asset = AVURLAsset(url: url)
    asset.resourceLoader.setDelegate(self, queue: .main)
    let item = AVPlayerItem(asset: asset)
    item.preferredForwardBufferDuration = 3
    item.canUseNetworkResourcesForLiveStreamingWhilePaused = false
    observation = item.observe(\.status, options: [.new]) { [weak self] item, _ in
      Task { @MainActor in
        if item.status == .readyToPlay { self?.ready?() } else if item.status == .failed { self?.failed?() }
      }
    }
    let player = AVPlayer(playerItem: item)
    player.automaticallyWaitsToMinimizeStalling = false
    self.player = player
    return player
  }

  func attach(_ connection: NWConnection?) {
    refill?.cancel()
    refill = nil
    link = connection
    outstanding.removeAll()
    if connection != nil { pump() }
  }

  func close() {
    attach(nil)
    player = nil
    observation = nil
    let requests = pending
    pending.removeAll()
    for item in requests where !item.isCancelled && !item.isFinished {
      item.finishLoading(with: URLError(.cancelled))
    }
    cache.removeAll()
    recent.removeAll()
  }

  func resourceLoader(
    _ loader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest
  ) -> Bool {
    if let info = request.contentInformationRequest {
      info.contentType = ext == "mov" ? UTType.quickTimeMovie.identifier : UTType.mpeg4Movie.identifier
      info.isByteRangeAccessSupported = true
      info.contentLength = size
    }
    if request.dataRequest == nil {
      request.finishLoading()
      return true
    }
    pending.append(request)
    pump()
    return true
  }

  func resourceLoader(_ loader: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
    pending.removeAll { $0 === request }
  }

  func accept(_ bytes: Data, at offset: Int64) throws {
    guard outstanding.remove(offset) != nil else { throw URLError(.badServerResponse) }
    received += Int64(bytes.count)
    if recent.count == 24 { cache.removeValue(forKey: recent.removeFirst()) }
    recent.append(offset)
    cache[offset] = bytes
    pump()
  }

  private func ask(_ offset: Int64) {
    guard let connection = link, outstanding.count < 3, outstanding.insert(offset).inserted else { return }
    connection.send(
      content: CinemaWire.request(offset),
      completion: .contentProcessed { [weak self] error in
        guard error != nil else { return }
        Task { @MainActor in if self?.link === connection { self?.interrupted?(connection) } }
      })
  }

  // AVFoundation may ask for the entire rest of a movie in one request.
  // Read new index/seek ranges immediately, then follow the playhead.
  private func shouldWait() -> Bool {
    guard let player, let item = player.currentItem else { return false }
    let now = ContinuousClock.now
    let paused = player.rate == 0 && item.status == .readyToPlay
    if paused { return true }
    let time = player.currentTime()
    for range in item.loadedTimeRanges.map({ $0.timeRangeValue }) where range.containsTime(time) {
      if (range.end - time).seconds >= 4 { return true }
    }
    if now >= nextCheck {
      budget = item.status == .readyToPlay ? 6 * CinemaWire.chunk : CinemaWire.chunk
      nextCheck = now.advanced(by: .milliseconds(150))
    }
    return budget <= 0
  }

  private func checkLater() {
    guard refill == nil, link != nil else { return }
    refill = Task { [weak self] in
      do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
      self?.refill = nil
      self?.pump()
    }
  }

  private func pump() {
    for request in pending.reversed() where !request.isCancelled && !request.isFinished {
      guard let data = request.dataRequest else { continue }
      let start = data.requestedOffset
      guard start >= 0, start <= size, data.requestedLength >= 0 else {
        request.finishLoading(with: URLError(.badServerResponse))
        continue
      }
      let end = data.requestsAllDataToEndOfResource ? size : start + min(size - start, Int64(data.requestedLength))
      var at = max(start, data.currentOffset)
      while at < end {
        if at - start >= 4 * CinemaWire.chunk && shouldWait() {
          checkLater()
          break
        }
        let offset = at - at % CinemaWire.chunk
        guard let block = cache[offset] else {
          ask(offset)
          let next = offset + CinemaWire.chunk
          if next < end && cache[next] == nil { ask(next) }
          break
        }
        let index = Int(at - offset)
        let count = min(block.count - index, Int(end - at))
        guard count > 0 else { break }
        data.respond(with: block.subdata(in: index..<(index + count)))
        budget -= Int64(count)
        at += Int64(count)
      }
      if at >= end && !request.isCancelled && !request.isFinished { request.finishLoading() }
    }
    pending.removeAll { $0.isCancelled || $0.isFinished }
  }
}

@MainActor private final class CinemaRoom: NSObject, ObservableObject {
  enum Stage { case choose, loading, preview, search, waiting, playing, failed }
  @Published var stage = Stage.choose
  @Published var status = ""
  @Published var player: AVPlayer?
  @Published var found: Set<String> = []
  @Published var invitation: String?
  @Published private(set) var approved = false
  // A prepared local Bluetooth file and a Wi-Fi player still buffering its
  // first block are not yet viewable. Only a previously started viewer may
  // stay over the last frame while its host reconnects.
  private var viewerStarted = false
  var viewerPlayer: AVPlayer? {
    guard !host, viewerStarted, stage == .playing || (approved && stage == .waiting) else { return nil }
    return player
  }
  private var savedTicket: CinemaTicket?
  private var viewerID: Data?
  private var stream: CinemaStream?
  private var retryTask: Task<Void, Never>?
  private var resumePlaying = false
  private var attempts = 0
  private var playingSince = ContinuousClock.now
  private var lastSeek: ContinuousClock.Instant?
  private var lastTraffic = ContinuousClock.now
  private(set) var code = ""
  private(set) var host = false
  private var file: CinemaFile?
  private var duration = 0.0
  private var loop: Task<Void, Never>?
  private var lastTick = ContinuousClock.now
  private var connecting: Task<Void, Never>?
  @Published var invitationText: String?
  private(set) var canRetryWiFi = false
  private var listener: NWListener?
  private var browser: NWBrowser?
  private var link: NWConnection?
  private var exchange: Task<Void, Never>?
  private var clockPending = false
  private let networkQueue = DispatchQueue(label: "org.pstpn.corona.cinema")
  private var bluetooth: CinemaBluetooth?
  private let service = "_corona-film._tcp"

  func prepare(_ movie: CinemaFile?) async {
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
    stage = .preview
  }

  func start(host: Bool, bluetooth: Bool) {
    canRetryWiFi = false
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
    if host { advertise() }
  }

  func join(_ code: String) {
    guard stage == .search, let bluetooth else { return }
    bluetooth.join(code)
    stage = .waiting
    status = localCopy("Joining nearby…")
    deadline(seconds: 45)
  }

  private func deadline(seconds: Int) {
    connecting?.cancel()
    connecting = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
      guard let self else { return }
      if host && stage == .search {
        resetCandidate()
      } else if stage == .waiting {
        fail(localCopy("No response from the other phone. Try again nearby."))
      }
    }
  }

  private func advertise() {
    guard let ticket = CinemaTicket(number: code) else { return fail() }
    do {
      let server = try NWListener(using: ticket.parameters())
      server.service = .init(name: "Cinema-" + code, type: service)
      listener = server
      server.stateUpdateHandler = { [weak self, weak server] state in
        Task { @MainActor [weak self] in
          guard let self, let server, listener === server else { return }
          switch state {
          case .ready: invitationText = ticket.text
          case .failed: fail(localCopy("Check Wi-Fi and allow Local Network access for Corona."))
          default: break
          }
        }
      }
      server.newConnectionHandler = { [weak self, weak server] connection in
        Task { @MainActor [weak self] in
          guard let self, let server, listener === server, link == nil,
            stage == .search || (approved && stage == .waiting)
          else {
            connection.cancel()
            return
          }
          attach(connection)
        }
      }
      server.start(queue: networkQueue)
    } catch { fail(localCopy("Check Wi-Fi and allow Local Network access for Corona.")) }
  }

  func scan(_ text: String) {
    guard !host, stage == .search, bluetooth == nil else { return }
    guard let ticket = CinemaTicket(text) else {
      return fail(localCopy("Scan the QR code on the host’s movie screen."))
    }
    savedTicket = ticket
    viewerID = CinemaTicket(number: code)?.key
    browse(ticket)
  }

  private func browse(_ ticket: CinemaTicket) {
    stage = .waiting
    status = approved ? localCopy("Reconnecting…") : localCopy("Looking for a screening…")
    deadline(seconds: 30)
    let params = NWParameters()
    params.includePeerToPeer = true
    let search = NWBrowser(for: .bonjour(type: service, domain: nil), using: params)
    browser = search
    search.stateUpdateHandler = { [weak self, weak search] state in
      Task { @MainActor [weak self] in
        guard let self, let search, browser === search else { return }
        if case .failed = state { fail(localCopy("Check Wi-Fi and allow Local Network access for Corona.")) }
      }
    }
    search.browseResultsChangedHandler = { [weak self, weak search] results, _ in
      Task { @MainActor [weak self] in
        guard let self, let search, browser === search, link == nil else { return }
        for item in results {
          if case .service(let name, _, _, _) = item.endpoint, name == "Cinema-" + ticket.number {
            status = localCopy("Joining nearby…")
            attach(NWConnection(to: item.endpoint, using: ticket.parameters()))
            return
          }
        }
      }
    }
    search.start(queue: networkQueue)
  }

  private func attach(_ connection: NWConnection) {
    link = connection
    deadline(seconds: 25)
    connection.stateUpdateHandler = { [weak self, weak connection] state in
      Task { @MainActor [weak self] in
        guard let self, let connection, link === connection else { return }
        switch state {
        case .ready:
          guard exchange == nil else { return }
          browser?.cancel()
          browser = nil
          if host { readInvitation(connection) } else { readMovie(connection) }
        case .failed: lost(connection)
        default: break
        }
      }
    }
    connection.start(queue: networkQueue)
  }

  private func resetCandidate() {
    connecting?.cancel()
    exchange?.cancel()
    exchange = nil
    link?.cancel()
    link = nil
    invitation = nil
    status = localCopy("Looking for a viewer…")
  }

  private func readInvitation(_ connection: NWConnection) {
    exchange = Task { [weak self] in
      do {
        let bytes = try await CinemaWire.read(38, on: connection)
        guard let self, link === connection else { return }
        let credential = Data(bytes.suffix(32))
        if approved {
          guard credential == viewerID else { return lost(connection) }
          serve(connection)
          return
        }
        viewerID = credential
        let number = String(decoding: bytes.prefix(6), as: UTF8.self)
        guard cinemaCode(number) else { return resetCandidate() }
        invitation = number
        status = localCopy("Check the viewer number before sending the video.")
        deadline(seconds: 40)
      } catch {
        if let self, link === connection { lost(connection) }
      }
    }
  }

  func accept(_ yes: Bool) {
    guard host, stage == .search, invitation != nil, let connection = link, file != nil else { return }
    invitation = nil
    guard yes else {
      exchange = Task { [weak self] in
        try? await CinemaWire.send(Data(repeating: 0, count: 10), on: connection)
        if let self, link === connection { resetCandidate() }
      }
      return
    }
    approved = true
    resumePlaying = true
    invitationText = nil
    serve(connection)
  }

  private func serve(_ connection: NWConnection) {
    guard let file, approved else { return }
    stage = .waiting
    status = localCopy("Opening the video…")
    deadline(seconds: 45)
    exchange = Task { [weak self] in
      do {
        let handle = try FileHandle(forReadingFrom: file.url)
        defer { try? handle.close() }
        let length = try handle.seekToEnd()
        let header = try CinemaWire.header(ext: file.url.pathExtension, size: length)
        try await CinemaWire.send(header, on: connection)
        while !Task.isCancelled {
          let frame = try await CinemaWire.read(10, on: connection)
          guard let self, link === connection else { return }
          lastTraffic = .now
          if frame.first == 0 {
            if stage == .waiting { connected() }
          } else if frame.first == 2 {
            try await CinemaWire.reply(to: frame, size: Int64(length), handle: handle, connection: connection)
          } else if frame.first != 3 {
            throw URLError(.badServerResponse)
          }
        }
      } catch {
        if let self, link === connection { lost(connection) }
      }
    }
  }

  private func readMovie(_ connection: NWConnection) {
    status = approved ? localCopy("Reconnecting…") : localCopy("Waiting for the host to accept…")
    deadline(seconds: 50)
    let number = code
    guard let viewerID else { return fail() }
    exchange = Task { [weak self] in
      do {
        try await CinemaWire.send(Data(number.utf8) + viewerID, on: connection)
        let header = try await CinemaWire.read(10, on: connection)
        guard let self, link === connection else { return }
        if header == Data(repeating: 0, count: 10) { return fail(localCopy("The host declined the request.")) }
        let (ext, size) = try CinemaWire.metadata(header)
        guard size <= 1 << 53 else { return fail() }
        approved = true
        status = localCopy("Opening the video…")
        deadline(seconds: 40)
        let stream = self.stream ?? CinemaStream(ext: ext, size: size)
        guard stream.ext == ext, stream.size == size else { return fail() }
        self.stream = stream
        stream.interrupted = { [weak self] c in self?.lost(c) }
        stream.ready = { [weak self] in self?.viewerReady() }
        stream.failed = { [weak self] in self?.fail(localCopy("This recording could not be opened.")) }
        stream.attach(connection)
        if player == nil { player = stream.makePlayer() } else { viewerReady() }
        while !Task.isCancelled {
          let frame = try await CinemaWire.read(10, on: connection)
          guard link === connection else { return }
          lastTraffic = .now
          if frame.first == 2 {
            let range = try CinemaWire.block(frame, size: size)
            let bytes = try await CinemaWire.read(range.length, on: connection)
            guard link === connection else { return }
            try stream.accept(bytes, at: range.offset)
          } else {
            receive(frame)
          }
        }
      } catch {
        if let self, link === connection { lost(connection) }
      }
    }
  }

  private func viewerReady() {
    guard let connection = link, stream?.link === connection, stage == .waiting, !host,
      let item = player?.currentItem, item.status == .readyToPlay
    else { return }
    let seconds = item.duration.seconds
    guard seconds.isFinite, seconds > 0 else { return fail(localCopy("This recording could not be opened.")) }
    duration = seconds
    connected()
    connection.send(
      content: Data(repeating: 0, count: 10),
      completion: .contentProcessed { [weak self] error in
        if error != nil { Task { @MainActor [weak self] in self?.lost(connection) } }
      })
  }

  // Keep the approved peer, file, player and byte cache during short outages.
  // A new viewer must scan a fresh ticket and obtain approval.
  private func lost(_ connection: NWConnection) {
    guard link === connection else { return }
    guard approved else {
      if host && stage == .search { return resetCandidate() }
      return fail(localCopy("Wi-Fi connection lost. Keep both apps open and retry."))
    }
    if stage == .playing && ContinuousClock.now - playingSince > .seconds(15) { attempts = 0 }
    if host && stage == .playing { resumePlaying = player?.rate != 0 }
    player?.pause()
    loop?.cancel()
    loop = nil
    stream?.attach(nil)
    exchange?.cancel()
    exchange = nil
    link = nil
    connection.cancel()
    clockPending = false
    stage = .waiting
    status = localCopy("Reconnecting…")
    attempts += 1
    guard attempts <= 4 else { return fail(localCopy("No response from the other phone. Try again nearby.")) }
    deadline(seconds: 30)
    if !host, let ticket = savedTicket {
      retryTask?.cancel()
      let delay = 800 * attempts
      retryTask = Task { [weak self] in
        do { try await Task.sleep(for: .milliseconds(delay)) } catch { return }
        guard let self, stage == .waiting, link == nil else { return }
        browse(ticket)
      }
    }
  }

  func connected() {
    guard stage == .waiting || stage == .search else { return }
    lastTraffic = .now
    status = host ? "" : localCopy("Host controls playback")
    viewerStarted = !host
    stage = .playing
    playingSince = .now
    lastSeek = nil
    connecting?.cancel()
    lastTick = .now
    if host && resumePlaying {
      player?.play()
      resumePlaying = false
    }
    loop = Task { [weak self] in
      while !Task.isCancelled {
        guard let self else { break }
        if let link, ContinuousClock.now - lastTraffic > .seconds(6) {
          lost(link)
          return
        }
        if host {
          sendClock()
        } else {
          if ContinuousClock.now - lastTick > .seconds(3) { player?.pause() }
          if let link, !clockPending {
            clockPending = true
            link.send(
              content: Data(repeating: 3, count: 10),
              completion: .contentProcessed { [weak self] error in
                Task { @MainActor [weak self] in
                  guard let self, self.link === link else { return }
                  clockPending = false
                  if error != nil { lost(link) }
                }
              })
          }
        }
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
    } else if let connection = link, !clockPending {
      clockPending = true
      connection.send(
        content: tick.data,
        completion: .contentProcessed { [weak self] error in
          Task { @MainActor [weak self] in
            guard let self, link === connection else { return }
            clockPending = false
            if error != nil { lost(connection) }
          }
        })
    }
  }

  func receive(_ data: Data) {
    guard stage == .playing, !host, let player, let tick = CinemaTick(data) else { return }
    lastTick = .now
    guard abs(duration - tick.duration) < 0.5 else {
      return fail(localCopy("Choose the same recording on both phones."))
    }
    let gap = tick.position - player.currentTime().seconds
    // Let an outstanding seek decode instead of invalidating it on every tick.
    let maySeek = lastSeek.map { ContinuousClock.now - $0 >= .milliseconds(850) } ?? true
    if (maySeek || !tick.playing) && abs(gap) > (tick.playing ? 0.32 : 0.06)
      && (player.timeControlStatus != .waitingToPlayAtSpecifiedRate || !tick.playing || abs(gap) > 3)
    {
      let target = CMTime(seconds: min(tick.position, duration), preferredTimescale: 600)
      lastSeek = .now
      player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero)
    }
    if !tick.playing { player.pause() } else if player.rate == 0 { player.play() }
  }

  func fail(_ message: String? = nil) {
    let retry = bluetooth == nil && (listener != nil || link != nil || browser != nil) && (!host || file != nil)
    stop(keepMovie: retry && host)
    canRetryWiFi = retry
    status = message ?? localCopy("Connection ended. Open the screening again.")
    stage = .failed
  }

  func retryWiFi() {
    let presenting = host
    stop(keepMovie: presenting)
    start(host: presenting, bluetooth: false)
  }

  func cancelWaiting() {
    let reuse = host && file != nil
    stop(keepMovie: reuse)
    if reuse { stage = .preview }
  }

  func stop(keepMovie: Bool = false) {
    exchange?.cancel()
    exchange = nil
    clockPending = false
    canRetryWiFi = false
    connecting?.cancel()
    connecting = nil
    loop?.cancel()
    loop = nil
    retryTask?.cancel()
    retryTask = nil
    savedTicket = nil
    viewerID = nil
    approved = false
    viewerStarted = false
    attempts = 0
    resumePlaying = false
    stream?.close()
    stream = nil
    bluetooth?.stop()
    bluetooth = nil
    invitation = nil
    invitationText = nil
    browser?.cancel()
    browser = nil
    listener?.cancel()
    listener = nil
    link?.cancel()
    link = nil
    found.removeAll()
    player?.pause()
    if !keepMovie {
      player = nil
      file?.discard()
      file = nil
    }
    status = ""
    stage = .choose
  }
}

private func cinemaCode(_ value: String) -> Bool {
  value.utf8.count == 6 && value.utf8.allSatisfy { (48...57).contains($0) }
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
