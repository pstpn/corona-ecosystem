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

  func request(_ path: String, _ body: [String: Any]? = nil, token: String = "") async throws -> [String: Any] {
    var request = URLRequest(url: URL(string: origin + "/api/v1/" + path)!)
    request.setValue("native", forHTTPHeaderField: "X-Corona-Client")
    if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    if let body {
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (bytes, response) = try await network.data(for: request)
    guard (response as? HTTPURLResponse)?.statusCode == 200 else {
      throw URLError(.badServerResponse)
    }
    return try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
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
    XCTAssertTrue(app.staticTexts[last].waitForExistence(timeout: 12))
    app.swipeDown()
    app.swipeDown()
    let message = "New arrival " + batch
    _ = try await server.request(route, ["text": message], token: key)
    let jump = app.buttons["New messages"]
    XCTAssertTrue(jump.waitForExistence(timeout: 8))
    XCTAssertFalse(app.staticTexts[message].isHittable)
    let whileReading = try await markers()
    XCTAssertLessThan(whileReading.0, whileReading.1)
    jump.tap()
    XCTAssertTrue(app.staticTexts[message].waitForExistence(timeout: 8))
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
    app.navigationBars.buttons["# general"].tap()
    app.buttons["# field-trips"].firstMatch.tap()
    let quote = app.buttons["Show original message"].firstMatch
    XCTAssertTrue(quote.waitForExistence(timeout: 8))
    quote.tap()
    let originalMessage = app.scrollViews.staticTexts[note].firstMatch
    try await assertAbove(originalMessage, app.textFields["Message"])
    let recent = "The new time is six · " + batch
    _ = try await server.request(archive, ["text": recent], token: key)
    XCTAssertTrue(jump.waitForExistence(timeout: 8))
    XCTAssertTrue(originalMessage.isHittable)
    XCTAssertFalse(app.staticTexts[recent].exists)
    jump.tap()
    try await assertAbove(app.scrollViews.staticTexts[recent].firstMatch, app.textFields["Message"])
    _ = try await server.request("logout", [:], token: key)
  }
  @MainActor private func tapReady(_ item: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertTrue(item.waitForExistence(timeout: 10), file: file, line: line)
    if !item.isEnabled || !item.isHittable {
      let ready = XCTNSPredicateExpectation(
        predicate: NSPredicate(format: "enabled == true AND hittable == true"), object: item)
      XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 6), .completed, item.label, file: file, line: line)
    }
    item.tap()
  }

  @MainActor private func openRussianDemo() -> XCUIApplication {
    continueAfterFailure = false
    XCUIDevice.shared.orientation = .portrait
    let app = XCUIApplication()
    app.launchArguments += ["--local-fixture", "-AppleLanguages", "(ru)", "-AppleLocale", "ru_RU"]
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
    XCTAssertTrue(app.staticTexts["Afterglow"].waitForExistence(timeout: 8))
    return app
  }

  @MainActor func testDrivePhotoFilters() {
    let app = openRussianDemo()
    tapReady(app.tabBars.buttons["Диск"])
    let file = app.buttons["Поделиться field-kit.md"]
    let moon = app.buttons["Открыть фото moonrise.jpg"]
    let north = app.buttons["Открыть фото north-light.jpg"]
    let search = app.textFields["Найти файл"]
    XCTAssertTrue(file.waitForExistence(timeout: 8))
    tapReady(app.segmentedControls.buttons["Фото"])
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
    XCTAssertTrue(app.segmentedControls.buttons["Все файлы"].isSelected)
    XCTAssertFalse(app.buttons["Очистить"].exists)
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
    tapReady(room.buttons["Закрыть"])
    tapReady(room.buttons["Завершить звонок"])
    XCTAssertTrue(room.waitForNonExistence(timeout: 8))
  }

  @MainActor func testSharedTimerKeepsTheCallOpen() {
    let app = openRussianDemo()
    let room = openTogether(app)
    tapReady(inRoom(room, "Смотреть вместе"))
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
    XCTAssertTrue(app.staticTexts["Afterglow"].waitForExistence(timeout: 10))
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
    let panel = app.buttons["Настройки звонка"]
    XCTAssertTrue(panel.waitForExistence(timeout: 6))
    panel.tap()
    // WebKit can expose a selected control as a tab, button or switch.
    func control(_ title: String) -> XCUIElement {
      app.webViews.firstMatch.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }
    XCTAssertTrue(control("Настройки").waitForExistence(timeout: 6))
    XCTAssertTrue(control("Зеркало").waitForExistence(timeout: 5))
    XCTAssertFalse(control("Подавление эха").exists)
    capture("Audio-ru")
    let quality = control("Качество")
    XCTAssertTrue(quality.waitForExistence(timeout: 4))
    quality.tap()
    capture("Quality-ru")
    control("Ещё").tap()
    control("Связь").tap()
    XCTAssertTrue(app.staticTexts["Ожидаем участников"].waitForExistence(timeout: 5))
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
    let resume = app.buttons["К звонку"].firstMatch
    XCTAssertTrue(resume.waitForExistence(timeout: 6))
    app.tabBars.buttons["Чат"].tap()
    XCTAssertTrue(app.textFields["Сообщение"].waitForExistence(timeout: 6))
    capture("Minimized")
    XCTAssertTrue(resume.isHittable)
    resume.tap()
    XCTAssertTrue(resume.waitForNonExistence(timeout: 5))
    XCTAssertTrue(leave.waitForExistence(timeout: 6))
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
        XCTAssertTrue(app.navigationBars.buttons["# general"].waitForExistence(timeout: 8))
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
    let last = app.scrollViews.staticTexts[text].firstMatch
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
    let search = app.searchFields.firstMatch
    XCTAssertTrue(search.waitForExistence(timeout: 5))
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
    let message = app.scrollViews.staticTexts[question].firstMatch
    try await assertAbove(message, field)
    message.swipeRight()
    let cancel = app.buttons["Cancel reply"]
    XCTAssertTrue(cancel.waitForExistence(timeout: 4))
    field.typeText(answer)
    try await assertAbove(message, cancel)
    capture("SwipeReply")
    app.navigationBars.buttons["# general"].tap()
    app.buttons["# field-trips"].firstMatch.tap()
    XCTAssertTrue(app.navigationBars.buttons["# field-trips"].waitForExistence(timeout: 5))
    XCTAssertFalse(cancel.exists)
    XCTAssertFalse(app.buttons["Send message"].exists)
    field.tap()
    field.typeText("Two seats left")
    app.navigationBars.buttons["# field-trips"].tap()
    app.buttons["# general"].firstMatch.tap()
    XCTAssertTrue(cancel.waitForExistence(timeout: 5))
    XCTAssertEqual(field.value as? String, answer)
    app.buttons["Send message"].tap()
    XCTAssertTrue(app.staticTexts[answer].waitForExistence(timeout: 8))
    let source = app.buttons["Show original message"].firstMatch
    XCTAssertTrue(source.waitForExistence(timeout: 5))
    source.tap()
    try await assertAbove(message, field)
    app.navigationBars.buttons["# general"].tap()
    app.buttons["# field-trips"].firstMatch.tap()
    XCTAssertTrue(app.navigationBars.buttons["# field-trips"].waitForExistence(timeout: 5))
    XCTAssertEqual(field.value as? String, "Two seats left")
  }

  @MainActor func testRussianChat() async throws {
    let app = openChat(russian: true)
    let field = app.textFields["Сообщение"]
    let text = "Встречаемся у станции?"
    field.tap()
    field.typeText(text)
    app.buttons["Отправить сообщение"].tap()
    let last = app.scrollViews.staticTexts[text].firstMatch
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
    try await assertAbove(app.scrollViews.staticTexts[previous].firstMatch, app.textFields["Message"])
    app.tabBars.buttons["Spaces"].tap()
    _ = try await server.request(route, ["text": arrival], token: token)
    app.buttons["Search this space"].tap()
    let field = app.textFields["Search this space"]
    XCTAssertTrue(field.waitForExistence(timeout: 5))
    field.typeText(previous)
    let match = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", previous)).firstMatch
    XCTAssertTrue(match.waitForExistence(timeout: 8))
    match.tap()
    XCTAssertTrue(app.navigationBars.buttons["# general"].waitForExistence(timeout: 6))
    let latest = app.buttons["Jump to latest"]
    if latest.waitForExistence(timeout: 2) { latest.tap() }
    try await assertAbove(app.scrollViews.staticTexts[arrival].firstMatch, app.textFields["Message"])
    _ = try await server.request("logout", [:], token: token)
  }

  @MainActor func testSearchFromChat() async throws {
    let app = openChat()
    let field = app.textFields["Message"]
    field.tap()
    field.typeText("Let me check the route")
    app.navigationBars.buttons["Search this space"].tap()
    let search = app.textFields["Search this space"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    search.typeText("enlarger")
    let match = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'booked the enlarger'")).firstMatch
    XCTAssertTrue(match.waitForExistence(timeout: 6))
    match.tap()
    XCTAssertTrue(app.navigationBars.buttons["# darkroom"].waitForExistence(timeout: 6))
    let original = app.scrollViews.staticTexts["I booked the enlarger for Thursday. Bring your negatives."].firstMatch
    try await assertAbove(original, field)
    XCTAssertFalse(app.buttons["Send message"].exists)
    app.navigationBars.buttons["# darkroom"].tap()
    app.buttons["# general"].firstMatch.tap()
    XCTAssertTrue(app.navigationBars.buttons["# general"].waitForExistence(timeout: 5))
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
    XCTAssertTrue(app.staticTexts["Afterglow"].waitForExistence(timeout: 15))
    capture("Spaces")
    app.tabBars.buttons["Chat"].tap()
    let field = app.textFields["Message"]
    XCTAssertTrue(field.waitForExistence(timeout: 6))
    capture("Chat")
    field.tap()
    let content = "Field test " + UUID().uuidString.prefix(6)
    field.typeText(String(content))
    app.buttons["Send message"].tap()
    XCTAssertTrue(app.staticTexts[String(content)].waitForExistence(timeout: 8))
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
