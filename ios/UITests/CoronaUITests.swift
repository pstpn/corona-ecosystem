import XCTest

final class CoronaUITests: XCTestCase {
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
  @MainActor private func exerciseHistory(_ app: XCUIApplication) async throws {
    let source = URL(string: "http://127.0.0.1:7480/api/v1")!
    let network = URLSession(configuration: .ephemeral)
    func post(_ path: String, _ payload: [String: Any], token: String = "") async throws -> [String:
      Any]
    {
      var request = URLRequest(url: source.appendingPathComponent(path))
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.setValue("native", forHTTPHeaderField: "X-Corona-Client")
      if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
      request.httpBody = try JSONSerialization.data(withJSONObject: payload)
      let (bytes, response) = try await network.data(for: request)
      guard (response as? HTTPURLResponse)?.statusCode == 200 else {
        throw URLError(.badServerResponse)
      }
      return try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
    }
    let login = try await post("demo", [:])
    let key = try XCTUnwrap(login["token"] as? String)
    func markers() async throws -> (Int, Int) {
      var request = URLRequest(url: source.appendingPathComponent("spaces/1"))
      request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
      let (bytes, _) = try await network.data(for: request)
      let group = try XCTUnwrap(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
      let channels = try XCTUnwrap(group["rooms"] as? [[String: Any]])
      return (
        try XCTUnwrap(channels.first?["lastRead"] as? Int),
        try XCTUnwrap(channels.first?["latest"] as? Int)
      )
    }
    let route = "spaces/1/rooms/1/messages"
    let batch = String(UUID().uuidString.prefix(6))
    for index in 1...23 {
      _ = try await post(
        route, ["text": "Gallery selection " + batch + " · " + String(index)], token: key)
    }
    let last = "Gallery selection " + batch + " · 23"
    XCTAssertTrue(app.staticTexts[last].waitForExistence(timeout: 12))
    app.swipeDown()
    app.swipeDown()
    let message = "New arrival " + batch
    _ = try await post(route, ["text": message], token: key)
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
    _ = try await post("logout", [:], token: key)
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
    XCTAssertTrue(app.buttons["Audio only"].waitForExistence(timeout: 5))
    capture("Calls")
    XCTAssertTrue(app.buttons["With video"].exists)
    XCTAssertTrue(app.buttons["Listen only"].waitForExistence(timeout: 10))
    app.buttons["Listen only"].tap()
    XCTAssertTrue(app.buttons["End call"].waitForExistence(timeout: 12))
    capture("Listen")
    app.buttons["End call"].tap()
    XCTAssertTrue(app.buttons["Audio only"].waitForExistence(timeout: 6))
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
    listen.tap()
    let leave = app.buttons["Завершить звонок"]
    XCTAssertTrue(leave.waitForExistence(timeout: 12))
    capture("Listen-ru")
    leave.tap()
    XCTAssertTrue(listen.waitForExistence(timeout: 6))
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
    XCTAssertTrue(app.buttons["Share moonrise.jpg"].waitForExistence(timeout: 8))
    capture("Drive")
    let search = app.textFields["Find a file"]
    XCTAssertTrue(search.waitForExistence(timeout: 5))
    search.tap()
    search.typeText("Field-kit")
    XCTAssertTrue(app.buttons["Share field-kit.md"].waitForExistence(timeout: 4))
    XCTAssertFalse(app.buttons["Share moonrise.jpg"].exists)
    app.buttons["Clear"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Share moonrise.jpg"].waitForExistence(timeout: 4))
    search.typeText("\n")
    app.tabBars.buttons["Events"].tap()
    XCTAssertTrue(app.buttons["Plan event"].waitForExistence(timeout: 8))
    capture("Events")
    app.tabBars.buttons["Chat"].tap()
    try await exerciseHistory(app)
    app.tabBars.buttons["Spaces"].tap()
  }
}
