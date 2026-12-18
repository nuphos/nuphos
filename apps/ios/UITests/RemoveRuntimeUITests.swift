import XCTest

/// Removing a computer runtime from Computers & runtimes: confirmation dialog, cancel,
/// live list refresh after removal, offline `force=true` removal, permission gating for
/// use-only shared computers, and server error handling. Offline fixture only.
final class RemoveRuntimeUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let codexId = "local_507f1f77bcf86cd799439011_mac-studio_codex_inst-codex-2"
    private let antigravityId = "local_507f1f77bcf86cd799439011_mac-studio_antigravity_inst-agy-1"
    private let claudeId = "local_507f1f77bcf86cd799439011_mac-studio"
    private let offlineId = "local_507f1f77bcf86cd799439011_travel-laptop_antigravity_inst-off-1"
    private let teammateId = "local_507f1f77bcf86cd799439012_teammate-mac"
    private var live: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "remove-runtime-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /agent/devices"] = ["status": 200, "body": ["devices": [
            ["deviceId": "mac-studio", "label": "Mac Studio", "access": "owner", "online": true,
             "metricsStatus": "offline", "metrics": NSNull()],
            ["deviceId": "travel-laptop", "label": "Travel Laptop", "access": "owner", "online": false,
             "metricsStatus": "offline", "metrics": NSNull()],
            ["deviceId": "teammate-mac", "label": "Robin's Mac", "access": "use", "online": true,
             "metricsStatus": "offline", "metrics": NSNull()],
        ]]]
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testRemoveRuntimeFromDetailDialogCancelConfirmAndRefresh() throws {
        let claude = runtime(id: claudeId, provider: "claude-code", label: "Claude Code in Mac Studio",
                             deviceId: "mac-studio", deviceLabel: "Mac Studio", online: true, signedIn: true)
        let codex = runtime(id: codexId, provider: "codex", label: "Codex in Mac Studio",
                            deviceId: "mac-studio", deviceLabel: "Mac Studio", instanceId: "inst-codex-2", online: true, signedIn: true)
        let agy = runtime(id: antigravityId, provider: "antigravity", label: "Antigravity in Mac Studio",
                          deviceId: "mac-studio", deviceLabel: "Mac Studio", instanceId: "inst-agy-1", online: true, signedIn: false)
        setRuntimes([claude, codex, agy])
        responses["DELETE /agent/devices/mac-studio/agents/inst-codex-2"] = ["status": 204, "body": [:]]
        try write()

        let app = launch()
        let codexRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Codex")).firstMatch
        XCTAssertTrue(codexRow.waitForExistence(timeout: 30), "The Codex runtime is not listed")
        attach(app, "before-runtimes-list")

        codexRow.tap()
        XCTAssertTrue(app.staticTexts["Signed In"].waitForExistence(timeout: 15), "Signed-in status did not appear")
        let removeButton = app.buttons["remove-runtime-button"].firstMatch
        XCTAssertTrue(removeButton.waitForExistence(timeout: 10), "Remove Runtime button is missing")
        attach(app, "runtime-detail-remove-entry")

        // Opening the confirmation dialog and cancelling must leave the runtime untouched.
        removeButton.tap()
        let alert = app.alerts["Remove Codex in Mac Studio?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "Remove confirmation dialog did not appear")
        XCTAssertTrue(alert.staticTexts["This removes the runtime and its sign-in from Mac Studio. Your conversation history stays in Nuphos."].exists,
                      "Confirmation message does not match Desktop copy")
        attach(app, "remove-confirmation-dialog")
        alert.buttons["Cancel"].tap()
        XCTAssertTrue(app.staticTexts["Signed In"].waitForExistence(timeout: 5), "Cancel dismissed the runtime view")

        // Confirming removes the runtime and refreshes Computers & runtimes live.
        setRuntimes([claude, agy])
        try write()
        removeButton.tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        alert.buttons["Remove Runtime"].tap()

        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: codexRow)
        waitForExpectations(timeout: 15)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code")).firstMatch.exists)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch.exists)
        attach(app, "after-runtimes-list")
    }

    func testRemoveRuntimeErrorShowsAlertAndKeepsRuntime() throws {
        let agy = runtime(id: antigravityId, provider: "antigravity", label: "Antigravity in Mac Studio",
                          deviceId: "mac-studio", deviceLabel: "Mac Studio", instanceId: "inst-agy-1", online: true, signedIn: false)
        setRuntimes([agy])
        responses["DELETE /agent/devices/mac-studio/agents/inst-agy-1"] = [
            "status": 500,
            "body": ["error": ["message": "Could not reach the computer."]],
        ]
        try write()

        let app = launch()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 30), "Antigravity row did not load")

        // Error path via swipe action on Computers & runtimes.
        row.swipeLeft()
        let swipeRemove = app.buttons["Remove"].firstMatch
        XCTAssertTrue(swipeRemove.waitForExistence(timeout: 5), "Swipe Remove action is missing")
        swipeRemove.tap()

        let confirm = app.alerts["Remove Antigravity in Mac Studio?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Swipe confirmation alert did not appear")
        confirm.buttons["Remove Runtime"].tap()

        let failure = app.alerts["Could not remove runtime"]
        XCTAssertTrue(failure.waitForExistence(timeout: 15), "Error alert did not appear after failed removal")
        XCTAssertTrue(failure.staticTexts["Could not reach the computer."].exists)
        attach(app, "remove-error-alert")
        failure.buttons["OK"].tap()
        XCTAssertTrue(row.exists, "Failed removal removed the row anyway")
    }

    func testOfflineRemovalSendsForceAndUseOnlyComputerCannotRemove() throws {
        let offlineAgy = runtime(id: offlineId, provider: "antigravity", label: "Antigravity in Travel Laptop",
                                 deviceId: "travel-laptop", deviceLabel: "Travel Laptop", instanceId: "inst-off-1", online: false, signedIn: true)
        let teammate = runtime(id: teammateId, provider: "claude-code", label: "Claude Code in Robin's Mac",
                               deviceId: "teammate-mac", deviceLabel: "Robin's Mac", online: true, signedIn: false, shared: true)
        setRuntimes([offlineAgy, teammate])
        // Only answer when `force=true` is passed, verifying offline removal sends it.
        responses["DELETE /agent/devices/travel-laptop/agents/inst-off-1?force=true"] = ["status": 204, "body": [:]]
        try write()

        let app = launch()

        // Teammate computer with use-only access has no remove entry.
        let teammateRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code")).firstMatch
        XCTAssertTrue(teammateRow.waitForExistence(timeout: 30), "Teammate runtime did not load")
        teammateRow.swipeLeft()
        XCTAssertFalse(app.buttons["Remove"].waitForExistence(timeout: 2), "Use-only computer offered swipe Remove")
        if teammateRow.exists { teammateRow.tap() }
        XCTAssertTrue(app.staticTexts["Ask its owner to sign in"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["remove-runtime-button"].exists, "Use-only computer offered Remove Runtime")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // Offline computer shows offline wording and removes with `force=true`.
        let offlineRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch
        XCTAssertTrue(offlineRow.waitForExistence(timeout: 10), "Offline runtime did not load")
        offlineRow.tap()
        let removeButton = app.buttons["remove-runtime-button"].firstMatch
        XCTAssertTrue(removeButton.waitForExistence(timeout: 10), "Offline computer runtime cannot be removed")
        removeButton.tap()

        let alert = app.alerts["Remove Antigravity in Travel Laptop?"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        XCTAssertTrue(alert.staticTexts["Travel Laptop is offline. The runtime leaves this team now, and Travel Laptop deletes it and its sign-in the next time it connects."].exists,
                      "Offline confirmation wording did not appear")
        setRuntimes([teammate])
        try write()
        alert.buttons["Remove Runtime"].tap()

        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: offlineRow)
        waitForExpectations(timeout: 15)
        XCTAssertTrue(teammateRow.exists)
    }

    // MARK: - Helpers

    private func runtime(
        id: String, provider: String, label: String,
        deviceId: String, deviceLabel: String,
        instanceId: String? = nil, online: Bool, signedIn: Bool, shared: Bool = false
    ) -> [String: Any] {
        var local: [String: Any] = [
            "ownerUserId": shared ? "507f1f77bcf86cd799439012" : "507f1f77bcf86cd799439011",
            "deviceId": deviceId,
            "deviceLabel": deviceLabel,
            "online": online,
            "signedIn": signedIn,
        ]
        if let instanceId { local["instanceId"] = instanceId }
        if shared { local["shared"] = ["level": "full"] }
        return [
            "id": id, "provider": provider, "label": label,
            "status": "active", "kind": "local", "local": local,
        ]
    }

    private func setRuntimes(_ list: [[String: Any]]) {
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": list]]
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
