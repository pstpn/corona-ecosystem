@preconcurrency import AVFoundation
import AVKit
import CoreImage
import WebKit
import os

enum CaptureSlot {
  case ready(Int)
  case busy
  case wait(TimeInterval)
}

// ScreenCaptureKit may deliver one changed frame followed only by idle
// notifications. Keep at most that latest sample on the capture queue.
// Compression starts only after the previous decode has returned its slot.
struct ScreenMailbox<Frame> {
  private var pending: Frame?
  private var closed = false
  private var scheduled = false

  mutating func put(_ frame: Frame) {
    if !closed { pending = frame }
  }

  mutating func take(reserve: () -> CaptureSlot, schedule: (TimeInterval) -> Void) -> (Frame, Int)? {
    guard let frame = pending else { return nil }
    switch reserve() {
    case .ready(let generation):
      pending = nil
      return (frame, generation)
    case .wait(let delay):
      if !scheduled {
        scheduled = true
        schedule(delay)
      }
    case .busy:
      break  // The pending decode wakes the queue.
    }
    return nil
  }

  mutating func wake() { scheduled = false }

  mutating func clear() { pending = nil }

  mutating func close() {
    closed = true
    clear()
  }
}

// The camera can only use the current sample. A screen can wait for an
// exact deadline because its mailbox holds the most recent image.
enum CaptureKind: String, Sendable {
  case camera, screen
}

struct CaptureClock: Sendable {
  private var deadline: TimeInterval?
  private var compact = false

  mutating func delay(at now: TimeInterval, for kind: CaptureKind, compactCamera: Bool = false) -> TimeInterval {
    if compact != compactCamera {
      compact = compactCamera
      deadline = nil
    }
    let interval = kind == .camera && !compact ? 1.0 / 24 : 1.0 / 12
    let allowance = kind == .camera ? 0.002 : 0
    // Camera timestamps may be rounded or restart after an interruption.
    // Keep an absolute cadence so a small tolerance cannot accumulate.
    if let target = deadline, target - now <= 2 * interval, now - target < interval {
      if target - now > allowance { return target - now }
      // Camera timestamps are already paced by the sensor. Rounding
      // a delayed 30 Hz sample up again would drop extra frames.
      deadline = kind == .camera ? target + interval : max(target + interval, now + interval / 2)
    } else {
      deadline = now + interval
    }
    return 0
  }
}

// Only used by the serial camera output queue. Compact frames still
// exceed the 180p camera sent during a large presentation.
struct CameraFrameEncoder {
  private let context = CIContext(options: [.cacheIntermediates: false])
  private let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
  private let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)

  func encode(_ source: CIImage, compact: Bool) -> (jpeg: String?, reduction: Int) {
    let width = Int(source.extent.width)
    let height = Int(source.extent.height)
    let half = compact && min(width, height) >= 480 && width.isMultiple(of: 2) && height.isMultiple(of: 2)
    let image = half ? source.transformed(by: CGAffineTransform(scaleX: 0.5, y: 0.5)) : source
    let data = context.jpegRepresentation(of: image, colorSpace: rgb, options: [quality: 0.76])
    return (data?.base64EncodedString(), half ? 2 : 1)
  }
}

// Request an encoder-friendly size from ScreenCaptureKit and use the same
// bounds if a picker has no size yet or a later buffer changes dimensions.
struct ScreenFrameEncoder {
  private let context = CIContext(options: [.cacheIntermediates: false])
  private let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
  private let options: [CIImageRepresentationOption: Any] = [
    CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): 0.78
  ]

  static func outputSize(_ size: CGSize, pixelScale: CGFloat = 1) -> CGSize? {
    guard size.width.isFinite, size.height.isFinite, size.width > 0, size.height > 0,
      pixelScale.isFinite, pixelScale > 0
    else { return nil }
    let ratio = min(pixelScale, 1280 / max(size.width, size.height))
    func even(_ value: CGFloat) -> CGFloat { 2 * (value * ratio / 2).rounded(.down) }
    let result = CGSize(width: even(size.width), height: even(size.height))
    return result.width >= 2 && result.height >= 2 ? result : nil
  }

  func encode(_ source: CIImage, orientation: CGImagePropertyOrientation) -> String? {
    let upright = orientation == .up ? source : source.oriented(orientation)
    let size = upright.extent.size
    guard let target = Self.outputSize(size) else { return nil }
    let image: CIImage
    if target == size {
      image = upright
    } else {
      image = upright.transformed(
        by: CGAffineTransform(scaleX: target.width / size.width, y: target.height / size.height)
      )
      .cropped(to: CGRect(origin: .zero, size: target))
    }
    return context.jpegRepresentation(of: image, colorSpace: rgb, options: options)?.base64EncodedString()
  }
}

// Each capture queue reserves one JPEG through the end of WebKit's decode.
// A privacy clear bypasses that reservation and invalidates older pixels.
@MainActor private final class FrameSink {
  private struct State: Sendable {
    var generation = 0
    var clock = CaptureClock()
    var paused = false
    var busy = false
    var closed = false

    mutating func resume() {
      guard paused else { return }
      paused = false
      generation += 1
    }
  }
  private nonisolated let state = OSAllocatedUnfairLock(initialState: State())
  private weak var view: WKWebView?
  private let token: Int
  private nonisolated let kind: CaptureKind
  var onReady: (() -> Void)?
  let end: @MainActor (Bool) -> Void

  init(_ kind: CaptureKind, view: WKWebView, token: Int, end: @escaping @MainActor (Bool) -> Void) {
    self.kind = kind
    self.view = view
    self.token = token
    self.end = end
  }

  nonisolated var isClosed: Bool { state.withLock { $0.closed } }

  nonisolated func reserve(at time: TimeInterval = ProcessInfo.processInfo.systemUptime, compactCamera: Bool = false)
    -> CaptureSlot
  {
    state.withLock {
      guard !$0.closed, !$0.busy, !$0.paused || kind == .screen else { return .busy }
      let delay = $0.clock.delay(at: time, for: kind, compactCamera: compactCamera)
      if delay > 0 { return .wait(delay) }
      $0.resume()
      $0.busy = true
      return .ready($0.generation)
    }
  }

  nonisolated func pause() {
    let generation: Int? = state.withLock {
      guard !$0.closed, !$0.paused else { return nil }
      $0.clock = CaptureClock()
      $0.paused = true
      $0.generation += 1
      return $0.generation
    }
    if let generation { send("", generation) }
  }

  func resume() { state.withLock { $0.resume() } }

  nonisolated func send(_ jpeg: String?, _ generation: Int, reduction: Int = 1) {
    Task { @MainActor [weak self] in self?.deliver(jpeg, generation, reduction) }
  }

  private func releaseFrame() {
    state.withLock { $0.busy = false }
    onReady?()
  }

  private func deliver(_ jpeg: String?, _ generation: Int, _ reduction: Int) {
    guard let view else { return }
    if jpeg != "" && state.withLock({ $0.generation != generation }) {
      releaseFrame()
      return
    }
    guard let jpeg else {
      end(true)
      return
    }
    let frame = !jpeg.isEmpty
    // A missing acknowledgement must stop only this source. Reopening its
    // slot on timeout would keep feeding an unresponsive web process.
    let timeout = Task { [weak self] in
      do { try await Task.sleep(for: .seconds(5)) } catch { return }
      guard !Task.isCancelled, self?.view != nil else { return }
      self?.end(true)
    }
    view.callAsyncJavaScript(
      "return await window.\(kind.rawValue)Frame(token, jpeg, generation, reduction)",
      arguments: ["token": token, "jpeg": jpeg, "generation": generation, "reduction": reduction], in: nil, in: .page
    ) { [weak self] result in
      timeout.cancel()
      guard let self, self.view != nil else { return }
      guard case .success(let value) = result, value as? Bool == true else {
        self.end(true)
        return
      }
      if frame { self.releaseFrame() }
    }
  }

  func close() {
    state.withLock { $0.closed = true }
    onReady = nil
    view = nil
  }
}

// The native picker owns consent. Captured frames never enter the signaling
// transport or a file. The call view turns them into a second WebRTC track.
@MainActor protocol CallDisplay: AnyObject {
  var token: Int { get }
  func present()
  func stop()
}

@MainActor enum DisplaySupport {
  enum Unavailable: String, Error {
    case requiresUpdate, simulator, restricted
  }

  // Availability belongs to this request. A device can be busy when the
  // room opens and become available later without a second join.
  static func source(for view: WKWebView, token: Int) -> Result<CallDisplay, Unavailable> {
    #if targetEnvironment(simulator) && !canImport(ScreenCaptureKit)
      return .failure(.simulator)
    #elseif compiler(>=6.4) && canImport(ScreenCaptureKit)
      if #available(iOS 27, *) {
        guard SCContentSharingPicker.shared.isAvailable else {
          #if targetEnvironment(simulator)
            return .failure(.simulator)
          #else
            return .failure(.restricted)
          #endif
        }
        return .success(DisplayPicker(view: view, token: token))
      }
      return .failure(.requiresUpdate)
    #else
      return .failure(.requiresUpdate)
    #endif
  }
}

#if compiler(>=6.4) && canImport(ScreenCaptureKit)
  import ScreenCaptureKit

  @available(iOS 27, *)
  @MainActor private final class DisplayPicker: NSObject, CallDisplay, SCContentSharingPickerObserver, SCStreamDelegate
  {
    private let picker = SCContentSharingPicker.shared
    private weak var view: WKWebView?
    private var stream: SCStream?
    private var frames: DisplayFrames?
    private var finished = false
    let token: Int

    init(view: WKWebView, token: Int) {
      self.view = view
      self.token = token
    }

    func present() {
      var config = SCContentSharingPickerConfiguration()
      // The microphone and camera remain under the user's in-call controls.
      config.showsMicrophoneControl = false
      config.showsCameraControl = false
      picker.defaultConfiguration = config
      picker.add(self)
      picker.isActive = true
      picker.present()
    }

    func stop() { end() }

    private func end(failed: Bool = false) {
      guard !finished else { return }
      finished = true
      frames?.close()
      picker.remove(self)
      picker.isActive = false
      stream?.stopCapture(completionHandler: nil)
      stream = nil
      frames = nil
      view?.callAsyncJavaScript(
        "window.screenEnded(token, failed)", arguments: ["token": token, "failed": failed],
        in: nil, in: .page, completionHandler: nil)
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
      Task { @MainActor [weak self] in self?.end() }
    }

    nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
      Task { @MainActor [weak self] in self?.end(failed: true) }
    }

    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
      Task { @MainActor [weak self] in self?.end() }
    }

    nonisolated func contentSharingPicker(
      _ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?
    ) {
      Task { @MainActor [weak self] in self?.start(filter) }
    }

    private func start(_ filter: SCContentFilter) {
      guard !finished, stream == nil, let view else { return }
      let config = SCStreamConfiguration()
      config.capturesAudio = false
      // On iOS the default stream uses the full native pixel dimensions.
      if let size = ScreenFrameEncoder.outputSize(filter.contentRect.size, pixelScale: CGFloat(filter.pointPixelScale))
      {
        config.width = Int(size.width)
        config.height = Int(size.height)
      }
      let source = SCStream(filter: filter, configuration: config, delegate: self)
      let output = FrameSink(.screen, view: view, token: token) { [weak self] failed in
        self?.end(failed: failed)
      }
      let sink = DisplayFrames(output)
      output.onReady = { [weak sink] in sink?.resumeDelivery() }
      stream = source
      frames = sink
      do {
        try source.addStreamOutput(sink, type: .screen, sampleHandlerQueue: sink.queue)
        source.startCapture { [weak self] error in
          guard error != nil else { return }
          Task { @MainActor in self?.end(failed: true) }
        }
      } catch {
        end(failed: true)
      }
    }
  }

  @available(iOS 27, *)
  // The stream callback, timers and mailbox all run on the same queue.
  // The main actor only posts work here and closes the synchronized sink.
  private final class DisplayFrames: NSObject, SCStreamOutput, @unchecked Sendable {
    let queue = DispatchQueue(label: "org.pstpn.corona.display", qos: .userInitiated)
    let sink: FrameSink
    private struct Frame {
      let pixels: CVPixelBuffer
      let orientation: CGImagePropertyOrientation
    }
    private var mailbox = ScreenMailbox<Frame>()
    private lazy var encoder = ScreenFrameEncoder()

    init(_ sink: FrameSink) { self.sink = sink }

    func resumeDelivery() {
      queue.async { [weak self] in self?.flush() }
    }

    private func schedule(after delay: TimeInterval) {
      queue.asyncAfter(deadline: .now() + delay) { [weak self] in
        self?.mailbox.wake()
        self?.flush()
      }
    }

    @MainActor func close() {
      sink.close()
      queue.async { [weak self] in self?.mailbox.close() }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
      guard type == .screen, sample.isValid else { return }
      let info =
        (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]])?
        .first
      if let raw = info?[.status] as? Int, let state = SCFrameStatus(rawValue: raw) {
        switch state {
        case .idle: return
        case .blank, .suspended:
          // Clear protected or paused content without discarding the user's
          // grant. Only an explicit stop or delegate error ends the stream.
          mailbox.clear()
          sink.pause()
          return
        case .stopped:
          mailbox.close()
          Task { @MainActor [sink] in sink.end(false) }
          return
        default: break
        }
      }
      guard let pixels = sample.imageBuffer else { return }
      // Keep orientation with the latest pixels, even if a turn happens
      // while WebKit is still decoding the previous frame.
      let raw = info?[.videoOrientation] as? UInt32
      let orientation = raw.flatMap(CGImagePropertyOrientation.init(rawValue:)) ?? .up
      mailbox.put(Frame(pixels: pixels, orientation: orientation))
      flush()
    }

    private func flush() {
      guard
        let (frame, generation) = mailbox.take(
          reserve: { [sink] in sink.reserve() }, schedule: schedule(after:))
      else { return }
      let jpeg: String? = autoreleasepool {
        encoder.encode(CIImage(cvPixelBuffer: frame.pixels), orientation: frame.orientation)
      }
      sink.send(jpeg, generation)
    }
  }
#endif

// The camera is started only by the call's camera control. Use a single
// AVFoundation session for the outgoing track and the system video-call window.
// Without multitasking support the room uses WebKit's normal camera path.
@MainActor private final class CameraPreview: UIView {
  override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
}
@MainActor final class CallCamera: NSObject, @preconcurrency AVPictureInPictureControllerDelegate {
  static let supported: Bool = {
    #if targetEnvironment(simulator)
      return false
    #else
      return AVPictureInPictureController.isPictureInPictureSupported()
        && AVCaptureSession().isMultitaskingCameraAccessSupported
    #endif
  }()
  let token: Int
  private weak var view: WKWebView?
  private var stopped = false
  private var pip: AVPictureInPictureController?
  private var preview: CameraPreview?
  private var frames: CameraFrames?
  private var orientation: AVCaptureDevice.RotationCoordinator?
  private var rotation: NSKeyValueObservation?
  private var session: AVCaptureSession?
  private static let queue = DispatchQueue(label: "org.pstpn.corona.camera.session", qos: .userInitiated)
  init(view: WKWebView, token: Int) {
    self.view = view
    self.token = token
  }
  func start(front: Bool) {
    Task { [weak self] in
      let granted = await AVCaptureDevice.requestAccess(for: .video)
      guard let self, !self.stopped else { return }
      guard granted, UIApplication.shared.applicationState == .active, let view = self.view,
        let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: front ? .front : .back),
        let input = try? AVCaptureDeviceInput(device: device)
      else {
        self.stop(failed: true)
        return
      }
      let session = AVCaptureSession()
      session.automaticallyConfiguresApplicationAudioSession = false
      guard session.isMultitaskingCameraAccessSupported else {
        self.stop(failed: true)
        return
      }
      session.isMultitaskingCameraAccessEnabled = true
      if session.canSetSessionPreset(.vga640x480) { session.sessionPreset = .vga640x480 }
      let output = AVCaptureVideoDataOutput()
      output.alwaysDiscardsLateVideoFrames = true
      guard session.canAddInput(input) else {
        self.stop(failed: true)
        return
      }
      session.addInput(input)
      guard session.canAddOutput(output) else {
        self.stop(failed: true)
        return
      }
      session.addOutput(output)
      self.session = session
      let frames = CameraFrames(
        FrameSink(.camera, view: view, token: self.token) { [weak self] failed in self?.stop(failed: failed) })
      self.frames = frames
      output.setSampleBufferDelegate(frames, queue: frames.queue)
      let controller = AVPictureInPictureVideoCallViewController()
      let preview = CameraPreview(frame: controller.view.bounds)
      preview.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      guard let layer = preview.layer as? AVCaptureVideoPreviewLayer else {
        self.stop(failed: true)
        return
      }
      layer.session = session
      self.preview = preview
      layer.videoGravity = .resizeAspectFill
      controller.preferredContentSize = CGSize(width: 360, height: 480)
      controller.view.addSubview(preview)
      let orientation = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: layer)
      self.orientation = orientation
      self.rotation = orientation.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.initial, .new]) {
        [weak output] coordinator, _ in
        let angle = coordinator.videoRotationAngleForHorizonLevelCapture
        if let connection = output?.connection(with: .video), connection.isVideoRotationAngleSupported(angle) {
          connection.videoRotationAngle = angle
        }
      }
      let source = AVPictureInPictureController.ContentSource(
        activeVideoCallSourceView: view, contentViewController: controller)
      let pip = AVPictureInPictureController(contentSource: source)
      pip.canStartPictureInPictureAutomaticallyFromInline = true
      pip.delegate = self
      self.pip = pip
      NotificationCenter.default.addObserver(
        self, selector: #selector(self.interrupted), name: AVCaptureSession.wasInterruptedNotification, object: session)
      NotificationCenter.default.addObserver(
        self, selector: #selector(self.resumed), name: AVCaptureSession.interruptionEndedNotification, object: session)
      NotificationCenter.default.addObserver(
        self, selector: #selector(self.captureFailed), name: AVCaptureSession.runtimeErrorNotification, object: session)
      // A flip or hangup can close this sink while an earlier capture
      // session is still stopping on the same queue.
      Self.queue.async { [sink = frames.sink] in
        guard !sink.isClosed else { return }
        if device.activeFormat.videoSupportedFrameRateRanges.contains(where: {
          $0.minFrameRate <= 24 && $0.maxFrameRate >= 24
        }), (try? device.lockForConfiguration()) != nil {
          defer { device.unlockForConfiguration() }
          guard !sink.isClosed else { return }
          let duration = CMTime(value: 1, timescale: 24)
          device.activeVideoMinFrameDuration = duration
          device.activeVideoMaxFrameDuration = duration
        }
        guard !sink.isClosed else { return }
        session.startRunning()
      }
    }
  }
  @objc nonisolated private func interrupted() {
    DispatchQueue.main.async { [weak self] in self?.frames?.sink.pause() }
  }
  @objc nonisolated private func resumed() {
    DispatchQueue.main.async { [weak self] in self?.frames?.sink.resume() }
  }
  @objc nonisolated private func captureFailed() {
    DispatchQueue.main.async { [weak self] in self?.stop(failed: true) }
  }
  func pictureInPictureControllerDidStopPictureInPicture(_ controller: AVPictureInPictureController) {
    if UIApplication.shared.applicationState == .background { stop() }
  }
  func setCompact(_ compact: Bool) -> Bool {
    guard !stopped, let frames else { return false }
    frames.compact.withLock { $0 = compact }
    return true
  }
  func stop(failed: Bool = false) {
    guard !stopped else { return }
    stopped = true
    frames?.sink.close()
    NotificationCenter.default.removeObserver(self)
    rotation = nil
    orientation = nil
    pip?.delegate = nil
    pip?.stopPictureInPicture()
    pip = nil
    preview?.removeFromSuperview()
    preview = nil
    frames = nil
    if let session { Self.queue.async { session.stopRunning() } }
    session = nil
    view?.callAsyncJavaScript(
      "window.cameraEnded(token,failed)", arguments: ["token": token, "failed": failed], in: nil, in: .page,
      completionHandler: nil)
  }
}

private final class CameraFrames: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
  let queue = DispatchQueue(label: "org.pstpn.corona.camera.frames", qos: .userInitiated)
  let compact = OSAllocatedUnfairLock(initialState: false)
  let sink: FrameSink
  private lazy var encoder = CameraFrameEncoder()
  init(_ sink: FrameSink) { self.sink = sink }
  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection)
  {
    // Pace by capture time. JPEG work and scheduling can shift the
    // callback by several milliseconds even on a steady 24 Hz camera.
    let stamp = sample.presentationTimeStamp.seconds
    let time = stamp.isFinite ? stamp : ProcessInfo.processInfo.systemUptime
    // Take one snapshot for both timing and sizing. The native camera
    // and Picture in Picture keep their original full-resolution feed.
    let small = compact.withLock { $0 }
    guard let pixel = sample.imageBuffer, case .ready(let generation) = sink.reserve(at: time, compactCamera: small)
    else { return }
    let frame = autoreleasepool {
      encoder.encode(CIImage(cvPixelBuffer: pixel), compact: small)
    }
    sink.send(frame.jpeg, generation, reduction: frame.reduction)
  }
}
