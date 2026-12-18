import XCTest

/// Removing a computer runtime from Computers & runtimes: confirmation dialog, cancel,
/// live list refresh after removal, swipe-to-remove error handling, offline `force=true` removal,
/// permission gating for use-only shared computers, and keeping cloud runtimes out of swipe removal.
/// Offline fixture only.
final class RemoveRuntimeUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let codexInstanceId = "11111111-1111-4111-8111-111111111112"
    private let agyInstanceId = "11111111-1111-4111-8111-111111111111"
    private let offlineInstanceId = "11111111-1111-4111-8111-111111111113"
    private var codexId: String { "local_507f1f77bcf86cd799439011_mac-studio_codex_\(codexInstanceId)" }
    private var antigravityId: String { "local_507f1f77bcf86cd799439011_mac-studio_antigravity_\(agyInstanceId)" }
    private let claudeId = "local_507f1f77bcf86cd799439011_mac-studio"
    private var offlineId: String { "local_507f1f77bcf86cd799439011_travel-laptop_antigravity_\(offlineInstanceId)" }
    private let teammateId = "local_507f1f77bcf86cd799439012_teammate-mac"
    private let cloudId = "managed-cloud-1"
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
                            deviceId: "mac-studio", deviceLabel: "Mac Studio", instanceId: codexInstanceId, online: true, signedIn: true)
        let agy = runtime(id: antigravityId, provider: "antigravity", label: "Antigravity in Mac Studio",
                          deviceId: "mac-studio", deviceLabel: "Mac Studio", instanceId: agyInstanceId, online: true, signedIn: false)
        setRuntimes([claude, codex, agy])
        responses["DELETE /agent/devices/mac-studio/agents/\(codexInstanceId)"] = ["status": 204, "body": [:]]
        responses["DELETE /agent/devices/mac-studio/agents/claude-code"] = ["status": 204, "body": [:]]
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

        // Confirming removes the added UUID instance and refreshes Computers & runtimes live.
        setRuntimes([claude, agy])
        try write()
        removeButton.tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        alert.buttons["Remove Runtime"].tap()

        let gone = NSPredicate(format: "exists == false")
        expectation(for: gone, evaluatedWith: codexRow)
        waitForExpectations(timeout: 15)
        let claudeRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code")).firstMatch
        XCTAssertTrue(claudeRow.exists)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Antigravity")).firstMatch.exists)
        attach(app, "after-runtimes-list")

        // Removing the computer's default runtime uses its provider name (`claude-code`) and linked-CLI copy.
        claudeRow.swipeLeft()
        let swipeRemove = app.buttons["Remove"].firstMatch
        XCTAssertTrue(swipeRemove.waitForExistence(timeout: 5), "Swipe Remove action is missing on default runtime")
        attach(app, "swipe-remove-action")
        swipeRemove.tap()
        let defaultAlert = app.alerts["Remove Claude Code in Mac Studio?"]
        XCTAssertTrue(defaultAlert.waitForExistence(timeout: 5))
        XCTAssertTrue(defaultAlert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "The CLI sign-in on Mac Studio is yours and stays.")).firstMatch.exists)
        setRuntimes([agy])
        try write()
        defaultAlert.buttons["Remove Runtime"].tap()
        expectation(for: gone, evaluatedWith: claudeRow)
        waitForExpectations(timeout: 15)
    }

    func testRemoveRuntimeErrorShowsAlertAndKeepsRuntime() throws {
        let agy = runtime(id: antigravityId, provider: "antigravity", label: "Antigravity in Mac Studio",
                          deviceId: "mac-studio", deviceLabel: "Mac Studio", instanceId: agyInstanceId, online: true, signedIn: false)
        setRuntimes([agy])
        responses["DELETE /agent/devices/mac-studio/agents/\(agyInstanceId)"] = [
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

    func testOfflineRemovalSendsForceAndUseOnlyAndCloudCannotSwipeRemove() throws {
        let offlineAgy = runtime(id: offlineId, provider: "antigravity", label: "Antigravity in Travel Laptop",
                                 deviceId: "travel-laptop", deviceLabel: "Travel Laptop", instanceId: offlineInstanceId, online: false, signedIn: true)
        let teammate = runtime(id: teammateId, provider: "claude-code", label: "Claude Code in Robin's Mac",
                               deviceId: "teammate-mac", deviceLabel: "Robin's Mac", online: true, signedIn: false, shared: true)
        let cloud: [String: Any] = [
            "id": cloudId, "provider": "codex", "label": "Cloud Codex",
            "status": "active", "kind": "managed",
        ]
        setRuntimes([offlineAgy, teammate, cloud])
        // Only answer when `force=true` is passed, verifying offline removal sends it.
        responses["DELETE /agent/devices/travel-laptop/agents/\(offlineInstanceId)?force=true"] = ["status": 204, "body": [:]]
        try write()

        let app = launch()

        // Cloud (managed) runtime stays out of swipe removal (handled in AgentDetailView).
        let cloudRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Cloud Codex")).firstMatch
        XCTAssertTrue(cloudRow.waitForExistence(timeout: 30), "Cloud runtime did not load")
        cloudRow.swipeLeft()
        XCTAssertFalse(app.buttons["Remove"].waitForExistence(timeout: 2), "Cloud runtime offered swipe Remove")
        if !cloudRow.exists { app.navigationBars.buttons.element(boundBy: 0).tap() }

        // Teammate computer with use-only access has no remove entry.
        let teammateRow = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Claude Code")).firstMatch
        XCTAssertTrue(teammateRow.waitForExistence(timeout: 10), "Teammate runtime did not load")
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
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Travel Laptop is offline.")).firstMatch.exists,
                      "Offline confirmation wording did not appear")
        setRuntimes([teammate, cloud])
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
