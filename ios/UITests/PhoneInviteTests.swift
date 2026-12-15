import XCTest
import Vision
import CoreML
import CoreImage

/// Run only with an expendable, loopback-only server and an invitation in the test bundle.
final class PhoneInviteTests: XCTestCase {
    func testScanAndJoin() throws {
        guard let file=Bundle(for:Self.self).url(forResource:"PhoneInvite",withExtension:"png") else {
            throw XCTSkip("No local invitation fixture.")
        }
        continueAfterFailure=false
        let qr=VNDetectBarcodesRequest()
        qr.symbologies=[.qr]
        var decoded:String?
        if let available = try? qr.supportedComputeStageDevices {
            for (stage,devices) in available {
                if let cpu=devices.first(where:{$0 is MLCPUComputeDevice}) { qr.setComputeDevice(cpu,for:stage) }
            }
        }
        try? VNImageRequestHandler(url:file).perform([qr])
        decoded=qr.results?.first?.payloadStringValue
        if decoded==nil,let image=CIImage(contentsOf:file){
            let ctx=CIContext(options:[.useSoftwareRenderer:true])
            let detector=CIDetector(ofType:CIDetectorTypeQRCode,context:ctx,options:[CIDetectorAccuracy:CIDetectorAccuracyHigh])
            decoded=(detector?.features(in:image).first as? CIQRCodeFeature)?.messageString
        }
        let code=try XCTUnwrap(decoded)
        XCTAssertTrue(code.hasPrefix("corona://127.0.0.1:"))
        let app=XCUIApplication()
        app.launch()
        if app.buttons["Account"].waitForExistence(timeout:4){
            app.buttons["Account"].tap()
            app.buttons["Sign out"].tap()
        }
        let address=app.textFields["Server or invitation"]
        XCTAssertTrue(address.waitForExistence(timeout:6))
        address.tap()
        address.typeText(code)
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.textFields["Your name"].waitForExistence(timeout:8))
        app.textFields["Your name"].tap()
        app.textFields["Your name"].typeText("Reed")
        app.textFields["Handle"].tap()
        app.textFields["Handle"].typeText("reed")
        let secret=app.secureTextFields.firstMatch
        secret.tap()
        let phrase=UUID().uuidString.lowercased().replacingOccurrences(of:"-",with:"")
        // iOS can offer a generated password over the keyboard after the first character.
        secret.typeText(String(phrase.prefix(1)))
        let suggestion = app.buttons["Fill Strong Password"]
        if suggestion.waitForExistence(timeout:2) {
            let close=app.buttons["Close"].firstMatch
            if close.exists { close.tap() }
            else { suggestion.coordinate(withNormalizedOffset:CGVector(dx:1.02,dy:-4.2)).tap() }
        } else if !app.keyboards.firstMatch.exists {
            app.coordinate(withNormalizedOffset:CGVector(dx:0.92,dy:0.58)).tap()
        }
        secret.tap()
        secret.typeText(String(phrase.suffix(20)))
        XCTAssertTrue(app.buttons["Create account"].isEnabled)
        app.buttons["Create account"].tap()
        XCTAssertTrue(app.staticTexts["Ridge Club"].waitForExistence(timeout:10))
        app.tabBars.buttons["Chat"].tap()
        let field=app.textFields["Message"]
        XCTAssertTrue(field.waitForExistence(timeout:8))
        field.tap();field.typeText("Joining you from my phone.")
        app.buttons["Send message"].tap()
        XCTAssertTrue(app.staticTexts["Joining you from my phone."].waitForExistence(timeout:8))
    }
}
