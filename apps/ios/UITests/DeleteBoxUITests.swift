import XCTest

/// #3675: a Box's owner deletes it from Computers & runtimes, with Desktop's confirmation.
/// Uses a copy of the offline Runtimes fixture, rewritten while the app runs.
final class DeleteBoxUITests: XCTestCase {
    private var live: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "delete-box-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testTheOwnerDeletesABoxAfterConfirming() throws {
        let mine: [String: Any] = ["deviceId": "box-1", "label": "Computer 1", "access": "owner", "box": ["state": "running"], "metricsStatus": "offline", "metrics": NSNull()]
        let shared: [String: Any] = ["deviceId": "box-2", "label": "Shared Box", "access": "use", "online": true, "box": ["state": "running"], "metricsStatus": "offline", "metrics": NSNull()]
        devices([mine, shared])
        responses["DELETE /agent/devices/box-1"] = ["status": 200, "body": ["ok": true]]
        try write()

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        XCTAssertTrue(app.staticTexts["Shared Box"].waitForExistence(timeout: 30))
        let actions = app.buttons["actions-device:box-1"]
        XCTAssertTrue(actions.waitForExistence(timeout: 5), "Its owner has no menu on the Box")
        actions.tap()
        let delete = app.buttons["Delete computer"]
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "Its owner cannot delete a Box")
        delete.tap()

        let confirm = app.alerts["Delete Computer 1?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "No confirmation before deleting")
        // The backend no longer lists it once deleted.
        devices([shared])
        try write()
        confirm.buttons["Delete computer"].tap()

        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: app.staticTexts["Computer 1"])
        waitForExpectations(timeout: 15)
        XCTAssertTrue(app.staticTexts["Shared Box"].exists)

        // Delete is in the computer's menu: one it is shared with adds runtimes there, and only its owner deletes it (#7535).
        let sharedActions = app.buttons["actions-device:box-2"]
        XCTAssertTrue(sharedActions.waitForExistence(timeout: 5), "A running Box shared with you offers no New runtime")
        sharedActions.tap()
        XCTAssertTrue(app.buttons["New runtime"].waitForExistence(timeout: 5), "A running Box shared with you offers no New runtime")
        XCTAssertFalse(app.buttons["Delete computer"].exists, "One it is shared with is offered Delete")
    }

    private func devices(_ list: [[String: Any]]) {
        responses["GET /agent/devices"] = ["status": 200, "body": ["boxAvailable": true, "canCreateBox": true, "devices": list]]
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }
}
