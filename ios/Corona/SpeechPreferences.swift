import AVFoundation
import CoreText
import SwiftUI

private enum Sun {
  static func color(_ rgb: Int) -> Color {
    Color(red: Double(rgb >> 16) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
  }

  static let ink = color(0x271005)
  static let button = color(0x291108)
  static let paper = color(0xfff3df)
  static let fill = color(0x713312)
}

// Resolve the bundled variable fonts only here. No process-wide registration
// or changes to the type used by the rest of the app.
private struct SpeechTitle: View {
  @ScaledMetric(relativeTo: .largeTitle) private var scale = 1.0
  let size: CGFloat

  private static let voice = descriptor("Manrope", weight: 740)
  private static let text = descriptor("PlayfairDisplay-Italic", weight: 600)

  private static func descriptor(_ file: String, weight: CGFloat) -> CTFontDescriptor? {
    guard let url = Bundle.main.url(forResource: file, withExtension: "ttf", subdirectory: "speech"),
      let fonts = CTFontManagerCreateFontDescriptorsFromURL(url as CFURL) as? [CTFontDescriptor],
      let font = fonts.first
    else { return nil }
    return CTFontDescriptorCreateCopyWithVariation(font, NSNumber(value: 0x7767_6874), weight)  // wght
  }

  var body: some View {
    let point = size * min(scale, 1.18)
    let voice = Self.voice.map { Font(CTFontCreateWithFontDescriptor($0, point, nil)) }
    let text = Self.text.map { Font(CTFontCreateWithFontDescriptor($0, point * 1.075, nil)) }
    VStack(alignment: .leading, spacing: 0) {
      Text(localCopy("Voice"))
        .font(voice ?? .system(size: point, weight: .bold))
        .tracking(-0.047 * point).fixedSize(horizontal: false, vertical: true).frame(height: point)
      Text(localCopy("to text"))
        .font(text ?? .system(size: point, weight: .semibold, design: .serif).italic())
        .tracking(-0.043 * point).fixedSize(horizontal: false, vertical: true).frame(height: point * 1.06)
    }
    .lineLimit(1).minimumScaleFactor(0.68)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(localCopy("Voice to text")).accessibilityAddTraits(.isHeader)
  }
}

private struct SunBackground: View {
  // One small, seamless tile. The grain stays still as the silk moves.
  private static let grain: CGImage? = {
    var seed: UInt32 = 217
    let bytes = (0..<(128 * 128)).map { _ -> UInt8 in
      seed = seed &* 1_664_525 &+ 1_013_904_223
      return UInt8(seed >> 24)
    }
    guard let data = CGDataProvider(data: Data(bytes) as CFData) else { return nil }
    return CGImage(
      width: 128, height: 128, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: 128,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: [], provider: data,
      decode: nil, shouldInterpolate: false, intent: .defaultIntent)
  }()

  var body: some View {
    LinearGradient(
      stops: [
        .init(color: Sun.color(0xffc068), location: 0), .init(color: Sun.color(0xff892f), location: 0.32),
        .init(color: Sun.color(0xfd5b14), location: 0.625), .init(color: Sun.color(0xff9647), location: 1),
      ],
      startPoint: UnitPoint(x: -0.07, y: -0.05), endPoint: UnitPoint(x: 1.07, y: 1.05)
    )
    .overlay {
      if let grain = Self.grain {
        Image(decorative: grain, scale: 1).resizable(resizingMode: .tile)
          .blendMode(.overlay).opacity(0.048)
      }
    }
    .ignoresSafeArea().accessibilityHidden(true)
  }
}

@MainActor @Observable private final class SpeechExample {
  private let playback = SpokenPlayback()
  private var player: AVAudioPlayer?
  private(set) var playing = false

  func toggle(onFailure: @escaping () -> Void) throws {
    if playback.requested {
      releaseAudio()
      return
    }
    let file = Bundle.main.preferredLocalizations.first?.hasPrefix("ru") == true ? "sample-ru" : "sample-en"
    guard let url = Bundle.main.url(forResource: file, withExtension: "mp3", subdirectory: "speech")
    else { throw CocoaError(.fileNoSuchFile) }
    let sound = try player ?? AVAudioPlayer(contentsOf: url)
    player = sound
    sound.isMeteringEnabled = true
    playback.start(sound) { [weak self] started in
      if started { self?.playing = true } else { onFailure() }
    }
  }

  func followPlayback() async {
    guard playing, let player else { return }
    while player.isPlaying {
      do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
    }
    if playing && self.player === player { stop() }
  }

  func stop() {
    releaseAudio()
    player = nil
  }

  private func releaseAudio() {
    playing = false
    playback.cancel()
  }

  func level() -> Double {
    guard playing, let player else { return 0 }
    player.updateMeters()
    return pow(10, Double(player.averagePower(forChannel: 0)) / 40)
  }
}

private struct SpeechSilk: View {
  @Environment(\.accessibilityReduceMotion) private var reduced
  @Environment(\.scenePhase) private var phase
  @State private var entered = Date()
  @State private var stopped: Date?
  let example: SpeechExample
  let wide, active: Bool

  private static let surface = Gradient(stops: [
    .init(color: Sun.color(0xfff2c4), location: 0), .init(color: Sun.color(0xffbf65), location: 0.07),
    .init(color: Sun.color(0xff7b13), location: 0.34), .init(color: Sun.color(0xf14900), location: 0.58),
    .init(color: Sun.color(0xb82b00), location: 0.83), .init(color: Sun.color(0xfc5a06), location: 0.96),
    .init(color: Sun.color(0xffb34e), location: 1),
  ])

  private static let rim = Gradient(stops: [
    .init(color: Sun.color(0xffffdf), location: 0), .init(color: Sun.color(0xffde87), location: 0.15),
    .init(color: Sun.color(0xff9b46), location: 0.46), .init(color: Sun.color(0xffc079), location: 0.76),
    .init(color: Sun.color(0xffb54f), location: 1),
  ])

  var body: some View {
    let paused = reduced || phase != .active || !active
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: paused)) { tick in
      let time = reduced ? 1.8 : max(0, (stopped ?? tick.date).timeIntervalSince(entered))
      let level = paused ? 0 : example.level()
      Canvas(rendersAsynchronously: true) { context, size in
        Self.draw(context, size: size, time: time, energy: level, wide: wide)
      }
    }
    .onChange(of: paused, initial: true) { wasPaused, paused in
      if paused {
        // An initially inactive scene should show a settled fold, not
        // the first frame of the entrance.
        stopped = wasPaused ? entered.addingTimeInterval(1.8) : Date()
      } else if let stopped {
        entered.addTimeInterval(Date().timeIntervalSince(stopped))
        self.stopped = nil
      }
    }
    .accessibilityHidden(true).allowsHitTesting(false)
  }

  private static func draw(_ context: GraphicsContext, size: CGSize, time: Double, energy: Double, wide: Bool) {
    let w = size.width
    let h = size.height
    let radius = min(0.335 * w, 0.355 * h)
    guard radius > 0 else { return }
    let arrival = 1 - pow(max(0, 1 - time / 0.74), 3)
    let sway = 0.13 * sin(time * 0.8)
    let variation = 0.6 * cos(time * 0.55)
    var shadow = context
    shadow.translateBy(x: w * 0.54, y: h * 0.832)
    shadow.scaleBy(x: 1, y: 0.17)
    let reach = w * 0.43
    shadow.fill(
      Path(ellipseIn: CGRect(x: -reach, y: -reach, width: 2 * reach, height: 2 * reach)),
      with: .radialGradient(
        Gradient(colors: [Sun.color(0x7c1d09).opacity(0.23 * arrival), Sun.color(0x932e03).opacity(0)]),
        center: .zero, startRadius: 0, endRadius: reach))

    // Paint the folds in order. Each translucent cross-section tints the
    // preceding one, with the brightest reflection on its upper rim.
    for i in 0..<82 {
      let u = Double(i) / 81
      let t = u * .pi * 2
      let shape = sin(.pi * u)
      let tilt = -0.42 + 0.69 * cos(1.47 * t + time * 0.48) + sway
      let taper = wide ? 1 - 0.97 * pow(max(0, (u - 0.71) / 0.29), 2) : 1
      let envelope = (0.33 + 0.71 * pow(shape, 0.84) + 0.13 * sin(t * 2.7 + time * 1.14)) * taper
      let pulse = 1 + energy * 0.11 * cos(2 * t + time * 6.8)
      let length = radius * envelope * (0.8 + 0.21 * arrival) * pulse
      let breadth = (0.27 + 0.14 * sin(t * 1.5 + time * 0.47 + 1.6)) * length
      let x = w * ((wide ? 0.419 : 0.51) + (u - 0.5) * (wide ? 1.035 : 1.19))
      let bend = radius * (0.27 * sin(1.25 * t + variation) + 0.045 * cos(2 * t - time * 0.3) - 0.65 * (u - 0.5))
      let room = max(2, h * 0.468 - hypot(length * cos(tilt), breadth * sin(tilt)))
      var fold = context
      fold.translateBy(x: x, y: 0.5 * h + room * tanh(bend / room))
      fold.rotate(by: .radians(tilt + 0.55 * (1 - arrival)))
      let oval = Path(ellipseIn: CGRect(x: -breadth, y: -length, width: 2 * breadth, height: 2 * length))
      fold.opacity = 0.38 + 0.21 * shape
      fold.fill(
        oval,
        with: .linearGradient(
          surface, startPoint: CGPoint(x: -breadth, y: -length), endPoint: CGPoint(x: breadth * 0.95, y: length)))
      fold.opacity = 0.65 + 0.35 * pow(sin(t + time * 0.68), 2)
      fold.stroke(
        oval,
        with: .linearGradient(
          rim, startPoint: CGPoint(x: -0.6 * breadth, y: -length), endPoint: CGPoint(x: breadth, y: length)),
        lineWidth: 1.34 + 0.69 * cos(t * 1.9 + time * 0.79))

      var low = Path()
      var high = Path()
      low.addArc(
        center: .zero, radius: 1, startAngle: .radians(.pi * 0.12), endAngle: .radians(.pi * 0.93),
        clockwise: false, transform: CGAffineTransform(scaleX: breadth * 0.96, y: length * 0.982))
      high.addArc(
        center: .zero, radius: 1, startAngle: .radians(.pi * 1.28), endAngle: .radians(.pi * 1.72),
        clockwise: false, transform: CGAffineTransform(scaleX: breadth * 0.98, y: length * 0.994))
      fold.opacity = 0.29
      fold.stroke(low, with: .color(Sun.color(0x872300)), lineWidth: 0.62)
      fold.opacity = 0.4 + 0.53 * pow(sin(t * 1.27 - time), 6)
      fold.stroke(high, with: .color(Sun.color(0xfff9d1)), lineWidth: 1.32)
    }
  }
}

struct SpeechPreferences: View {
  @EnvironmentObject private var hub: Hub
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var phase
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var reduced
  @ScaledMetric(relativeTo: .title3) private var sampleSize: CGFloat = 20
  @State private var accountEngine = SpeechEngine()
  @State private var example = SpeechExample()
  @State private var operation: SpeechEngine.Operation?
  @State private var installed = false
  @State private var progress = 0
  @State private var problem: String?
  @State private var info = false
  @State private var confirm = false
  @State private var started = false
  var conversation: VoiceNotes? = nil
  var onInstalled: (() -> Void)? = nil

  // Installation leaves a verified, initialized recognizer in the worker.
  // Reuse it for the original clip instead of unpacking the model twice.
  private var engine: SpeechEngine { conversation?.engine ?? accountEngine }
  private var calling: Bool { hub.call != nil || hub.incoming != nil }
  private var downloading: Bool { operation == .install }

  private func run(_ action: SpeechEngine.Operation) {
    operation = action
    progress = 0
    problem = nil
    engine.run(action) { event in
      switch event.type {
      case "download": progress = event.percent ?? 0
      case "installed":
        operation = nil
        installed = true
        if action == .install {
          example.stop()
          AccessibilityNotification.Announcement(localCopy("You can read voice messages now.")).post()
          onInstalled?()
        }
      case "cleared", "missing":
        operation = nil
        installed = false
        if action == .forget { AccessibilityNotification.Announcement(localCopy("Speech pack removed")).post() }
      case "error":
        operation = nil
        problem =
          action == .forget
          ? localCopy("Couldn’t remove the speech pack.") : TranscriptState.message(event.code ?? "engine")
      default: break
      }
    }
  }

  private func close() {
    example.stop()
    engine.close()
    dismiss()
  }

  private func usePack() {
    if downloading {
      engine.cancel()
      operation = nil
      progress = 0
    } else if installed {
      close()
    } else {
      example.stop()
      run(.install)
    }
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      GeometryReader { area in
        let size = area.size
        let wide = size.width >= 520 && size.width > size.height
        ScrollView {
          if wide {
            HStack(spacing: 0) {
              SpeechSilk(example: example, wide: true, active: !info)
                .frame(width: size.width * 0.51, height: min(size.height, size.width * 0.48))
              VStack(alignment: .leading, spacing: max(14, size.height * 0.065)) {
                SpeechTitle(size: min(94, size.width * 0.075, max(37, size.height * 0.17)))
                controls(width: size.width * 0.43, compact: true)
              }
              .padding(.trailing, size.width * 0.04).padding(.bottom, 12)
              .frame(maxWidth: 480)
            }
            .frame(minHeight: size.height)
          } else {
            let inset = max(18, size.width * 0.063, (size.width - 540) / 2)
            let compact = size.height < 580
            VStack(alignment: .leading, spacing: 0) {
              SpeechTitle(size: min(96, size.width * 0.19, max(44, size.height * 0.109)))
                .padding(.horizontal, inset).padding(.top, compact ? 10 : 24)
              SpeechSilk(example: example, wide: false, active: !info)
                .frame(minHeight: 140, maxHeight: .infinity)
              controls(width: size.width - 2 * inset, compact: compact)
                .padding(.horizontal, inset).padding(.bottom, compact ? 12 : 24)
            }
            .frame(minHeight: size.height)
          }
        }
        .scrollBounceBehavior(.basedOnSize)
      }
    }
    .foregroundStyle(Sun.ink)
    .buttonStyle(TouchFeedback())
    .background(SunBackground())
    .navigationTitle(localCopy("Voice to text")).toolbar(.hidden, for: .navigationBar)
    .preferredColorScheme(.light)
    .tint(Sun.ink)
    .accessibilityAction(.escape, close)
    .overlay(alignment: .top) { CallBanner().environment(\.colorScheme, .dark) }
    .sheet(isPresented: $info) { information }
    .onAppear {
      guard !started else { return }
      started = true
      if onInstalled == nil { run(.status) }
    }
    .onDisappear {
      example.stop()
      if !info && (conversation == nil || !installed) { engine.close() }
    }
    .onChange(of: phase) { _, value in if value != .active { example.stop() } }
    .onChange(of: calling) { _, value in
      if value {
        example.stop()
        info = false
      }
    }
    .onChange(of: hub.call != nil && !hub.minimized) { _, active in if active { close() } }
    .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in
      example.stop()
    }
    .onChange(of: problem) { _, message in
      if let message { AccessibilityNotification.Announcement(message).post() }
    }
    .task(id: example.playing) { await example.followPlayback() }
  }

  private var header: some View {
    HStack {
      Button(action: close) {
        HStack(spacing: 6) {
          Image(systemName: "chevron.backward")
          Text(localCopy(onInstalled == nil ? "Account" : "Open chat"))
        }
        .font(.callout.weight(.medium))
        .frame(minWidth: CoronaStyle.minimumTarget, minHeight: CoronaStyle.minimumTarget)
      }
      .keyboardShortcut(.cancelAction).accessibilityIdentifier("speech.back")
      Spacer()
      Button {
        example.stop()
        info = true
      } label: {
        Image(systemName: "info.circle").font(.title3)
          .frame(width: CoronaStyle.minimumTarget, height: CoronaStyle.minimumTarget)
      }
      .accessibilityLabel(localCopy("About transcription")).accessibilityIdentifier("speech.info")
    }
    .padding(.leading, 20).padding(.trailing, 16).padding(.top, 6)
  }

  private func controls(width: CGFloat, compact: Bool) -> some View {
    let stacked = type >= .accessibility2 && width < 400
    let sampleLayout =
      stacked
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
      : AnyLayout(HStackLayout(spacing: width < 300 ? 12 : 16))
    return VStack(alignment: .leading, spacing: compact ? 16 : 40) {
      Button {
        guard !calling else { return }
        let failed = {
          example.stop()
          problem = localCopy("This recording could not be opened.")
        }
        do { try example.toggle(onFailure: failed) } catch { failed() }
      } label: {
        sampleLayout {
          PlaybackGlyph(running: example.playing, ink: Sun.ink)
            .frame(width: 46, height: 46)
            .background(Sun.color(0xffecd5), in: Circle())
            .shadow(color: Sun.color(0xa54013).opacity(0.16), radius: 6, y: 5)
          Text(localCopy("Meet me at seven?"))
            .font(.system(size: width < 315 ? sampleSize * 0.9 : sampleSize, weight: .semibold))
            .tracking(-0.4).multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .buttonStyle(PlaybackFeedback())
      .disabled(calling)
      .accessibilityLabel(localCopy(example.playing ? "Pause example" : "Play example"))
      .accessibilityValue(localCopy("Meet me at seven?"))
      .accessibilityIdentifier("speech.example")
      VStack(spacing: 12) {
        if let problem {
          Text(problem).font(.body.weight(.medium)).fixedSize(horizontal: false, vertical: true)
        }
        packButton
      }
    }
  }

  private var packButton: some View {
    let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 6)) : AnyLayout(HStackLayout(spacing: 10))
    return Button(action: usePack) {
      layout {
        if downloading {
          if !type.isAccessibilitySize { Image(systemName: "xmark") }
          Text(localCopy("Cancel"))
          Text("\(progress)%").monospacedDigit()
        } else if operation != nil {
          ProgressView().tint(Sun.paper).accessibilityLabel(localCopy("Loading…"))
        } else if installed {
          Label(localCopy("Done"), systemImage: "checkmark")
        } else {
          if !type.isAccessibilitySize { Image(systemName: "arrow.down.to.line") }
          Text(localCopy("Download pack · 39 MB"))
        }
      }
      .font(.headline).foregroundStyle(Sun.paper)
      .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 18).padding(.vertical, 12)
      .frame(maxWidth: .infinity, minHeight: 56)
      .background {
        Sun.button.overlay(alignment: .leading) {
          if downloading {
            Sun.fill.scaleEffect(x: Double(progress) / 100, anchor: .leading)
              .animation(reduced ? nil : .easeOut(duration: CoronaStyle.response), value: progress)
          }
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
    }
    .disabled(operation != nil && !downloading)
    .accessibilityIdentifier("speech.pack")
    .accessibilityLabel(
      localCopy(
        downloading ? "Cancel download" : operation != nil ? "Loading…" : installed ? "Done" : "Download pack · 39 MB"
      )
    )
    .accessibilityValue(downloading ? "\(progress)%" : installed ? localCopy("The pack is on this device.") : "")
  }

  private var information: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          Label(localCopy("Russian, English and Ukrainian."), systemImage: "globe")
          Label(localCopy("Recognition runs on this device."), systemImage: "checkmark.shield")
          Label(localCopy("Only the language pack downloads from GitHub."), systemImage: "arrow.down.circle")
          HStack {
            Text(localCopy("Speech pack"))
            Spacer()
            Text(localCopy("39 MB")).monospacedDigit()
          }.font(.headline)
          if installed {
            Label(localCopy("The pack is on this device."), systemImage: "checkmark")
            Button(localCopy("Remove speech pack"), role: .destructive) { confirm = true }
              .frame(minHeight: CoronaStyle.minimumTarget)
              .confirmationDialog(
                localCopy("Remove the speech pack from this device?"), isPresented: $confirm, titleVisibility: .visible
              ) {
                Button(localCopy("Remove"), role: .destructive) {
                  info = false
                  run(.forget)
                }
              }
          }
        }
        .frame(maxWidth: 540, alignment: .leading)
        .padding(24)
      }
      .navigationTitle(localCopy("About transcription")).navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button(localCopy("Done")) { info = false } }
      }
    }
    .presentationDetents(type.isAccessibilitySize ? [.large] : [.medium, .large])
    .presentationDragIndicator(.visible)
  }
}
