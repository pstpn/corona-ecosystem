import AVFoundation
import UIKit
import XCTest

/// All requests go to throwaway loopback fixtures, never to the signed-in server.
@MainActor struct TestServer {
  enum Host: Int {
    case demo = 7480
    case invitations = 7481
  }

  let origin: String
  private let network = URLSession(configuration: .ephemeral)

  init(_ host: Host) { origin = "http://127.0.0.1:\(host.rawValue)" }

  func request(
    _ path: String, _ body: [String: Any]? = nil, token: String = "", method: String = "GET", upload: Data? = nil,
    recording: (milliseconds: Int, waveform: Data)? = nil
  ) async throws -> [String: Any] {
    var request = URLRequest(url: URL(string: origin + "/api/v1/" + path)!)
    request.httpMethod = method
    request.setValue("native", forHTTPHeaderField: "X-Corona-Client")
    if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    if let upload {
      request.httpMethod = "POST"
      request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
      if let recording {
        request.setValue(String(recording.milliseconds), forHTTPHeaderField: "X-Corona-Audio-Duration-Ms")
        request.setValue(recording.waveform.base64EncodedString(), forHTTPHeaderField: "X-Corona-Audio-Waveform")
      }
      request.httpBody = upload
    } else if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (bytes, response) = try await network.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      NSLog("Fixture request failed: %@ (HTTP %d)", path, (response as? HTTPURLResponse)?.statusCode ?? 0)
      throw URLError(.badServerResponse)
    }
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
  }
}

extension XCUIApplication {
  @MainActor func chatPost(_ text: String) -> XCUIElement {
    scrollViews.buttons.matching(NSPredicate(format: "label == %@", text)).firstMatch
  }

  @MainActor func spaceTitle(_ name: String, room: String? = nil) -> XCUIElement {
    let identity = room.map { name + " · # " + $0 } ?? name
    return navigationBars.buttons.matching(NSPredicate(format: "value == %@", identity)).firstMatch
  }
}

final class CoronaUITests: XCTestCase {
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
  // Both synthetic documents contain bright mint bars. A correct accessibility
  // frame alone cannot tell whether WebKit has actually painted both videos.
  @MainActor private func captureLandscape(_ name: String) throws {
    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)

    let width = 128
    let height = 64
    let image = try XCTUnwrap(
      CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 4 * width,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    // UIImage drawing respects the orientation stored on the screenshot.
    UIGraphicsPushContext(image)
    screenshot.image.draw(in: CGRect(x: 0, y: 0, width: width, height: height))
    UIGraphicsPopContext()
    let pixels = try XCTUnwrap(image.data).assumingMemoryBound(to: UInt8.self)
    for columns in [12..<62, 66..<116] {
      var bars = 0
      for y in 18..<46 {
        for x in columns {
          let i = (y * width + x) * 4
          if pixels[i + 1] > 125 && pixels[i + 2] > 100 && Int(pixels[i + 1]) > Int(pixels[i]) + 20 {
            bars += 1
          }
        }
      }
      XCTAssertGreaterThan(bars, 8, "Missing presentation in columns \(columns)")
    }
  }
  @MainActor private func exerciseHistory(_ app: XCUIApplication) async throws {
    let server = TestServer(.demo)
    let login = try await server.request("demo", [:])
    let key = try XCTUnwrap(login["token"] as? String)
    func markers() async throws -> (Int, Int) {
      let group = try await server.request("spaces/1", token: key)
      let channels = try XCTUnwrap(group["rooms"] as? [[String: Any]])
      return (
        try XCTUnwrap(channels.first?["lastRead"] as? Int),
        try XCTUnwrap(channels.first?["latest"] as? Int)
      )
    }
    let route = "spaces/1/rooms/1/messages"
    let batch = String(UUID().uuidString.prefix(6))
    for index in 1...23 {
      _ = try await server.request(
        route, ["text": "Gallery selection " + batch + " · " + String(index)], token: key)
    }
    let last = "Gallery selection " + batch + " · 23"
    XCTAssertTrue(app.chatPost(last).waitForExistence(timeout: 12))
    app.swipeDown()
    app.swipeDown()
    let message = "New arrival " + batch
    _ = try await server.request(route, ["text": message], token: key)
    let jump = app.buttons["New messages"]
    XCTAssertTrue(jump.waitForExistence(timeout: 8))
    XCTAssertFalse(app.chatPost(message).isHittable)
    let whileReading = try await markers()
    XCTAssertLessThan(whileReading.0, whileReading.1)
    jump.tap()
    XCTAssertTrue(app.chatPost(message).waitForExistence(timeout: 8))
    try await Task.sleep(nanoseconds: 500_000_000)
    let atEnd = try await markers()
    XCTAssertEqual(atEnd.0, atEnd.1)

    // A reply outside the latest 60 posts should load just the original page.
    // Use another room so these messages are not already cached in the client.
    let archive = "spaces/1/rooms/2/messages"
    let note = "The gate opens at five · " + batch
    let original = try await server.request(archive, ["text": note], token: key)
    let id = try XCTUnwrap(original["id"] as? Int)
    for index in 1...60 {
      _ = try await server.request(archive, ["text": "Photo " + String(index)], token: key)
    }
    _ = try await server.request(archive, ["text": "Has the time changed?", "reply": id], token: key)
    app.spaceTitle("Afterglow", room: "general").tap()
    app.buttons["# field-trips"].firstMatch.tap()
    let quote = app.buttons["Show original message"].firstMatch
    XCTAssertTrue(quote.waitForExistence(timeout: 8))
    quote.tap()
    let originalMessage = app.chatPost(note)
    try await assertAbove(originalMessage, app.textFields["Message"])
    let recent = "The new time is six · " + batch
    _ = try await server.request(archive, ["text": recent], token: key)
    XCTAssertTrue(jump.waitForExistence(timeout: 8))
    XCTAssertTrue(originalMessage.isHittable)
    XCTAssertFalse(app.chatPost(recent).exists)
    jump.tap()
    try await assertAbove(app.chatPost(recent), app.textFields["Message"])
    _ = try await server.request("logout", [:], token: key)
  }
  @MainActor private func tapReady(_ item: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(item.waitForExistence(timeout: 10), file: file, line: line)
    if !item.isEnabled { XCTAssertTrue(item.wait(for: \.isEnabled, toEqual: true, timeout: 6), file: file, line: line) }
    if !item.isHittable {
      XCTAssertTrue(item.wait(for: \.isHittable, toEqual: true, timeout: 6), file: file, line: line)
    }
    item.tap()
  }

  // A fresh simulator may show QuickPath over the keyboard on first focus.
  @MainActor private func dismissTypingTip(in app: XCUIApplication) {
    let message = "Speed up your typing by sliding your finger across the letters to compose a word."
    for owner in [app, XCUIApplication(bundleIdentifier: "com.apple.springboard")] {
      let tip = owner.staticTexts[message].firstMatch
      guard tip.exists else { continue }
      let button = owner.buttons["Continue"].firstMatch
      guard button.exists, button.isHittable, button.frame.midY > tip.frame.maxY else { return }
      button.tap()
      XCTAssertTrue(tip.waitForNonExistence(timeout: 5))
      return
    }
  }

  @MainActor private func openRussianDemo(size: UIContentSizeCategory? = nil) -> XCUIApplication {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture", "-AppleLanguages", "(ru)", "-AppleLocale", "ru_RU"]
    if let size { app.launchArguments += ["-UIPreferredContentSizeCategoryName", size.rawValue] }
    app.launch()
    tapReady(app.buttons["Тестовый сервер"])
    tapReady(app.buttons["Открыть демо"])
    // The local account may have restored Weekend club after another test.
    let picker = app.navigationBars.buttons["Сменить группу"]
    XCTAssertTrue(picker.waitForExistence(timeout: 10))
    if picker.value as? String != "Afterglow" {
      picker.tap()
      tapReady(app.buttons["Afterglow"])
    }
    XCTAssertTrue(app.spaceTitle("Afterglow").waitForExistence(timeout: 8))
    return app
  }

  @MainActor func testSpeechExamplePlayback() {
    let app = openRussianDemo()
    tapReady(app.navigationBars.buttons["Аккаунт"])
    tapReady(app.buttons["Расшифровка"])
    let example = app.buttons["speech.example"]
    assertTarget(example)
    let bounds = example.frame
    XCTAssertEqual(example.label, "Послушать пример")
    XCTAssertEqual(example.value as? String, "Встретимся в семь?")
    example.doubleTap()
    XCTAssertEqual(example.label, "Послушать пример")
    example.tap()
    XCTAssertTrue(example.wait(for: \.label, toEqual: "Приостановить пример", timeout: 3))
    XCTAssertEqual(example.frame, bounds)
    capture("Speech-example-playing")
    let ready = app.buttons.matching(
      NSPredicate(format: "identifier == 'speech.example' AND label == 'Послушать пример'")
    ).firstMatch
    XCTAssertTrue(ready.waitForExistence(timeout: 5))
    XCTAssertEqual(ready.frame, bounds)
    capture("Speech-example-ended")
  }

  @MainActor func testDriveRecordingSwitch() async throws {
    let server = TestServer(.demo)
    let session = try await server.request("demo", [:])
    let token = try XCTUnwrap(session["token"] as? String)
    addTeardownBlock { _ = try await server.request("logout", [:], token: token) }
    // Mono PCM WAV headers for ten and 64 seconds of silence at 8 kHz, 16 bits per sample.
    let headers = [
      "UklGRiRxAgBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQBxAgA=",
      "UklGRiSgDwBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQCgDwA=",
    ]
    let batch = UUID().uuidString.prefix(6)
    let names = ["Встреча-\(batch).wav", "Маяк-\(batch).wav"]
    for (index, name) in names.enumerated() {
      var wave = try XCTUnwrap(Data(base64Encoded: headers[index]))
      wave.append(Data(count: (index == 0 ? 10 : 64) * 16_000))
      let file = try await server.request("spaces/1/files?room=1&name=\(name)", token: token, upload: wave)
      let id = try XCTUnwrap(file["id"] as? Int)
      addTeardownBlock { _ = try await server.request("spaces/1/files/\(id)", token: token, method: "DELETE") }
    }

    let app = openRussianDemo()
    tapReady(app.tabBars.buttons["Диск"])
    let controls = names.map { name in
      app.buttons.matching(NSPredicate(format: "identifier == 'audio.play' AND value == %@", name)).firstMatch
    }
    let options = names.map { name in
      app.buttons.matching(NSPredicate(format: "identifier == 'audio.options' AND value ENDSWITH %@", name)).firstMatch
    }
    for index in names.indices {
      assertTarget(controls[index])
      assertTarget(options[index])
      let expected = index == 0 ? "0:10" : "1:04"
      XCTAssertEqual(options[index].value as? String, expected + " · " + names[index])
      XCTAssertEqual(controls[index].frame.midY, options[index].frame.midY, accuracy: 1)
      XCTAssertLessThan(options[index].frame.maxX, controls[index].frame.minX)
    }
    let initial = controls.map(\.frame)
    let menuFrames = options.map(\.frame)
    for index in [0, 1, 0] {
      let button = controls[index]
      button.tap()
      let playing = app.buttons.matching(
        NSPredicate(format: "identifier == 'audio.play' AND value == %@ AND label == 'Пауза'", names[index])
      ).firstMatch
      XCTAssertTrue(playing.waitForExistence(timeout: 5))
      XCTAssertEqual(controls[1 - index].label, "Воспроизвести запись")
      XCTAssertEqual(button.frame, initial[index])
      XCTAssertEqual(options[index].frame, menuFrames[index])
      let total = index == 0 ? "0:10" : "1:04"
      XCTAssertEqual(options[index].value as? String, total + " · " + names[index])
      if index == 1 {
        options[index].tap()
        let save = app.buttons["Сохранить файл"].firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        capture("Drive-recording-options")
        app.navigationBars.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).tap()
        XCTAssertTrue(save.waitForNonExistence(timeout: 5))
        XCTAssertTrue(playing.exists)
      }
    }
    let selected = controls[0]
    let bounds = selected.frame
    selected.doubleTap()
    XCTAssertTrue(selected.wait(for: \.label, toEqual: "Пауза", timeout: 3))
    selected.tap()
    XCTAssertEqual(selected.label, "Воспроизвести запись")
    XCTAssertEqual(selected.frame, bounds)
    let position = app.descendants(matching: .any)["audio.position"]
    assertTarget(position)
    XCTAssertGreaterThan(position.frame.minY, selected.frame.maxY)
    XCTAssertLessThan(position.frame.minX, options[0].frame.minX)
    XCTAssertEqual(position.frame.maxX, selected.frame.maxX, accuracy: 2)
    XCTAssertEqual(position.label, "Позиция в записи")
    func point(_ fraction: CGFloat) -> XCUICoordinate {
      position.coordinate(withNormalizedOffset: CGVector(dx: fraction, dy: 0.5))
    }
    point(0.25).tap()
    XCTAssertEqual(position.value as? String, "0:02 / 0:10")
    point(0.25).press(forDuration: 0.08, thenDragTo: point(0.85))
    XCTAssertEqual(position.value as? String, "0:08 / 0:10")
    point(0.85).press(forDuration: 0.08, thenDragTo: point(0.05))
    XCTAssertEqual(position.value as? String, "0:00 / 0:10")
    XCTAssertEqual(selected.label, "Воспроизвести запись")
    XCTAssertEqual(selected.frame, bounds)
    capture("Drive-recording-paused")
  }

  // An AAC file created from synthetic samples. No hardware capture or permission request.
  private func syntheticRecording() throws -> Data {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
    defer { try? FileManager.default.removeItem(at: url) }
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1,
      AVEncoderBitRateKey: 64_000,
    ]
    do {
      let writer = try AVAudioFile(forWriting: url, settings: settings)
      let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: writer.processingFormat, frameCapacity: 44_100))
      let samples = try XCTUnwrap(pcm.floatChannelData?[0])
      pcm.frameLength = pcm.frameCapacity
      for i in 0..<Int(pcm.frameLength) {
        samples[i] = i % 11_025 < 3500 ? 0.02 * sin(Float(i) * 0.04) : 0
      }
      for _ in 0..<8 { try writer.write(from: pcm) }
    }
    return try Data(contentsOf: url)
  }

  @MainActor func testVoiceMarkerOnlyChangesChatLayout() async throws {
    let app = openRussianDemo()
    let server = TestServer(.demo)
    let login = try await server.request("demo", [:])
    let token = try XCTUnwrap(login["token"] as? String)
    addTeardownBlock { _ = try await server.request("logout", [:], token: token) }
    let bytes = try syntheticRecording()
    let path = "spaces/1/files?room=1&name=voice.m4a"
    for suffix in ["", "&voice=1"] {
      let reply = try await server.request(path + suffix, token: token, upload: bytes)
      let id = try XCTUnwrap(reply["id"] as? Int)
      addTeardownBlock { _ = try await server.request("spaces/1/files/\(id)", token: token, method: "DELETE") }
    }
    tapReady(app.spaceTitle("Afterglow"))
    tapReady(app.buttons["# general"].firstMatch)
    let players = app.buttons.matching(NSPredicate(format: "identifier == 'audio.play' AND value == 'voice.m4a'"))
    let menus = app.buttons.matching(
      NSPredicate(format: "identifier == 'audio.options' AND value ENDSWITH 'voice.m4a'"))
    func controls() -> [(play: XCUIElement, time: XCUIElement)] {
      XCTAssertTrue(players.element(boundBy: 1).waitForExistence(timeout: 8))
      XCTAssertTrue(menus.element(boundBy: 1).waitForExistence(timeout: 8))
      let play = players.allElementsBoundByIndex.sorted { $0.frame.midY < $1.frame.midY }
      let time = menus.allElementsBoundByIndex.sorted { $0.frame.midY < $1.frame.midY }
      return Array(zip(play, time))
    }
    let chat = controls()
    XCTAssertEqual(chat.count, 2)
    for row in chat {
      assertTarget(row.play)
      assertTarget(row.time)
      XCTAssertEqual(row.play.frame.midY, row.time.frame.midY, accuracy: 1)
    }
    XCTAssertLessThan(chat[0].time.frame.maxX, chat[0].play.frame.minX)
    XCTAssertLessThan(chat[1].play.frame.maxX, chat[1].time.frame.minX)
    tapReady(chat[1].play)
    let position = app.descendants(matching: .any)["audio.position"]
    assertTarget(position)
    XCTAssertEqual(position.frame.midY, chat[1].play.frame.midY, accuracy: 2)
    XCTAssertGreaterThan(position.frame.minX, chat[1].time.frame.maxX)
    capture("Chat-voice-and-named-recording")
    tapReady(app.tabBars.buttons["Диск"])
    let drive = controls()
    XCTAssertEqual(drive.count, 2)
    for row in drive {
      assertTarget(row.play)
      XCTAssertLessThan(row.time.frame.maxX, row.play.frame.minX)
      XCTAssertEqual(row.play.label, "Воспроизвести запись")
    }
    capture("Drive-voice-original-files")
  }

  @MainActor func testVoiceTimelineBeforeFirstPlay() async throws {
    let app = openRussianDemo()
    let server = TestServer(.demo)
    let session = try await server.request("demo", [:])
    let key = try XCTUnwrap(session["token"] as? String)
    addTeardownBlock { _ = try await server.request("logout", [:], token: key) }
    // The local audio fixture contains one short pulse per quarter second.
    let bytes = try syntheticRecording()
    let levels = Data((0..<64).map { UInt8($0.isMultiple(of: 2) ? 255 : 0) })
    let response = try await server.request(
      "spaces/1/files?room=1&name=take.m4a&voice=1", token: key, upload: bytes,
      recording: (8000, levels))
    let id = try XCTUnwrap(response["id"] as? Int)
    addTeardownBlock { _ = try await server.request("spaces/1/files/\(id)", token: key, method: "DELETE") }
    tapReady(app.spaceTitle("Afterglow"))
    tapReady(app.buttons["# general"].firstMatch)
    let button = app.buttons.matching(
      NSPredicate(format: "identifier == 'audio.options' AND value ENDSWITH 'take.m4a'")
    ).firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 8))
    XCTAssertEqual(button.value as? String, "0:08 · take.m4a")
    XCTAssertFalse(app.descendants(matching: .any)["audio.position"].exists)
    capture("Voice-incoming-ru")
  }

  // Two synthetic portrait frames. The fixture has no microphone or audio track.
  private func silentMovie() async throws -> Data {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mov")
    defer { try? FileManager.default.removeItem(at: url) }
    let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
    let input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 160, AVVideoHeightKey: 96])
    input.transform = CGAffineTransform(rotationAngle: .pi / 2)
    let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: nil)
    writer.add(input)
    guard writer.startWriting() else { throw writer.error ?? URLError(.cannotCreateFile) }
    writer.startSession(atSourceTime: .zero)
    for second in [0, 7] {
      var buffer: CVPixelBuffer?
      CVPixelBufferCreate(nil, 160, 96, kCVPixelFormatType_32BGRA, nil, &buffer)
      let frame = try XCTUnwrap(buffer)
      CVPixelBufferLockBaseAddress(frame, [])
      memset(CVPixelBufferGetBaseAddress(frame), second == 0 ? 94 : 170, CVPixelBufferGetDataSize(frame))
      CVPixelBufferUnlockBaseAddress(frame, [])
      for _ in 0..<100 where !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(10)) }
      guard input.isReadyForMoreMediaData,
        adaptor.append(frame, withPresentationTime: CMTime(value: Int64(second), timescale: 1))
      else { throw writer.error ?? URLError(.cannotWriteToFile) }
    }
    writer.endSession(atSourceTime: CMTime(value: 14, timescale: 1))
    input.markAsFinished()
    await writer.finishWriting()
    guard writer.status == .completed else { throw writer.error ?? URLError(.cannotWriteToFile) }
    return try Data(contentsOf: url)
  }

  @MainActor func testInlineMovieAndSilentTrack() async throws {
    let app = openRussianDemo()
    let server = TestServer(.demo)
    let login = try await server.request("demo", [:])
    let token = try XCTUnwrap(login["token"] as? String)
    addTeardownBlock { _ = try await server.request("logout", [:], token: token) }
    let name = "portrait-\(UUID().uuidString.prefix(6)).mov"
    let bytes = try await silentMovie()
    let upload = try await server.request("spaces/1/files?room=1&name=\(name)", token: token, upload: bytes)
    let id = try XCTUnwrap(upload["id"] as? Int)
    addTeardownBlock { _ = try await server.request("spaces/1/files/\(id)", token: token, method: "DELETE") }
    tapReady(app.spaceTitle("Afterglow"))
    tapReady(app.buttons["# general"].firstMatch)
    func button(_ identifier: String) -> XCUIElement {
      app.buttons.matching(NSPredicate(format: "identifier == %@ AND value == %@", identifier, name)).firstMatch
    }
    let play = button("video.play")
    let open = button("video.open")
    let seek = app.descendants(matching: .any)["video.position"]
    assertTarget(open)
    XCTAssertFalse(seek.exists)
    open.tap()
    assertTarget(seek)
    XCTAssertEqual(play.label, "Воспроизвести видео")
    capture("Inline-video-preview")
    tapReady(play)
    let pause = app.buttons.matching(
      NSPredicate(format: "identifier == 'video.play' AND value == %@ AND label == 'Пауза'", name)
    ).firstMatch
    tapReady(pause)
    let full = button("video.fullscreen")
    tapReady(full)
    defer { XCUIDevice.shared.orientation = .portrait }
    XCUIDevice.shared.orientation = .landscapeRight
    assertTarget(full)
    XCTAssertEqual(full.label, "Выйти из полноэкранного режима")
    XCTAssertEqual(play.label, "Воспроизвести видео")
    capture("Inline-video-paused-landscape")
    full.tap()
    XCUIDevice.shared.orientation = .portrait
    tapReady(button("video.transcribe"))
    let silent = app.descendants(matching: .any).matching(
      NSPredicate(format: "label == 'В видео нет звуковой дорожки.'")
    ).firstMatch
    XCTAssertTrue(silent.waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["speech.pack"].exists)
    XCTAssertTrue(app.tabBars.buttons["Чат"].isSelected)
    capture("Inline-video-no-track")
    tapReady(button("video.transcribe"))
    XCTAssertTrue(silent.waitForNonExistence(timeout: 5))
    tapReady(app.tabBars.buttons["Диск"])
    tapReady(app.buttons["Открыть файл " + name])
    assertTarget(seek)
    XCTAssertEqual(play.label, "Воспроизвести видео")
  }

  @MainActor func testDrivePhotoFilters() {
    let app = openRussianDemo()
    tapReady(app.tabBars.buttons["Диск"])
    let file = app.buttons["Поделиться field-kit.md"]
    let moon = app.buttons["Открыть фото moonrise.jpg"]
    let north = app.buttons["Открыть фото north-light.jpg"]
    let search = app.textFields["Найти файл"]
    XCTAssertTrue(file.waitForExistence(timeout: 8))
    tapReady(app.buttons["Фото"])
    XCTAssertTrue(file.waitForNonExistence(timeout: 4))
    XCTAssertTrue(moon.isHittable && north.isHittable)
    capture("Drive-photos-ru")
    tapReady(search)
    search.typeText("MOONrise")
    XCTAssertTrue(north.waitForNonExistence(timeout: 4))
    XCTAssertTrue(moon.exists)
    tapReady(app.buttons["Очистить"].firstMatch)
    XCTAssertTrue(north.waitForExistence(timeout: 4))
    XCTAssertFalse(file.exists, "Clearing the query must preserve the photo filter.")
    search.typeText("field-kit")
    XCTAssertTrue(app.staticTexts["Ничего не найдено"].waitForExistence(timeout: 5))
    capture("Drive-no-match-ru")
    tapReady(app.buttons["Сбросить фильтры"])
    XCTAssertTrue(file.waitForExistence(timeout: 5))
    XCTAssertTrue(moon.exists && north.exists)
    XCTAssertTrue(app.buttons["Все файлы"].isSelected)
    XCTAssertFalse(app.buttons["Очистить"].exists)
  }

  @MainActor private func assertTarget(
    _ control: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) {
    XCTAssertTrue(control.waitForExistence(timeout: 6), file: file, line: line)
    // Rotation can report 44 pt as 43.999999999999986. Allow rounding of
    // the screen coordinates, so losing even one physical pixel still fails.
    let frame = control.frame
    let rounding = max(44, abs(frame.maxX), abs(frame.maxY)).ulp
    XCTAssertGreaterThanOrEqual(frame.width + rounding, 44, control.label, file: file, line: line)
    XCTAssertGreaterThanOrEqual(frame.height + rounding, 44, control.label, file: file, line: line)
    XCTAssertTrue(control.isHittable, control.label, file: file, line: line)
  }

  @MainActor func testSpaceContextSurvivesTabsAndAnotherSpace() {
    let app = openRussianDemo()
    let drive = app.tabBars.buttons["Диск"]
    let events = app.tabBars.buttons["События"]
    let search = app.textFields["Найти файл"]
    let photos = app.buttons["Фото"]
    let picker = app.navigationBars.buttons["Сменить группу"]
    tapReady(drive)
    assertTarget(photos)
    photos.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: 0.12)).tap()
    XCTAssertTrue(photos.isSelected)
    tapReady(search)
    search.typeText("moon\n")
    XCTAssertTrue(app.buttons["Открыть фото north-light.jpg"].waitForNonExistence(timeout: 5))
    tapReady(events)
    let date = app.buttons["Выбрать дату"]
    assertTarget(date)
    date.tap()
    tapReady(app.buttons["Готово"])
    let reset = app.buttons["Сбросить дату"]
    assertTarget(reset)
    let selectedDay = date.value as? String
    XCTAssertFalse(selectedDay?.isEmpty ?? true)
    capture("Selected-date-ru")

    tapReady(app.tabBars.buttons["Чат"])
    tapReady(drive)
    XCTAssertEqual(search.value as? String, "moon")
    XCTAssertTrue(photos.isSelected)
    tapReady(picker)
    tapReady(app.buttons["Weekend club"])
    XCTAssertTrue(app.spaceTitle("Weekend club").waitForExistence(timeout: 8))
    // The second space has an empty Drive. It must not inherit either
    // the previous filter or the filtered space's search controls.
    XCTAssertTrue(app.staticTexts["Пока нет файлов"].waitForExistence(timeout: 5))
    XCTAssertFalse(search.exists)
    tapReady(events)
    XCTAssertFalse(reset.exists)
    tapReady(picker)
    tapReady(app.buttons["Afterglow"])
    XCTAssertTrue(app.spaceTitle("Afterglow").waitForExistence(timeout: 8))
    XCTAssertEqual(date.value as? String, selectedDay)
    assertTarget(reset)
    reset.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.9)).tap()
    XCTAssertTrue(reset.waitForNonExistence(timeout: 4))
    tapReady(drive)
    XCTAssertEqual(search.value as? String, "moon")
    XCTAssertTrue(photos.isSelected)
    XCTAssertTrue(app.buttons["Открыть фото moonrise.jpg"].isHittable)
  }

  @MainActor func testNearbyRolesSurviveRotationAndChangingTransport() {
    let app = openRussianDemo(size: .extraExtraLarge)
    let device = XCUIDevice.shared
    defer { device.orientation = .portrait }
    tapReady(app.tabBars.buttons["Звонки"])
    let nearby = app.buttons["Кино рядом"].firstMatch
    if !nearby.isHittable { app.swipeUp() }
    tapReady(nearby)
    let scan = app.buttons["Сканировать код"]
    let photos = app.buttons["Выбрать из «Фото»"]
    let files = app.buttons["Выбрать из «Файлов»"]
    for direction in [UIDeviceOrientation.portrait, .landscapeLeft, .landscapeRight, .portrait] {
      device.orientation = direction
      assertTarget(photos)
      assertTarget(files)
      assertTarget(scan)
      tapReady(app.buttons["Bluetooth"])
      XCTAssertTrue(scan.waitForNonExistence(timeout: 5))
      assertTarget(photos)
      assertTarget(files)
      tapReady(app.buttons["Wi-Fi"])
      assertTarget(scan)
    }
    tapReady(app.buttons["Закрыть"].firstMatch)
    XCTAssertTrue(app.tabBars.buttons["Звонки"].isSelected)
  }

  @MainActor func testEveryTabCanOpenTheCurrentChannel() {
    let app = openRussianDemo()
    for tab in ["Диск", "События", "Звонки", "Группы"] {
      tapReady(app.tabBars.buttons[tab])
      let trigger = app.spaceTitle("Afterglow")
      tapReady(trigger)
      let channel = app.buttons["# general"].firstMatch
      assertTarget(channel)
      channel.tap()
      XCTAssertTrue(app.spaceTitle("Afterglow", room: "general").waitForExistence(timeout: 6), tab)
      XCTAssertTrue(app.tabBars.buttons["Чат"].isSelected)
    }
  }

  @MainActor func testLargeTextAndAccessibilityActions() {
    for size in [UIContentSizeCategory.extraExtraExtraLarge, .accessibilityExtraExtraLarge] {
      let app = openRussianDemo(size: size)
      tapReady(app.tabBars.buttons["Диск"])
      XCTAssertTrue(app.spaceTitle("Afterglow").isHittable)
      assertTarget(app.textFields["Найти файл"])
      capture("Drive-\(size.rawValue)")
      tapReady(app.tabBars.buttons["События"])
      assertTarget(app.buttons["Выбрать дату"])
      capture("Events-\(size.rawValue)")
      tapReady(app.spaceTitle("Afterglow"))
      let channel = app.buttons["# general"].firstMatch
      assertTarget(channel)
      capture("Space-picker-\(size.rawValue)")
      channel.tap()
      XCTAssertTrue(app.spaceTitle("Afterglow", room: "general").waitForExistence(timeout: 6))
      assertTarget(app.buttons["Прикрепить файл"])
      capture("Chat-\(size.rawValue)")
      app.terminate()
    }
  }

  @MainActor private func openChatSearch(_ app: XCUIApplication) {
    tapReady(app.navigationBars.buttons["Search this space"])
  }

  @MainActor func testChatHeaderAndEventPicker() {
    let app = openChat()
    XCTAssertTrue(app.navigationBars.buttons["Search this space"].isHittable)
    XCTAssertTrue(app.navigationBars.buttons["Call channel"].isHittable)
    XCTAssertFalse(app.navigationBars.buttons["Plan event"].exists)
    tapReady(app.navigationBars.buttons["Switch space"])
    tapReady(app.navigationBars.buttons["More actions"].firstMatch)
    tapReady(app.buttons["Plan event"].firstMatch)
    XCTAssertTrue(app.textFields["Title"].waitForExistence(timeout: 6))
    tapReady(app.navigationBars.buttons["Cancel"].firstMatch)
    XCTAssertTrue(app.tabBars.buttons["Chat"].isSelected)
  }

  @MainActor func testVoiceShortcutSharesSendPosition() {
    let app = openChat()
    let field = app.textFields["Message"]
    let mic = app.buttons["voice.start"]
    let send = app.buttons["composer.submit"]
    assertTarget(mic)
    XCTAssertGreaterThan(mic.frame.minX, field.frame.maxX)
    XCTAssertFalse(send.exists)
    tapReady(app.buttons["composer.attach"])
    XCTAssertTrue(app.buttons["Photos and videos"].waitForExistence(timeout: 4))
    XCTAssertFalse(app.buttons["attachment.voice"].exists)
    XCTAssertFalse(app.buttons["voice.stop"].exists)
    tapReady(app.buttons["composer.attach"])
    tapReady(field)
    dismissTypingTip(in: app)
    let slot = mic.frame.midX
    let width = field.frame.width
    field.typeText("See you at seven")
    assertTarget(send)
    XCTAssertFalse(mic.exists)
    XCTAssertEqual(send.frame.midX, slot, accuracy: 1)
    XCTAssertEqual(field.frame.width, width, accuracy: 1)
    tapReady(send)
    XCTAssertTrue(mic.waitForExistence(timeout: 6))
    XCTAssertEqual(mic.frame.midX, slot, accuracy: 1)
    XCTAssertTrue(app.chatPost("See you at seven").waitForExistence(timeout: 6))
  }

  @MainActor func testAttachmentSourcesPreserveDraftAndStayInTheirTab() {
    let app = openChat()
    let field = app.textFields["Message"]
    tapReady(field)
    dismissTypingTip(in: app)
    field.typeText("Keep my notes")
    let photos = app.buttons["Photos and videos"]
    let files = app.buttons["Files"]
    let voice = app.buttons["attachment.voice"]
    for tab in ["Chat", "Drive"] {
      if tab == "Chat" {
        tapReady(app.buttons["Attach file"])
      } else {
        // Cancelling the picker can restore input focus above the tab bar.
        if !app.tabBars.buttons[tab].isHittable {
          dismissTypingTip(in: app)
          tapReady(app.buttons["Hide keyboard"])
          XCTAssertEqual(field.value as? String, "Keep my notes")
        }
        tapReady(app.tabBars.buttons[tab])
        tapReady(app.navigationBars.buttons["Upload"])
      }
      assertTarget(photos)
      assertTarget(files)
      XCTAssertFalse(app.buttons["confirmAttachment"].exists)
      capture("Attachment-sources-\(tab)")
      XCTAssertFalse(voice.exists)
      XCTAssertFalse(app.buttons["voice.start"].exists)
      XCTAssertFalse(app.buttons["voice.stop"].exists)
      if tab == "Chat" {
        tapReady(app.buttons["composer.attach"])
        if app.buttons["Hide keyboard"].exists { tapReady(app.buttons["Hide keyboard"]) }
      } else {
        tapReady(app.navigationBars.buttons["Cancel"].firstMatch)
      }
      XCTAssertTrue(photos.waitForNonExistence(timeout: 5))
      XCTAssertTrue(app.tabBars.buttons[tab].isSelected)
    }
    tapReady(app.tabBars.buttons["Chat"])
    XCTAssertEqual(field.value as? String, "Keep my notes")
  }

  @MainActor func testReactionSymbolsAndQuickToggle() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    let note = "Which photo " + String(UUID().uuidString.prefix(6))
    tapReady(field)
    dismissTypingTip(in: app)
    field.typeText(note)
    tapReady(app.buttons["Send message"])
    let post = app.chatPost(note)
    try await assertAbove(post, field)
    tapReady(post)
    XCTAssertFalse(app.buttons["React"].firstMatch.exists)
    for (name, title) in [
      ("heart", "Heart"), ("like", "Like"), ("laugh", "Laughter"),
      ("fire", "Fire"), ("cheer", "Applause"), ("done", "Done"),
    ] {
      let symbol = app.buttons["pick-reaction_" + name]
      assertTarget(symbol)
      XCTAssertEqual(symbol.label, title)
    }
    capture("Reaction-picker")
    tapReady(app.buttons["pick-reaction_heart"])
    // Other messages may already have the same reaction.
    XCTAssertTrue(post.identifier.hasPrefix("message-"))
    let selected = app.buttons["active-reaction_heart-" + post.identifier]
    assertTarget(selected)
    XCTAssertGreaterThan(selected.frame.minY, post.frame.maxY)
    XCTAssertTrue(selected.isSelected)
    XCTAssertEqual(selected.value as? String, "1")
    tapReady(selected)
    XCTAssertTrue(selected.waitForNonExistence(timeout: 5))
    XCTAssertTrue(post.exists)
  }

  @MainActor func testFastReactionAndLeftSwipeKeepDraft() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    let line = "Meet me at the pier " + String(UUID().uuidString.prefix(5))
    tapReady(field)
    dismissTypingTip(in: app)
    field.typeText(line)
    tapReady(app.buttons["Send message"])
    let row = app.chatPost(line)
    try await assertAbove(row, field)
    let marker = app.buttons["active-reaction_heart-" + row.identifier]
    row.doubleTap()
    XCTAssertTrue(marker.waitForExistence(timeout: 5))
    XCTAssertTrue(marker.isSelected)
    tapReady(marker)
    XCTAssertTrue(marker.waitForNonExistence(timeout: 5))
    let next = "Bring a jacket"
    field.typeText(next)
    row.swipeLeft()
    let cancel = app.buttons["Cancel reply"]
    XCTAssertTrue(cancel.waitForExistence(timeout: 5))
    XCTAssertEqual(field.value as? String, next)
    tapReady(cancel)
    XCTAssertEqual(field.value as? String, next)
    XCTAssertFalse(app.buttons["pick-reaction_heart"].exists)
  }

  @MainActor func testEditAndDeleteKeepUnsentText() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    let text = "Meet at six " + String(UUID().uuidString.prefix(6))
    tapReady(field)
    dismissTypingTip(in: app)
    field.typeText(text)
    tapReady(app.buttons["Send message"])
    let post = app.chatPost(text)
    try await assertAbove(post, field)
    let draft = "Save a seat"
    field.typeText(draft)
    XCTAssertGreaterThan(post.frame.midX, app.frame.midX)
    post.tap()
    tapReady(app.buttons["Edit"].firstMatch)
    let edit = app.textFields["Edit message"].firstMatch
    tapReady(edit)
    XCTAssertEqual(edit.value as? String, text)
    XCTAssertFalse(app.buttons["Save"].isEnabled)
    XCTAssertTrue(app.navigationBars.buttons["Switch space"].isHittable)
    edit.typeText("?")
    let unsaved = edit.value as? String
    post.swipeLeft()
    XCTAssertEqual(edit.value as? String, unsaved)
    XCTAssertFalse(app.buttons["Cancel reply"].exists)
    tapReady(app.buttons["Cancel edit"])
    XCTAssertEqual(field.value as? String, draft)
    post.press(forDuration: 0.8)
    tapReady(app.buttons["Edit"].firstMatch)
    tapReady(edit)
    XCTAssertEqual(edit.value as? String, text)
    edit.typeText("!")
    let revised = try XCTUnwrap(edit.value as? String)
    XCTAssertNotEqual(revised, text)
    tapReady(app.buttons["Save"])
    XCTAssertTrue(edit.waitForNonExistence(timeout: 6))
    let updated = app.chatPost(revised)
    try await assertAbove(updated, field)
    XCTAssertEqual(field.value as? String, draft)
    capture("Edited-message")
    for action in ["Cancel", "Delete"] {
      updated.press(forDuration: 0.8)
      tapReady(app.buttons["Delete"].firstMatch)
      let confirmation = app.staticTexts["Delete message?"].firstMatch
      XCTAssertTrue(confirmation.waitForExistence(timeout: 5))
      // iOS can present confirmation as a popover. In that case the
      // system's dismissal region replaces the separate Cancel button.
      if action == "Cancel" && !app.buttons["Cancel"].firstMatch.exists {
        tapReady(app.otherElements["PopoverDismissRegion"].firstMatch)
      } else {
        tapReady(app.buttons[action].firstMatch)
      }
      XCTAssertTrue(confirmation.waitForNonExistence(timeout: 5))
      if action == "Cancel" { XCTAssertTrue(updated.isHittable) }
    }
    XCTAssertTrue(updated.waitForNonExistence(timeout: 8))
    XCTAssertEqual(field.value as? String, draft)
  }

  @MainActor func testSearchDismissalReturnsToEditing() {
    let app = openChat()
    let composer = app.textFields["Message"]
    tapReady(composer)
    composer.typeText("Tripod")
    openChatSearch(app)
    let search = app.textFields["Search this space"]
    XCTAssertTrue(search.waitForExistence(timeout: 6))
    search.typeText("trail")
    tapReady(app.buttons["Done"].firstMatch)
    XCTAssertTrue(search.waitForNonExistence(timeout: 6))
    XCTAssertEqual(composer.value as? String, "Tripod")
    composer.typeText(" and torch")
    XCTAssertEqual(composer.value as? String, "Tripod and torch")
  }

  @MainActor func testDeletedQuoteRequiresExplicitRemoval() async throws {
    let app = openChat()
    let server = TestServer(.demo)
    let login = try await server.request("demo", [:])
    let key = try XCTUnwrap(login["token"] as? String)
    let route = "spaces/1/rooms/1/messages"
    let note = "Weather report " + String(UUID().uuidString.prefix(6))
    let source = try await server.request(route, ["text": note], token: key)
    let id = try XCTUnwrap(source["id"] as? Int)
    let field = app.textFields["Message"]
    let post = app.chatPost(note)
    try await assertAbove(post, field)
    post.swipeRight()
    let clear = app.buttons["Cancel reply"]
    assertTarget(clear)
    let answer = "Can we leave a little later?"
    field.typeText(answer)
    _ = try await server.request("spaces/1/messages/\(id)", token: key, method: "DELETE")
    let warning = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label BEGINSWITH %@", "Original message deleted")).firstMatch
    XCTAssertTrue(warning.waitForExistence(timeout: 10))
    let send = app.buttons["Send message"]
    XCTAssertTrue(send.exists)
    XCTAssertFalse(send.isEnabled)
    XCTAssertEqual(field.value as? String, answer)
    capture("Deleted-quote")
    clear.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.12)).tap()
    XCTAssertTrue(clear.waitForNonExistence(timeout: 4))
    XCTAssertEqual(field.value as? String, answer)
    XCTAssertTrue(send.isEnabled)
    _ = try await server.request("logout", [:], token: key)
  }

  @MainActor func testSearchKeepsQueryAndCanResetItsScope() {
    let app = openChat()
    openChatSearch(app)
    let search = app.textFields["Search this space"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    search.typeText("moonrise")
    tapReady(app.buttons["Search filters"])
    tapReady(app.buttons["Files"].firstMatch)
    let reset = app.buttons["Reset filters"]
    XCTAssertTrue(reset.waitForExistence(timeout: 5))
    let photo = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'moonrise.jpg'")).firstMatch
    XCTAssertTrue(photo.waitForExistence(timeout: 8))
    XCTAssertTrue(photo.isHittable)
    if app.keyboards.firstMatch.exists { XCTAssertLessThan(photo.frame.maxY, app.keyboards.firstMatch.frame.minY) }
    capture("Search-files")
    tapReady(app.buttons["Done"].firstMatch)
    XCTAssertTrue(search.waitForNonExistence(timeout: 5))
    openChatSearch(app)
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    XCTAssertEqual(search.value as? String, "moonrise")
    tapReady(reset)
    XCTAssertTrue(reset.waitForNonExistence(timeout: 5))
    XCTAssertEqual(search.value as? String, "moonrise")
    tapReady(photo)
    XCTAssertTrue(app.images["openedPhoto"].waitForExistence(timeout: 10))
    tapReady(app.buttons["closePhoto"])
    XCTAssertTrue(app.tabBars.buttons["Drive"].isSelected)
  }

  @MainActor func testPhotoKeepsZoomThroughBothTurns() {
    let app = openRussianDemo()
    let device = XCUIDevice.shared
    defer { device.orientation = .portrait }
    tapReady(app.tabBars.buttons["Диск"])
    tapReady(app.buttons["Фото"])
    let photo = app.buttons["Открыть фото moonrise.jpg"]
    tapReady(photo)
    let image = app.images["openedPhoto"]
    XCTAssertTrue(image.waitForExistence(timeout: 8))
    let zoom = app.buttons["zoomPhoto"]
    assertTarget(zoom)
    image.doubleTap()
    let enlarged = app.buttons.matching(NSPredicate(format: "label == %@", "Уменьшить")).firstMatch
    XCTAssertTrue(enlarged.waitForExistence(timeout: 5))
    for direction in [UIDeviceOrientation.landscapeLeft, .landscapeRight, .portrait] {
      device.orientation = direction
      XCTAssertTrue(enlarged.waitForExistence(timeout: 5))
      XCTAssertTrue(zoom.isHittable)
      image.swipeDown()
      XCTAssertTrue(enlarged.exists)
    }
    capture("Zoom-restored")
    tapReady(zoom)
    tapReady(app.buttons["closePhoto"])
    XCTAssertTrue(photo.waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["Фото"].isSelected)
  }

  @MainActor private func openTogether(_ app: XCUIApplication) -> XCUIElement {
    tapReady(app.tabBars.buttons["Звонки"])
    tapReady(app.buttons["Только слушать"])
    let room = app.webViews.firstMatch
    tapReady(inRoom(room, "Вместе"))
    return room
  }

  // WebKit can expose aria-pressed options as switches. The visible title
  // stays stable as file sizes, selection numbers and vote totals change.
  @MainActor private func inRoom(_ room: XCUIElement, _ title: String) -> XCUIElement {
    room.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  @MainActor func testTogetherPhotoVote() async throws {
    let app = openRussianDemo()
    let server = TestServer(.demo)
    let session = try await server.request("demo", [:])
    let token = try XCTUnwrap(session["token"] as? String)
    func latest() async throws -> Int {
      let group = try await server.request("spaces/1", token: token)
      let channels = try XCTUnwrap(group["rooms"] as? [[String: Any]])
      let general = channels.first { $0["name"] as? String == "general" }
      return try XCTUnwrap(general?["latest"] as? Int)
    }
    let before = try await latest()
    let room = openTogether(app)
    tapReady(inRoom(room, "Выбрать вместе"))
    let start = room.buttons["Начать голосование"]
    XCTAssertTrue(start.waitForExistence(timeout: 5))
    XCTAssertFalse(start.isEnabled)
    tapReady(room.buttons["Выберите два фото"])
    tapReady(inRoom(room, "moonrise.jpg"))
    let one = room.buttons["Готово · 1/2"]
    XCTAssertTrue(one.waitForExistence(timeout: 5))
    XCTAssertFalse(one.isEnabled)
    tapReady(inRoom(room, "north-light.jpg"))
    tapReady(room.buttons["Готово · 2/2"])
    XCTAssertTrue(room.buttons["Заменить фото"].waitForExistence(timeout: 5))
    for name in ["moonrise.jpg", "north-light.jpg"] {
      XCTAssertTrue(room.images[name].waitForExistence(timeout: 10), name)
    }
    capture("Together-photos-ru")
    tapReady(start)
    let end = room.buttons["Завершить голосование"]
    XCTAssertTrue(end.waitForExistence(timeout: 8))
    tapReady(inRoom(room, "moonrise.jpg"))
    XCTAssertTrue(inRoom(room, "Голос можно изменить.").waitForExistence(timeout: 8))
    tapReady(room.buttons["Сравнить фото"])
    let options = room.buttons["К вариантам"]
    XCTAssertTrue(options.waitForExistence(timeout: 6))
    for name in ["moonrise.jpg", "north-light.jpg"] {
      XCTAssertTrue(room.images[name].waitForExistence(timeout: 8), name)
    }
    capture("Together-slider-ru")
    tapReady(options)
    XCTAssertTrue(inRoom(room, "Голос можно изменить.").waitForExistence(timeout: 6))
    let share = room.buttons["Поделиться итогами"]
    XCTAssertFalse(share.exists)
    tapReady(end)
    XCTAssertTrue(share.waitForExistence(timeout: 8))
    XCTAssertTrue(inRoom(room, "1 · 100%").waitForExistence(timeout: 5))
    capture("Together-results-ru")
    let dismiss = room.buttons["Убрать итоги"]
    tapReady(dismiss)
    XCTAssertTrue(inRoom(room, "Итоги исчезнут из звонка у всех участников.").waitForExistence(timeout: 5))
    tapReady(dismiss)
    XCTAssertTrue(dismiss.waitForNonExistence(timeout: 8))
    tapReady(inRoom(room, "Вместе"))
    tapReady(inRoom(room, "Выбрать вместе"))
    XCTAssertTrue(room.buttons["Выберите два фото"].waitForExistence(timeout: 5))
    tapReady(room.buttons["Закрыть"])
    tapReady(room.buttons["Завершить звонок"])
    XCTAssertTrue(room.waitForNonExistence(timeout: 8))
    let after = try await latest()
    XCTAssertEqual(before, after, "Dismissing the results must leave the channel unchanged.")
    _ = try await server.request("logout", [:], token: token)
  }

  @MainActor func testTogetherLocalVideoPicker() {
    let app = openRussianDemo()
    let room = openTogether(app)
    tapReady(inRoom(room, "Смотреть вместе"))
    tapReady(inRoom(room, "Другие способы просмотра"))
    tapReady(inRoom(room, "У каждого своя копия"))
    let choose = room.buttons["Выбрать видео"]
    XCTAssertTrue(choose.waitForExistence(timeout: 6))
    capture("Together-local-ru")
    // Reopening exercises cleanup of the previous WebKit completion handler.
    // Never enter either library or request access to a personal file.
    if #available(iOS 18.4, *) {
      let photos = app.buttons["Фото"]
      let files = app.buttons["Файлы"]
      let cancel = app.buttons["Отмена"]
      for attempt in 1...2 {
        tapReady(choose)
        XCTAssertTrue(photos.waitForExistence(timeout: 6))
        XCTAssertTrue(files.waitForExistence(timeout: 6))
        XCTAssertTrue(photos.isHittable && files.isHittable)
        if attempt == 1 { capture("Together-sources-ru") }
        if cancel.exists && cancel.isHittable {
          cancel.tap()
        } else {
          // A popover omits Cancel. Tap the dimmed area on the side
          // with more space, clear of both source buttons.
          let window = app.windows.firstMatch
          let bounds = window.frame
          let menu = photos.frame.union(files.frame)
          let y = menu.midY > bounds.midY ? (bounds.minY + menu.minY) / 2 : (menu.maxY + bounds.maxY) / 2
          window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: (y - bounds.minY) / bounds.height)).tap()
        }
        XCTAssertTrue(photos.waitForNonExistence(timeout: 5))
        XCTAssertFalse(files.exists)
        XCTAssertTrue(choose.isEnabled)
        XCTAssertFalse(room.buttons["Завершить просмотр"].exists)
      }
    }
    let back = room.buttons["Назад"].firstMatch
    tapReady(back)
    XCTAssertTrue(inRoom(room, "С моего устройства").waitForExistence(timeout: 5))
    XCTAssertTrue(inRoom(room, "У каждого своя копия").exists)
    tapReady(back)
    XCTAssertTrue(inRoom(room, "Смотреть вместе").waitForExistence(timeout: 5))
    XCTAssertTrue(inRoom(room, "Выбрать вместе").exists)
    tapReady(room.buttons["Закрыть"])
    tapReady(room.buttons["Завершить звонок"])
    XCTAssertTrue(room.waitForNonExistence(timeout: 8))
  }

  @MainActor func testSharedTimerKeepsTheCallOpen() {
    let app = openRussianDemo()
    let room = openTogether(app)
    tapReady(inRoom(room, "Смотреть вместе"))
    tapReady(inRoom(room, "Другие способы просмотра"))
    tapReady(inRoom(room, "Общий таймер"))
    tapReady(room.buttons["Открыть общий таймер"])
    let start = room.buttons["Начать отсчёт"]
    tapReady(start)
    let pause = room.buttons["Пауза"]
    XCTAssertTrue(pause.waitForExistence(timeout: 8))
    capture("Shared-timer-running")
    tapReady(pause)
    XCTAssertTrue(start.waitForExistence(timeout: 6))
    tapReady(room.buttons["Завершить просмотр"])
    XCTAssertTrue(start.waitForNonExistence(timeout: 5))
    tapReady(room.buttons["Завершить звонок"])
    XCTAssertTrue(room.waitForNonExistence(timeout: 8))
  }

  @MainActor func testCallsAndSearch() async throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture"]
    app.launch()
    XCTAssertTrue(app.buttons["Local test server"].waitForExistence(timeout: 8))
    app.buttons["Local test server"].tap()
    XCTAssertTrue(app.buttons["Open demo"].waitForExistence(timeout: 8))
    app.buttons["Open demo"].tap()
    XCTAssertTrue(app.spaceTitle("Afterglow").waitForExistence(timeout: 10))
    app.buttons["Search this space"].tap()
    let field = app.textFields["Search this space"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.tap()
    field.typeText("moonrise")
    XCTAssertTrue(
      app.descendants(matching: .any).matching(
        NSPredicate(format: "label CONTAINS[c] 'moonrise.jpg'")
      ).firstMatch.waitForExistence(timeout: 12))
    capture("Search")
    app.buttons["Done"].firstMatch.tap()
    app.tabBars.buttons["Calls"].tap()
    XCTAssertTrue(app.buttons["Start call"].waitForExistence(timeout: 5))
    capture("Calls")
    XCTAssertFalse(app.buttons["With video"].exists)
    XCTAssertTrue(app.buttons["Listen only"].waitForExistence(timeout: 10))
    app.buttons["Listen only"].tap()
    XCTAssertTrue(app.buttons["End call"].waitForExistence(timeout: 12))
    capture("Listen")
    app.buttons["End call"].tap()
    XCTAssertTrue(app.buttons["Start call"].waitForExistence(timeout: 6))
  }
  // Opt in with the isolated meeting from tests/mobile-room.cjs. The
  // simulator listens and never asks for a real capture permission.
  @MainActor func testConcurrentPresentations() async throws {
    guard let count = ProcessInfo.processInfo.environment["CORONA_TEST_PRESENTATIONS"],
      ["3", "6"].contains(count)
    else { throw XCTSkip("Requires two synthetic presenters on the local demo server.") }
    continueAfterFailure = false
    let app = XCUIApplication()
    let russian = ProcessInfo.processInfo.environment["CORONA_TEST_LANGUAGE"] == "ru"
    app.launchArguments += [
      "--local-fixture", "-AppleLanguages", russian ? "(ru)" : "(en)",
      "-AppleLocale", russian ? "ru_RU" : "en_US",
    ]
    app.launch()
    func web(_ label: String) -> XCUIElement {
      app.webViews.firstMatch.descendants(matching: .any)
        .matching(NSPredicate(format: "label == %@", label)).firstMatch
    }
    func tap(_ element: XCUIElement) {
      XCTAssertTrue(element.waitForExistence(timeout: 12))
      element.tap()
    }
    tap(app.buttons[russian ? "Тестовый сервер" : "Local test server"])
    tap(app.buttons[russian ? "Открыть демо" : "Open demo"])
    tap(app.tabBars.buttons[russian ? "Звонки" : "Calls"])
    tap(app.buttons[russian ? "Только слушать" : "Listen only"])

    let phone = XCUIDevice.shared
    defer { phone.orientation = .portrait }
    let schedule = web(russian ? "Развернуть экран Ника" : "Expand screen Nika")
    let route = web(russian ? "Развернуть экран Лев" : "Expand screen Lev")
    XCTAssertTrue(schedule.waitForExistence(timeout: 25))
    XCTAssertTrue(route.waitForExistence(timeout: 25))
    let share = web(russian ? "Показать экран" : "Share screen")
    let leave = web(russian ? "Завершить звонок" : "End call")
    // UIKit can rotate before WebKit has laid out the live room. The old
    // portrait controls can still be hittable on the left of the window.
    func checkGrid(landscape: Bool) async throws {
      let end = ContinuousClock.now + .seconds(10)
      var previous: [CGRect] = []
      while .now < end {
        let window = app.windows.firstMatch.frame
        // Either presenter can negotiate first. Compare their on-screen
        // positions without requiring a particular participant order.
        let screens = [schedule.frame, route.frame].sorted {
          landscape ? $0.minX < $1.minX : $0.minY < $1.minY
        }
        let first = screens[0]
        let second = screens[1]
        let frames = screens + [share.frame, leave.frame]
        let inside = frames.allSatisfy { !$0.isEmpty && window.insetBy(dx: -1, dy: -1).contains($0) }
        let placed =
          landscape
          ? first.maxX <= second.minX && first.minX < window.width * 0.2 && second.maxX > window.width * 0.8
            && abs(first.minY - second.minY) < 2
          : first.maxY <= second.minY && abs(first.minX - second.minX) < 2
        if (window.width > window.height) == landscape && inside && placed && previous == frames {
          for action in [schedule, route, share, leave] { XCTAssertTrue(action.isHittable, action.label) }
          return
        }
        previous = frames
        try await Task.sleep(for: .milliseconds(50))
      }
      XCTFail("Unsettled call grid in \(app.windows.firstMatch.frame), controls \(previous)")
    }
    XCTAssertTrue(share.waitForExistence(timeout: 5))
    try await checkGrid(landscape: false)
    capture("Dual-\(count)-portrait")
    tap(schedule)
    tap(web(russian ? "Увеличить" : "Zoom in"))
    tap(web(russian ? "Увеличить" : "Zoom in"))
    capture("Dual-\(count)-zoom")
    tap(web(russian ? "Лев" : "Lev"))
    tap(web(russian ? "Повернуть изображение" : "Rotate view"))
    tap(web(russian ? "К сетке" : "Return to grid"))

    phone.orientation = .landscapeLeft
    try await checkGrid(landscape: true)
    try captureLandscape("Dual-\(count)-landscape")
    phone.orientation = .landscapeRight
    try await checkGrid(landscape: true)
    try captureLandscape("Dual-\(count)-right")
    phone.orientation = .portrait
    try await checkGrid(landscape: false)
    tap(web(russian ? "Свернуть звонок" : "Minimize call"))
    let resume = app.buttons[russian ? "К звонку" : "Return to call"].firstMatch
    XCTAssertTrue(resume.waitForExistence(timeout: 6))
    tap(app.tabBars.buttons[russian ? "Чат" : "Chat"])
    phone.press(.home)
    app.activate()
    tap(resume)
    XCTAssertTrue(route.waitForExistence(timeout: 12))
    try await checkGrid(landscape: false)
    capture("Dual-\(count)-restored")
    tap(web(russian ? "Завершить звонок" : "End call"))
    XCTAssertTrue(app.webViews.firstMatch.waitForNonExistence(timeout: 8))
  }

  @MainActor func testRussianCallScreen() throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture", "-AppleLanguages", "(ru)", "-AppleLocale", "ru_RU"]
    app.launch()
    for title in ["Тестовый сервер", "Открыть демо"] {
      let action = app.buttons[title]
      XCTAssertTrue(action.waitForExistence(timeout: 10), title)
      action.tap()
    }
    let tab = app.tabBars.buttons["Звонки"]
    XCTAssertTrue(tab.waitForExistence(timeout: 10))
    tab.tap()
    let listen = app.buttons["Только слушать"]
    XCTAssertTrue(listen.waitForExistence(timeout: 10))
    capture("Calls-ru")
    listen.tap()
    let leave = app.buttons["Завершить звонок"]
    XCTAssertTrue(leave.waitForExistence(timeout: 12))
    capture("Listen-ru")
    let panel = inRoom(app.webViews.firstMatch, "Настройки звонка")
    XCTAssertTrue(panel.waitForExistence(timeout: 6))
    panel.tap()
    // WebKit can expose a selected control as a tab, button or switch.
    func control(_ title: String) -> XCUIElement {
      app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }
    XCTAssertTrue(control("Настройки").waitForExistence(timeout: 6))
    let room = app.webViews.firstMatch
    for name in ["Микрофон", "Вывод звука", "Камера", "Отразить своё видео", "Обработка звука", "Связь"] {
      XCTAssertTrue(inRoom(room, name).waitForExistence(timeout: 5), name)
    }
    XCTAssertFalse(control("Подавление эха").exists)
    capture("Audio-ru")
    let quality = inRoom(room, "Качество")
    XCTAssertTrue(quality.waitForExistence(timeout: 4))
    quality.tap()
    capture("Quality-ru")
    control("Связь").tap()
    XCTAssertTrue(app.staticTexts["Ждём участников"].waitForExistence(timeout: 5))
    XCTAssertTrue(inRoom(room, "Показатели сети").exists)
    control("Назад").tap()
    XCTAssertTrue(inRoom(room, "Обработка звука").waitForExistence(timeout: 5))
    control("Закрыть").tap()
    XCTAssertTrue(control("Камера").exists)
    let share = control("Показать экран")
    XCTAssertTrue(share.isHittable)
    #if targetEnvironment(simulator) && !canImport(ScreenCaptureKit)
      share.tap()
      let explanation = control("В симуляторе показ экрана недоступен. Откройте звонок на iPhone или iPad.")
      XCTAssertTrue(explanation.waitForExistence(timeout: 4))
      XCTAssertTrue(share.isEnabled && share.isHittable && leave.isHittable)
      capture("Share-retry")
    #endif
    XCTAssertTrue(control("Пригласить в звонок").exists)
    control("Свернуть звонок").tap()
    let resume = app.buttons["call.return"]
    XCTAssertTrue(resume.waitForExistence(timeout: 6))
    XCTAssertEqual(resume.label, "К звонку")
    app.tabBars.buttons["Чат"].tap()
    XCTAssertTrue(app.textFields["Сообщение"].waitForExistence(timeout: 6))
    capture("Minimized")
    XCTAssertTrue(resume.isHittable)
    resume.tap()
    XCTAssertTrue(resume.waitForNonExistence(timeout: 5))
    XCTAssertTrue(leave.waitForExistence(timeout: 6))
    assertTarget(leave)
    capture("Restored-room")
    XCTAssertTrue(control("Микрофон").exists)
    leave.tap()
    XCTAssertTrue(app.textFields["Сообщение"].waitForExistence(timeout: 6))
  }

  @MainActor func testPhotoOpensInChatAndDrive() throws {
    let app = openChat()
    func preview(_ label: String, _ title: String) {
      let photo = app.buttons[label].firstMatch
      // Other tests append messages to this shared demo. Bring the original
      // attachment back into the lazy list before looking for the button.
      if label == "moonrise.jpg" {
        XCTAssertTrue(app.spaceTitle("Afterglow", room: "general").waitForExistence(timeout: 8))
        for _ in 0..<8 {
          if photo.isHittable { break }
          app.swipeDown()
        }
      }
      XCTAssertTrue(photo.waitForExistence(timeout: 8))
      photo.tap()
      let done = app.buttons["closePhoto"]
      XCTAssertTrue(done.waitForExistence(timeout: 10))
      XCTAssertTrue(app.images["openedPhoto"].waitForExistence(timeout: 8))
      XCTAssertTrue(app.buttons["sharePhoto"].isHittable)
      XCTAssertFalse(app.otherElements["ActivityListView"].exists)
      capture(title)
      let image = app.images["openedPhoto"]
      let originalHeight = image.frame.height
      image.doubleTap()
      let enlarged = XCTNSPredicateExpectation(
        predicate: NSPredicate { object, _ in
          guard let view = object as? XCUIElement else { return false }
          return view.frame.height > originalHeight * 1.2
        }, object: image)
      XCTAssertEqual(XCTWaiter.wait(for: [enlarged], timeout: 4), .completed)
      XCTAssertTrue(done.isHittable)
      done.tap()
      XCTAssertTrue(done.waitForNonExistence(timeout: 6))
    }
    preview("moonrise.jpg", "Chat photo")
    app.tabBars.buttons["Drive"].tap()
    preview("View photo moonrise.jpg", "Drive photo")
  }

  @MainActor private func openChat(russian: Bool = false) -> XCUIApplication {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture"]
    if russian { app.launchArguments += ["-AppleLanguages", "(ru)", "-AppleLocale", "ru_RU"] }
    app.launch()
    let actions = russian ? ["Тестовый сервер", "Открыть демо"] : ["Local test server", "Open demo"]
    for title in actions {
      let action = app.buttons[title]
      XCTAssertTrue(action.waitForExistence(timeout: 10), title)
      action.tap()
    }
    let tab = app.tabBars.buttons[russian ? "Чат" : "Chat"]
    XCTAssertTrue(tab.waitForExistence(timeout: 10))
    tab.tap()
    XCTAssertTrue(app.textFields[russian ? "Сообщение" : "Message"].waitForExistence(timeout: 6))
    return app
  }

  @MainActor private func assertAbove(
    _ message: XCUIElement, _ control: XCUIElement, file: StaticString = #filePath, line: UInt = #line
  ) async throws {
    XCTAssertTrue(message.exists || message.waitForExistence(timeout: 6), file: file, line: line)
    XCTAssertTrue(control.exists || control.waitForExistence(timeout: 6), file: file, line: line)
    for _ in 0..<12 {
      let rect = message.frame
      // On rotation the keyboard and accessibility frames settle separately.
      // Ask for a hit point only after the row is back inside the viewport.
      if rect.height > 0 && rect.minY >= 0 && rect.maxY < control.frame.minY && message.isHittable { return }
      try await Task.sleep(for: .milliseconds(100))
    }
    XCTFail("Expected visible message \(message.frame) above \(control.frame)", file: file, line: line)
  }

  @MainActor func testChatComposer() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    let text = "Meet at the trailhead at six?"
    field.tap()
    field.typeText(text)
    app.buttons["Send message"].tap()
    let last = app.chatPost(text)
    try await assertAbove(last, field)
    field.typeText("I can bring the tripod,\ntwo lenses,\nthe filters,\nspare batteries\nand a light.")
    capture("Multiline")
    try await assertAbove(last, field)
    last.press(forDuration: 0.9)
    app.buttons["Reply"].firstMatch.tap()
    let cancel = app.buttons["Cancel reply"]
    capture("Reply")
    try await assertAbove(last, cancel)
    XCTAssertFalse(app.buttons["Jump to latest"].exists)
    let device = XCUIDevice.shared
    addTeardownBlock { @MainActor in XCUIDevice.shared.orientation = .portrait }
    device.orientation = .landscapeRight
    try await assertAbove(last, cancel)
    capture("Landscape")
    device.orientation = .portrait
    try await assertAbove(last, cancel)
    XCTAssertTrue((field.value as? String)?.contains("batteries") == true)
    cancel.tap()
    try await assertAbove(last, field)
    app.buttons["Send message"].tap()
    XCTAssertTrue(app.buttons["Hide keyboard"].waitForExistence(timeout: 5))
    app.buttons["Hide keyboard"].tap()
    capture("Sent")
  }

  @MainActor func testReturnToCallAfterSwitchingSpace() throws {
    let app = openChat()
    let calls = app.tabBars.buttons["Calls"]
    func selectSpace(_ name: String) {
      let picker = app.navigationBars.buttons["Switch space"]
      XCTAssertTrue(picker.waitForExistence(timeout: 5))
      picker.tap()
      let option = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
      XCTAssertTrue(option.waitForExistence(timeout: 5))
      option.tap()
      XCTAssertTrue(
        app.navigationBars.buttons.matching(NSPredicate(format: "value == %@", name)).firstMatch
          .waitForExistence(timeout: 6))
    }
    calls.tap()
    selectSpace("Afterglow")
    let listen = app.buttons["Listen only"]
    XCTAssertTrue(listen.waitForExistence(timeout: 6))
    listen.tap()
    let minimize = app.webViews.firstMatch.descendants(matching: .any)
      .matching(NSPredicate(format: "label == %@", "Minimize call")).firstMatch
    XCTAssertTrue(minimize.waitForExistence(timeout: 12))
    minimize.tap()
    let resume = app.buttons.matching(
      NSPredicate(format: "label == %@ AND value != nil", "Return to call")
    ).firstMatch
    XCTAssertTrue(resume.waitForExistence(timeout: 6))
    let room = try XCTUnwrap(resume.value as? String)
    XCTAssertFalse(room.isEmpty)
    selectSpace("Weekend club")
    XCTAssertTrue(app.staticTexts["End this call before joining another."].waitForExistence(timeout: 6))
    let other = app.buttons.matching(
      NSPredicate(format: "label == %@ OR label == %@", "Start call", "Join call")
    ).firstMatch
    XCTAssertTrue(other.exists)
    XCTAssertFalse(other.isEnabled)
    XCTAssertEqual(resume.value as? String, room)

    app.tabBars.buttons["Chat"].tap()
    let draft = "Keep this draft"
    let field = app.textFields["Message"]
    XCTAssertTrue(field.waitForExistence(timeout: 6))
    XCTAssertFalse(app.navigationBars.buttons["Call channel"].isEnabled)
    field.tap()
    field.typeText(draft)
    XCTAssertTrue(resume.isHittable)
    resume.tap()
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
    let end = app.buttons["End call"]
    XCTAssertTrue(end.waitForExistence(timeout: 6))
    end.tap()
    XCTAssertTrue(field.waitForExistence(timeout: 6))
    XCTAssertEqual(field.value as? String, draft)
    XCTAssertTrue(app.navigationBars.buttons["Call channel"].isEnabled)
    calls.tap()
    selectSpace("Afterglow")
  }

  @MainActor func testSpacePickerFromCalls() async throws {
    let app = openChat()
    for tab in ["Spaces", "Events"] {
      app.tabBars.buttons[tab].tap()
      let trigger = app.navigationBars.buttons["Switch space"]
      XCTAssertTrue(trigger.waitForExistence(timeout: 4), tab)
      trigger.tap()
      let done = app.buttons["spacePickerDone"]
      XCTAssertTrue(done.waitForExistence(timeout: 4), tab)
      done.tap()
    }
    app.tabBars.buttons["Calls"].tap()
    let picker = app.navigationBars.buttons["Switch space"]
    XCTAssertTrue(picker.waitForExistence(timeout: 5))
    picker.tap()
    let search = app.textFields["spacePickerSearch"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    XCTAssertFalse(app.keyboards.firstMatch.exists)
    assertTarget(search)
    search.tap()
    search.typeText("Weekend")
    let weekend = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Weekend club")).firstMatch
    XCTAssertTrue(weekend.waitForExistence(timeout: 5))
    capture("Picker")
    weekend.tap()
    XCTAssertTrue(
      app.navigationBars.buttons.matching(NSPredicate(format: "value == %@", "Weekend club")).firstMatch
        .waitForExistence(timeout: 6))
    XCTAssertTrue(app.tabBars.buttons["Calls"].isSelected)
    app.tabBars.buttons["Drive"].tap()
    picker.tap()
    app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Afterglow")).firstMatch.tap()
    XCTAssertTrue(
      app.navigationBars.buttons.matching(NSPredicate(format: "value == %@", "Afterglow")).firstMatch.waitForExistence(
        timeout: 6))
  }

  @MainActor func testReplyAndChannelDrafts() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    let question = "Which lens should we take?"
    let answer = "I can bring the 50 mm"
    field.tap()
    field.typeText(question)
    app.buttons["Send message"].tap()
    let message = app.chatPost(question)
    try await assertAbove(message, field)
    message.swipeRight()
    let cancel = app.buttons["Cancel reply"]
    XCTAssertTrue(cancel.waitForExistence(timeout: 4))
    let microphone = app.buttons["voice.start"]
    assertTarget(microphone)
    XCTAssertTrue(microphone.isEnabled)
    XCTAssertGreaterThan(microphone.frame.midX, field.frame.maxX)
    let center = microphone.frame.midX
    field.typeText(answer)
    XCTAssertFalse(microphone.exists)
    XCTAssertEqual(app.buttons["composer.submit"].frame.midX, center, accuracy: 1)
    try await assertAbove(message, cancel)
    capture("SwipeReply")
    app.spaceTitle("Afterglow", room: "general").tap()
    app.buttons["# field-trips"].firstMatch.tap()
    XCTAssertTrue(app.spaceTitle("Afterglow", room: "field-trips").waitForExistence(timeout: 5))
    XCTAssertFalse(cancel.exists)
    XCTAssertFalse(app.buttons["Send message"].exists)
    field.tap()
    field.typeText("Two seats left")
    app.spaceTitle("Afterglow", room: "field-trips").tap()
    app.buttons["# general"].firstMatch.tap()
    XCTAssertTrue(cancel.waitForExistence(timeout: 5))
    XCTAssertEqual(field.value as? String, answer)
    app.buttons["Send message"].tap()
    XCTAssertTrue(app.chatPost(answer).waitForExistence(timeout: 8))
    let source = app.buttons["Show original message"].firstMatch
    XCTAssertTrue(source.waitForExistence(timeout: 5))
    source.tap()
    try await assertAbove(message, field)
    app.spaceTitle("Afterglow", room: "general").tap()
    app.buttons["# field-trips"].firstMatch.tap()
    XCTAssertTrue(app.spaceTitle("Afterglow", room: "field-trips").waitForExistence(timeout: 5))
    XCTAssertEqual(field.value as? String, "Two seats left")
  }

  @MainActor func testRussianChat() async throws {
    let app = openChat(russian: true)
    let field = app.textFields["Сообщение"]
    let text = "Встречаемся у станции?"
    field.tap()
    field.typeText(text)
    app.buttons["Отправить сообщение"].tap()
    let last = app.chatPost(text)
    try await assertAbove(last, field)
    last.swipeRight()
    let cancel = app.buttons["Отменить ответ"]
    XCTAssertTrue(cancel.waitForExistence(timeout: 5))
    field.typeText("В шесть.\nЯ захвачу штатив.")
    try await assertAbove(last, cancel)
    capture("Reply-ru")
    cancel.tap()
    try await assertAbove(last, field)
  }

  @MainActor func testSearchRefreshesCachedChannel() async throws {
    let app = openChat()
    let server = TestServer(.demo)
    let login = try await server.request("demo", [:])
    let token = try XCTUnwrap(login["token"] as? String)
    let route = "spaces/1/rooms/1/messages"
    let suffix = String(UUID().uuidString.prefix(6))
    let previous = "Trail marker " + suffix
    let arrival = "Updated route " + suffix

    _ = try await server.request(route, ["text": previous], token: token)
    try await assertAbove(app.chatPost(previous), app.textFields["Message"])
    app.tabBars.buttons["Spaces"].tap()
    _ = try await server.request(route, ["text": arrival], token: token)
    app.buttons["Search this space"].tap()
    let field = app.textFields["Search this space"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.typeText(previous)
    let match = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", previous)).firstMatch
    XCTAssertTrue(match.waitForExistence(timeout: 8))
    match.tap()
    XCTAssertTrue(app.spaceTitle("Afterglow", room: "general").waitForExistence(timeout: 6))
    let latest = app.buttons["Jump to latest"]
    if latest.waitForExistence(timeout: 2) { latest.tap() }
    try await assertAbove(app.chatPost(arrival), app.textFields["Message"])
    _ = try await server.request("logout", [:], token: token)
  }

  @MainActor func testSearchFromChat() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    field.tap()
    field.typeText("Let me check the route")
    openChatSearch(app)
    let search = app.textFields["Search this space"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    search.typeText("enlarger")
    let match = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'booked the enlarger'")).firstMatch
    XCTAssertTrue(match.waitForExistence(timeout: 6))
    match.tap()
    XCTAssertTrue(app.spaceTitle("Afterglow", room: "darkroom").waitForExistence(timeout: 6))
    let original = app.chatPost("I booked the enlarger for Thursday. Bring your negatives.")
    try await assertAbove(original, field)
    XCTAssertFalse(app.buttons["Send message"].exists)
    app.spaceTitle("Afterglow", room: "darkroom").tap()
    app.buttons["# general"].firstMatch.tap()
    XCTAssertTrue(app.spaceTitle("Afterglow", room: "general").waitForExistence(timeout: 5))
    XCTAssertEqual(field.value as? String, "Let me check the route")
  }

  @MainActor func testDemoRoundTrip() async throws {
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture"]
    app.launch()
    if app.buttons["Local test server"].waitForExistence(timeout: 4) {
      app.buttons["Local test server"].tap()
      XCTAssertTrue(app.buttons["Open demo"].waitForExistence(timeout: 10))
      app.buttons["Open demo"].tap()
    }
    XCTAssertTrue(app.spaceTitle("Afterglow").waitForExistence(timeout: 15))
    capture("Spaces")
    app.tabBars.buttons["Chat"].tap()
    let field = app.textFields["Message"]
    XCTAssertTrue(field.waitForExistence(timeout: 6))
    capture("Chat")
    field.tap()
    let content = "Field test " + UUID().uuidString.prefix(6)
    field.typeText(String(content))
    app.buttons["Send message"].tap()
    XCTAssertTrue(app.chatPost(String(content)).waitForExistence(timeout: 8))
    let hide = app.buttons["Hide keyboard"]
    XCTAssertTrue(hide.waitForExistence(timeout: 5))
    hide.tap()
    XCTAssertFalse(hide.exists)
    app.tabBars.buttons["Drive"].tap()
    XCTAssertTrue(app.buttons["View photo moonrise.jpg"].waitForExistence(timeout: 8))
    capture("Drive")
    let search = app.textFields["Find a file"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    search.tap()
    search.typeText("Field-kit")
    XCTAssertTrue(app.buttons["Share field-kit.md"].waitForExistence(timeout: 4))
    XCTAssertFalse(app.buttons["View photo moonrise.jpg"].exists)
    app.buttons["Clear"].firstMatch.tap()
    XCTAssertTrue(app.buttons["View photo moonrise.jpg"].waitForExistence(timeout: 4))
    search.typeText("\n")
    app.tabBars.buttons["Events"].tap()
    XCTAssertTrue(app.buttons["Plan event"].waitForExistence(timeout: 8))
    capture("Events")
    app.tabBars.buttons["Chat"].tap()
    try await exerciseHistory(app)
    app.tabBars.buttons["Spaces"].tap()
  }
}
