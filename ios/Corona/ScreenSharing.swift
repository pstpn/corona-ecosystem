@preconcurrency import AVFoundation
import AVKit
import CoreImage
import WebKit

// The native picker owns consent. Captured frames never enter the signaling
// transport or a file. The call view turns them into a second WebRTC track.
@MainActor protocol CallDisplay: AnyObject {
  var token: Int { get }
  func present()
  func stop()
}

@MainActor enum DisplaySupport {
  static var available: Bool {
    #if compiler(>=6.4) && canImport(ScreenCaptureKit)
      if #available(iOS 27, *) { return SCContentSharingPicker.shared.isAvailable }
    #endif
    return false
  }

  static func source(for view: WKWebView, token: Int) -> CallDisplay? {
    #if compiler(>=6.4) && canImport(ScreenCaptureKit)
      if #available(iOS 27, *), available { return DisplayPicker(view: view, token: token) }
    #endif
    return nil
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
      guard !finished, stream == nil, view != nil else { return }
      let config = SCStreamConfiguration()
      config.capturesAudio = false
      let source = SCStream(filter: filter, configuration: config, delegate: self)
      let sink = DisplayFrames { [weak self] jpeg, done in
        guard let self, !self.finished, let view = self.view else {
          done()
          return
        }
        guard let jpeg else {
          done()
          self.end()
          return
        }
        view.callAsyncJavaScript(
          "return await window.screenFrame(token, jpeg)",
          arguments: ["token": self.token, "jpeg": jpeg], in: nil, in: .page
        ) { [weak self] result in
          done()
          guard let self, !self.finished else { return }
          guard case .success(let value) = result, value as? Bool == true else {
            self.end(failed: true)
            return
          }
        }
      }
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
  private final class DisplayFrames: NSObject, SCStreamOutput {
    typealias Delivery = @MainActor (String?, @escaping () -> Void) -> Void
    let queue = DispatchQueue(label: "org.pstpn.corona.display", qos: .userInitiated)
    private let deliver: Delivery
    private let processor = CIContext(options: [.cacheIntermediates: false])
    private let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
    private let ready = DispatchSemaphore(value: 1)
    private var last = -Double.infinity

    init(_ deliver: @escaping Delivery) { self.deliver = deliver }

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
          if ready.wait(timeout: .now()) == .success {
            Task { @MainActor [deliver, ready] in deliver("") { ready.signal() } }
          }
          return
        case .stopped:
          Task { @MainActor [deliver] in deliver(nil, {}) }
          return
        default: break
        }
      }
      // Never queue a backlog behind a busy WebView. Downsample off the UI
      // thread and cap the long edge regardless of display orientation.
      let now = ProcessInfo.processInfo.systemUptime
      guard now - last >= 1.0 / 12, let pixel = sample.imageBuffer,
        ready.wait(timeout: .now()) == .success
      else { return }
      last = now
      let jpeg: String? = autoreleasepool {
        var image = CIImage(cvPixelBuffer: pixel)
        if let n = info?[.videoOrientation] as? UInt32, let orientation = CGImagePropertyOrientation(rawValue: n) {
          image = image.oriented(orientation)
        }
        let ratio = min(1, 1280 / max(image.extent.width, image.extent.height))
        if ratio < 1 { image = image.transformed(by: CGAffineTransform(scaleX: ratio, y: ratio)) }
        let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
        return processor.jpegRepresentation(of: image, colorSpace: rgb, options: [quality: 0.78])?.base64EncodedString()
      }
      Task { @MainActor [deliver, ready] in deliver(jpeg) { ready.signal() } }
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
      let frames = CameraFrames { [weak self] data, done in
        guard let self, !self.stopped, let view = self.view else {
          done()
          return
        }
        view.callAsyncJavaScript(
          "return await window.cameraFrame(token,jpeg)", arguments: ["token": self.token, "jpeg": data], in: nil,
          in: .page
        ) { [weak self] result in
          done()
          guard case .success(let value) = result, value as? Bool == true else {
            self?.stop(failed: true)
            return
          }
        }
      }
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
        self, selector: #selector(self.captureFailed), name: AVCaptureSession.runtimeErrorNotification, object: session)
      Self.queue.async {
        if device.activeFormat.videoSupportedFrameRateRanges.contains(where: {
          $0.minFrameRate <= 24 && $0.maxFrameRate >= 24
        }), (try? device.lockForConfiguration()) != nil {
          let duration = CMTime(value: 1, timescale: 24)
          device.activeVideoMinFrameDuration = duration
          device.activeVideoMaxFrameDuration = duration
          device.unlockForConfiguration()
        }
        session.startRunning()
      }
    }
  }
  @objc private func interrupted() {
    guard !stopped else { return }
    view?.evaluateJavaScript("window.cameraFrame?.(\(token),'')")
  }
  @objc private func captureFailed() { stop(failed: true) }
  func pictureInPictureControllerDidStopPictureInPicture(_ controller: AVPictureInPictureController) {
    if UIApplication.shared.applicationState == .background { stop() }
  }
  func stop(failed: Bool = false) {
    guard !stopped else { return }
    stopped = true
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
  private let ready = DispatchSemaphore(value: 1)
  private let context = CIContext(options: [.cacheIntermediates: false])
  private let rgb = CGColorSpace(name: CGColorSpace.sRGB)!
  private var last = -Double.infinity
  private let deliver: @MainActor (String, @escaping () -> Void) -> Void
  init(_ deliver: @escaping @MainActor (String, @escaping () -> Void) -> Void) { self.deliver = deliver }
  func captureOutput(_ output: AVCaptureOutput, didOutput sample: CMSampleBuffer, from connection: AVCaptureConnection)
  {
    let now = ProcessInfo.processInfo.systemUptime
    guard now - last >= 1 / 25.0, let pixel = sample.imageBuffer, ready.wait(timeout: .now()) == .success else {
      return
    }
    last = now
    let image = CIImage(cvPixelBuffer: pixel)
    let quality = CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String)
    guard
      let jpeg = context.jpegRepresentation(of: image, colorSpace: rgb, options: [quality: 0.76])?.base64EncodedString()
    else {
      ready.signal()
      return
    }
    Task { @MainActor [ready, deliver] in deliver(jpeg) { ready.signal() } }
  }
}
