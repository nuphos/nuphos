import UIKit
import XCTest

/// The Runtimes page offers this iPhone as a computer only in a build with the in-app runtime.
/// The UI-test build has no runtime, so `-preview-this-iphone` stands in for it: the rows show
/// as Off and cannot turn on. Without it the page is what it was before. Offline fixture.
final class ThisIPhoneUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"

    func testThisIPhoneIsOfferedAboveTheComputers() throws {
        let app = try launch(offered: true, computers: true)
        let header = app.descendants(matching: .any)["this-iphone"]
        XCTAssertTrue(header.waitForExistence(timeout: 10), "No This iPhone heading")
        let device = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        XCTAssertTrue(header.label.contains("This \(device)"), "The heading reads \(header.label)")
        let enable = app.buttons["this-iphone-enable"]
        XCTAssertTrue(enable.exists, "No Use this iPhone")
        XCTAssertTrue(enable.label.contains("Use this \(device)"), "The action reads \(enable.label)")
        XCTAssertFalse(app.buttons["this-iphone-stop"].exists, "Stop shows while this iPhone is off")
        attach(app, "this-iphone-off")
        // The computer can start below the fold in landscape or at larger text sizes.
        let list = app.collectionViews.firstMatch
        let computer = list.staticTexts["Robin's Mac"].firstMatch
        for _ in 0..<5 where !computer.exists { list.swipeUp(velocity: .slow) }
        XCTAssertTrue(computer.waitForExistence(timeout: 10), "The computers are gone")
    }

    func testThisIPhoneTakesThePlaceOfTheEmptyState() throws {
        let app = try launch(offered: true, computers: false)
        XCTAssertTrue(app.descendants(matching: .any)["this-iphone"].waitForExistence(timeout: 10), "No This iPhone heading")
        XCTAssertTrue(app.buttons["this-iphone-enable"].exists, "No Use this iPhone")
        XCTAssertFalse(app.descendants(matching: .any)["runtimes-empty"].exists, "The empty state shows beside This iPhone")
    }

    func testABuildWithoutTheRuntimeShowsNoCard() throws {
        let app = try launch(offered: false, computers: true)
        XCTAssertTrue(app.staticTexts["Robin's Mac"].waitForExistence(timeout: 10), "The Runtimes page did not load")
        XCTAssertFalse(app.descendants(matching: .any)["this-iphone"].exists, "This iPhone shows without the runtime")
        XCTAssertFalse(app.buttons["this-iphone-enable"].exists, "Use this iPhone shows without the runtime")
    }

    func testABuildWithoutTheRuntimeKeepsTheEmptyState() throws {
        let app = try launch(offered: false, computers: false)
        XCTAssertTrue(app.descendants(matching: .any)["runtimes-empty"].waitForExistence(timeout: 10), "No empty state")
        XCTAssertFalse(app.descendants(matching: .any)["this-iphone"].exists, "This iPhone shows without the runtime")
    }

    private func launch(offered: Bool, computers: Bool) throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        var responses = try JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "runtimes-desktop-responses.json"))) as! [String: Any]
        if !computers {
            let runtimes = "GET /teams/\(team)/agent-runtimes"
            responses[runtimes] = ["status": 200, "body": ["runtimes": []]]
            responses["GET /agent/devices"] = ["status": 200, "body": ["devices": []]]
        }
        let fixture = FileManager.default.temporaryDirectory.appending(path: "this-iphone-responses.json")
        try JSONSerialization.data(withJSONObject: responses).write(to: fixture)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + (offered ? ["-preview-this-iphone"] : [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        let page = app.buttons["Computers & runtimes"].firstMatch
        XCTAssertTrue(page.waitForExistence(timeout: 10), "No Computers & runtimes on the toolbar")
        page.tap()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
