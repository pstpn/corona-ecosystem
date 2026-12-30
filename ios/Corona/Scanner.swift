import AVFoundation
import SwiftUI
import VisionKit

struct CodeReader: UIViewControllerRepresentable {
  let found: (String) -> Void
  let cancelled: () -> Void
  @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
    let reader: CodeReader
    var finished = false
    var pending: Task<Void, Never>?
    init(_ reader: CodeReader) { self.reader = reader }
    func unavailable() {
      guard !finished else { return }
      finished = true
      reader.cancelled()
    }
    func dataScanner(
      _ scanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
      allItems: [RecognizedItem]
    ) {
      guard !finished else { return }
      for item in addedItems {
        if case .barcode(let barcode) = item, let value = barcode.payloadStringValue,
          value.hasPrefix("corona://") || value.hasPrefix("https://")
        {
          finished = true
          scanner.stopScanning()
          reader.found(value)
          return
        }
      }
    }
    func dataScanner(
      _ scanner: DataScannerViewController,
      becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable
    ) {
      unavailable()
    }
  }
  func makeCoordinator() -> Coordinator { Coordinator(self) }
  func makeUIViewController(context: Context) -> DataScannerViewController {
    let reader = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])], qualityLevel: .accurate,
      recognizesMultipleItems: false, isHighlightingEnabled: true)
    let coordinator = context.coordinator
    reader.delegate = coordinator
    coordinator.pending = Task { @MainActor [weak reader, weak coordinator] in
      let permitted = await AVCaptureDevice.requestAccess(for: .video)
      guard !Task.isCancelled, let reader, let coordinator, !coordinator.finished else { return }
      guard permitted && DataScannerViewController.isAvailable else {
        coordinator.unavailable()
        return
      }
      do { try reader.startScanning() } catch { coordinator.unavailable() }
    }
    return reader
  }
  func updateUIViewController(_ reader: DataScannerViewController, context: Context) {}
  static func dismantleUIViewController(
    _ uiViewController: DataScannerViewController, coordinator: Coordinator
  ) {
    coordinator.finished = true
    coordinator.pending?.cancel()
    uiViewController.delegate = nil
    uiViewController.stopScanning()
  }
}
