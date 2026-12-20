import AVFoundation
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
        case .blank, .suspended, .stopped:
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
