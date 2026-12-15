import SwiftUI
import VisionKit
import AVFoundation

struct CodeReader: UIViewControllerRepresentable {
    let found: (String) -> Void
    let cancelled: () -> Void
    class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let reader: CodeReader
        var finished=false
        init(_ reader: CodeReader){self.reader=reader}
        func dataScanner(_ scanner: DataScannerViewController, didAdd addedItems:[RecognizedItem], allItems:[RecognizedItem]){
            guard !finished else{return}
            for item in addedItems {
                if case .barcode(let barcode)=item,let value=barcode.payloadStringValue,
                   value.hasPrefix("corona://") || value.hasPrefix("https://") {
                    finished=true
                    scanner.stopScanning()
                    reader.found(value);return
                }
            }
        }
        func dataScanner(_ scanner:DataScannerViewController,becameUnavailableWithError error:DataScannerViewController.ScanningUnavailable){
            reader.cancelled()
        }
    }
    func makeCoordinator()->Coordinator{Coordinator(self)}
    func makeUIViewController(context:Context)->DataScannerViewController {
        let reader=DataScannerViewController(recognizedDataTypes:[.barcode(symbologies:[.qr])],qualityLevel:.accurate,recognizesMultipleItems:false,isHighlightingEnabled:true)
        reader.delegate=context.coordinator
        Task { @MainActor in
            guard await AVCaptureDevice.requestAccess(for:.video) else{cancelled();return}
            do {try reader.startScanning()} catch {cancelled()}
        }
        return reader
    }
    func updateUIViewController(_ reader:DataScannerViewController,context:Context){}
    static func dismantleUIViewController(_ uiViewController:DataScannerViewController,coordinator:Coordinator){
        uiViewController.stopScanning()
    }
}
