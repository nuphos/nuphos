import XCTest

/// The Runtimes page offers Desktop on each computer the device list names a desktop for,
/// whether or not it has a runtime, and on no other. Offline fixture.
final class RuntimesDesktopUITests: XCTestCase {
    func testDesktopButtonFollowsTheDeviceList() {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        // Computers & runtimes is on the home toolbar since #3343.
        let computers = app.buttons["Computers & runtimes"].firstMatch
        XCTAssertTrue(computers.waitForExistence(timeout: 10), "No Computers & runtimes on the toolbar")
        computers.tap()

        XCTAssertTrue(app.staticTexts["Robin's Mac"].waitForExistence(timeout: 10), "The Runtimes page did not load")
        // Open computer desktop is in each computer's menu.
        app.buttons["actions-device:macbook"].tap()
        XCTAssertTrue(app.buttons["desktop-device:macbook"].waitForExistence(timeout: 5), "Your computer with a runtime has no Desktop button")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap() // A tap below puts the menu away.
        // A teammate's computer shared with you adds runtimes (#7625), but opens no desktop:
        // the backend names a desktop only for the viewer's own computer.
        app.buttons["actions-device:teammate-mac"].tap()
        XCTAssertTrue(app.buttons["new-runtime-device:teammate-mac"].waitForExistence(timeout: 5), "A computer shared with you has no New runtime")
        XCTAssertFalse(app.buttons["desktop-device:teammate-mac"].exists, "A teammate's computer has a Desktop button")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.92)).tap()

        app.buttons["actions-device:mac-mini"].tap()
        let agentless = app.buttons["desktop-device:mac-mini"]
        XCTAssertTrue(agentless.waitForExistence(timeout: 5), "Your computer with no runtime has no Desktop button")
        agentless.tap()
        XCTAssertTrue(app.buttons["Close desktop"].waitForExistence(timeout: 10), "The desktop viewer did not open")
    }
}
