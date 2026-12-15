import XCTest

final class CoronaUITests:XCTestCase {
    private func capture(_ name:String) {
        let shot=XCTAttachment(screenshot:XCUIScreen.main.screenshot())
        shot.name=name
        shot.lifetime = .keepAlways
        add(shot)
    }
    func testDemoRoundTrip() {
        continueAfterFailure=false
        let app=XCUIApplication()
        app.launch()
        if app.buttons["Local test server"].waitForExistence(timeout:4){
            app.buttons["Local test server"].tap()
            XCTAssertTrue(app.buttons["Open demo"].waitForExistence(timeout:10))
            app.buttons["Open demo"].tap()
        }
        XCTAssertTrue(app.staticTexts["Afterglow"].waitForExistence(timeout:15))
        capture("Spaces")
        app.tabBars.buttons["Chat"].tap()
        let field=app.textFields["Message"]
        XCTAssertTrue(field.waitForExistence(timeout:6))
        capture("Chat")
        field.tap()
        let content="Field test "+UUID().uuidString.prefix(6)
        field.typeText(String(content))
        app.buttons["Send message"].tap()
        XCTAssertTrue(app.staticTexts[String(content)].waitForExistence(timeout:8))
        if app.buttons["Hide keyboard"].exists{app.buttons["Hide keyboard"].tap()}
        app.tabBars.buttons["Drive"].tap()
        XCTAssertTrue(app.buttons["Share Moonrise.jpg"].waitForExistence(timeout:8))
        capture("Drive")
        app.tabBars.buttons["Events"].tap()
        XCTAssertTrue(app.buttons["Plan event"].waitForExistence(timeout:8))
        capture("Events")
        app.tabBars.buttons["Spaces"].tap()
    }
}
