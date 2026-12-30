import CoreImage
import CoreML
import Vision
import XCTest

/// Run only with an expendable, loopback-only server and an invitation in the test bundle.
final class PhoneInviteTests: XCTestCase {
  // Opt in only with a fresh, disposable server on port 7481.
  @MainActor func testEditedInvitationJoinsTheSelectedSpace() async throws {
    guard ProcessInfo.processInfo.environment["CORONA_TEST_INVITATIONS"] == "1" else {
      throw XCTSkip("Requires the disposable invitation fixture.")
    }
    continueAfterFailure = false
    let server = TestServer(.invitations)
    let status = try await server.request("status")
    guard status["needsSetup"] as? Bool == true, status["setupCodeRequired"] as? Bool == false else {
      throw XCTSkip("Only run against a fresh loopback fixture.")
    }
    let password = UUID().uuidString.lowercased()
    let owner = try await server.request(
      "register",
      [
        "name": "Reed", "handle": "reed", "password": password, "space": "Hiking",
      ])
    let ownerKey = try XCTUnwrap(owner["token"] as? String)
    let first = try await server.request("spaces/1/invites", [:], token: ownerKey)
    let guest = try await server.request(
      "register",
      [
        "name": "Sam", "handle": "sam", "password": UUID().uuidString,
        "invite": try XCTUnwrap(first["invite"] as? String),
      ])
    let guestKey = try XCTUnwrap(guest["token"] as? String)
    let group = try await server.request("spaces", ["name": "Cycling"], token: guestKey)
    let id = try XCTUnwrap(group["id"] as? Int)
    let scanned = try await server.request("spaces/1/invites", [:], token: ownerKey)
    let replacement = try await server.request("spaces/\(id)/invites", [:], token: guestKey)
    let oldCode = try XCTUnwrap(scanned["invite"] as? String)
    let newCode = try XCTUnwrap(replacement["invite"] as? String)

    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture"]
    app.launch()
    let address = app.textFields["Server or invitation"]
    XCTAssertTrue(address.waitForExistence(timeout: 8))
    address.tap()
    address.typeText(server.origin + "/join#" + oldCode)
    app.buttons["Continue"].tap()
    XCTAssertTrue(app.textFields["Your name"].waitForExistence(timeout: 6))
    let invite = app.textFields.firstMatch
    invite.tap(withNumberOfTaps: 3, numberOfTouches: 1)
    invite.typeText(newCode)
    XCTAssertTrue(invite.value as? String == newCode, "The entire previewed invitation must be replaced.")
    app.buttons["I already have an account"].tap()
    app.textFields["Handle"].tap()
    app.textFields["Handle"].typeText("reed")
    app.secureTextFields.firstMatch.tap()
    app.secureTextFields.firstMatch.typeText(password)
    app.buttons["Sign in"].tap()
    XCTAssertTrue(app.spaceTitle("Cycling").waitForExistence(timeout: 10))
    // Never save the temporary fixture password in the simulator's keychain.
    #if targetEnvironment(simulator)
      let prompt = app.sheets["Save Password?"]
      if prompt.waitForExistence(timeout: 3) {
        prompt.buttons["Not Now"].tap()
        XCTAssertTrue(prompt.waitForNonExistence(timeout: 5))
      }
    #endif
    let me = try await server.request("me", token: ownerKey)
    let spaces = try XCTUnwrap(me["spaces"] as? [[String: Any]])
    XCTAssertTrue(spaces.contains { $0["id"] as? Int == id })
    let openChat = app.buttons["Open chat"]
    XCTAssertTrue(openChat.waitForExistence(timeout: 5))
    openChat.tap()
    XCTAssertTrue(app.textFields["Message"].waitForExistence(timeout: 6))
    // A cold launch must restore the same account and its authorized call stream.
    app.terminate()
    app.launchArguments += ["--resume-fixture"]
    app.launch()
    XCTAssertTrue(app.spaceTitle("Cycling").waitForExistence(timeout: 8))

    // Ring from the other space without taking the user away from Cycling.
    let path = "spaces/1/rooms/1/call"
    let caller = try await server.request(path, ["action": "join", "device": "fixture"], token: guestKey)
    let peer = try XCTUnwrap(caller["peer"] as? String)
    let key = try XCTUnwrap(caller["key"] as? String)
    let decline = app.buttons["Decline"]
    XCTAssertFalse(decline.waitForExistence(timeout: 2), "Joining a group should stay quiet")
    _ = try await server.request(path, ["action": "ring", "peer": peer, "key": key, "user": 1], token: guestKey)
    XCTAssertTrue(decline.waitForExistence(timeout: 8))
    XCTAssertTrue(app.buttons["Answer"].exists)
    XCTAssertFalse(app.buttons["Answer with video"].exists)
    let ringing = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    ringing.name = "Incoming invitation"
    ringing.lifetime = .keepAlways
    add(ringing)
    decline.tap()
    XCTAssertTrue(decline.waitForNonExistence(timeout: 4))
    XCTAssertTrue(app.spaceTitle("Cycling").exists)
    let poll = try await server.request(path, ["action": "poll", "peer": peer, "key": key], token: guestKey)
    XCTAssertEqual(poll["outgoing"] as? String, "declined")
    _ = try await server.request(path, ["action": "leave", "peer": peer, "key": key], token: guestKey)

    // Cancelling in another space must remove the offer on the receiving phone.
    try await Task.sleep(for: .seconds(4.2))
    let retry = try await server.request(path, ["action": "join", "device": "caller-2"], token: guestKey)
    let retryPeer = try XCTUnwrap(retry["peer"] as? String)
    let retryKey = try XCTUnwrap(retry["key"] as? String)
    _ = try await server.request(
      path, ["action": "ring", "peer": retryPeer, "key": retryKey, "user": 1], token: guestKey)
    XCTAssertTrue(decline.waitForExistence(timeout: 8))
    _ = try await server.request(path, ["action": "leave", "peer": retryPeer, "key": retryKey], token: guestKey)
    XCTAssertTrue(decline.waitForNonExistence(timeout: 4))
    XCTAssertFalse(app.buttons["Answer"].exists)
    XCTAssertTrue(app.spaceTitle("Cycling").exists)
  }

  @MainActor func testScanAndJoin() throws {
    guard let file = Bundle(for: Self.self).url(forResource: "PhoneInvite", withExtension: "png")
    else {
      throw XCTSkip("No local invitation fixture.")
    }
    continueAfterFailure = false
    let qr = VNDetectBarcodesRequest()
    qr.symbologies = [.qr]
    var decoded: String?
    if let available = try? qr.supportedComputeStageDevices {
      for (stage, devices) in available {
        if let cpu = devices.first(where: {
          if case .cpu = $0 { return true }
          return false
        }) {
          qr.setComputeDevice(cpu, for: stage)
        }
      }
    }
    try? VNImageRequestHandler(url: file).perform([qr])
    decoded = qr.results?.first?.payloadStringValue
    if decoded == nil, let image = CIImage(contentsOf: file) {
      let ctx = CIContext(options: [.useSoftwareRenderer: true])
      let detector = CIDetector(
        ofType: CIDetectorTypeQRCode, context: ctx,
        options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])
      decoded = (detector?.features(in: image).first as? CIQRCodeFeature)?.messageString
    }
    let code = try XCTUnwrap(decoded)
    XCTAssertTrue(code.hasPrefix("corona://127.0.0.1:"))
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture"]
    app.launch()
    let address = app.textFields["Server or invitation"]
    XCTAssertTrue(address.waitForExistence(timeout: 6))
    address.tap()
    address.typeText(code)
    app.buttons["Continue"].tap()
    XCTAssertTrue(app.textFields["Your name"].waitForExistence(timeout: 8))
    app.textFields["Your name"].tap()
    app.textFields["Your name"].typeText("Reed")
    app.textFields["Handle"].tap()
    app.textFields["Handle"].typeText("reed")
    let secret = app.secureTextFields.firstMatch
    secret.tap()
    let phrase = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
    // iOS can offer a generated password over the keyboard after the first character.
    secret.typeText(String(phrase.prefix(1)))
    let suggestion = app.buttons["Fill Strong Password"]
    if suggestion.waitForExistence(timeout: 2) {
      let close = app.buttons["Close"].firstMatch
      if close.exists {
        close.tap()
      } else {
        suggestion.coordinate(withNormalizedOffset: CGVector(dx: 1.02, dy: -4.2)).tap()
      }
    } else if !app.keyboards.firstMatch.exists {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.58)).tap()
    }
    secret.tap()
    secret.typeText(String(phrase.suffix(20)))
    XCTAssertTrue(app.buttons["Create account"].isEnabled)
    app.buttons["Create account"].tap()
    XCTAssertTrue(app.spaceTitle("Ridge Club").waitForExistence(timeout: 10))
    app.tabBars.buttons["Chat"].tap()
    let field = app.textFields["Message"]
    XCTAssertTrue(field.waitForExistence(timeout: 8))
    field.tap()
    field.typeText("Joining you from my phone.")
    app.buttons["Send message"].tap()
    XCTAssertTrue(app.staticTexts["Joining you from my phone."].waitForExistence(timeout: 8))

    // The test fixture clears the local keychain item on launch. A used
    // invitation should now take the same person to sign-in, not registration.
    app.terminate()
    app.launch()
    XCTAssertTrue(address.waitForExistence(timeout: 8))
    address.tap()
    address.typeText(code)
    app.buttons["Continue"].tap()
    XCTAssertTrue(app.textFields["Handle"].waitForExistence(timeout: 10))
    XCTAssertFalse(app.textFields["Your name"].exists)
    XCTAssertTrue(app.buttons["Sign in"].exists)
  }
}
