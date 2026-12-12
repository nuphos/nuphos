import XCTest

/// #6794: an administrator who manages a Box sees its versions from Computers & runtimes,
/// updates it, watches it restart and sees the new versions once it is back. Uses a copy of
/// the offline Runtimes fixture, rewritten while the app runs as the backend would answer.
final class BoxUpdateUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let runtime = "local_507f1f77bcf86cd799439011_box-1"
    private var live: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "box-update-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let local = ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "box-1", "deviceLabel": "Build box", "online": true, "signedIn": true] as [String: Any]
        responses["GET /teams/\(team)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": runtime, "provider": "claude-code", "label": "Claude Code in Build box", "status": "active", "kind": "local", "local": local],
            ["id": "\(runtime)_codex", "provider": "codex", "label": "Codex in Build box", "status": "active", "kind": "local", "local": local],
        ]]]
        responses["POST /teams/\(team)/agent-runtimes/\(runtime)/update"] = ["status": 202, "body": ["version": "0.31.0"]]
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testAnAdministratorUpdatesABoxAndSeesItsNewVersions() throws {
        box(updating: false)
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.164.0")
        try write()

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let open = app.buttons["versions-device:box-1"]
        XCTAssertTrue(open.waitForExistence(timeout: 30), "A Box has no Versions and updates")
        attach(app, "0 Computers")
        open.tap()
        XCTAssertTrue(text(app, "→ 0.31.0").waitForExistence(timeout: 10), "The newer runtime is not offered")
        XCTAssertTrue(text(app, "→ 2.1.346").exists, "The newer Claude Code is not offered")
        XCTAssertTrue(text(app, "→ 0.177.3").exists, "The newer Codex is not offered")
        attach(app, "1 Versions")

        let update = app.buttons["box-update"]
        XCTAssertTrue(update.isEnabled, "A running Box cannot be updated")
        update.tap()
        let confirm = app.alerts["Update Build box?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "No confirmation before the restart")
        // The backend notes the restart on the Box before it answers.
        box(updating: true)
        try write()
        confirm.buttons["Update"].tap()
        XCTAssertTrue(text(app, "Updating, restarting…").waitForExistence(timeout: 10), "The restart does not show")
        XCTAssertFalse(update.isEnabled, "Update can be sent again while the Box restarts")
        attach(app, "2 Updating")

        // The host is back with the new CLIs.
        box(updating: false)
        versions(runtime: "0.31.0", claude: "2.1.346", codex: "0.177.3")
        try write()
        XCTAssertTrue(text(app, "Updated. New models are available now.").waitForExistence(timeout: 20), "The update does not end")
        XCTAssertFalse(text(app, "→ 0.31.0").exists, "An installed version is still offered")
        attach(app, "3 Updated")
    }

    private func text(_ app: XCUIApplication, _ value: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", value)).firstMatch
    }

    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func box(updating: Bool) {
        var box: [String: Any] = ["state": "running"]
        if updating { box["updateStartedAt"] = "2026-01-01T00:00:00.000Z" }
        responses["GET /agent/devices"] = ["status": 200, "body": ["boxAvailable": true, "canCreateBox": true, "devices": [
            ["deviceId": "box-1", "label": "Build box", "access": "owner", "online": true, "box": box, "metricsStatus": "offline", "metrics": NSNull()],
        ]]]
    }

    private func versions(runtime current: String, claude: String, codex: String) {
        responses["GET /teams/\(team)/agent-runtimes/\(runtime)/status"] = ["status": 200, "body": ["runtimeUpdate": [
            "state": current == "0.31.0" ? "current" : "available", "currentVersion": current, "latestVersion": "0.31.0",
            "releaseUrl": "https://example.com/releases",
            "agents": [
                ["provider": "claude-code", "currentVersion": claude, "latestVersion": "2.1.346"],
                ["provider": "codex", "currentVersion": codex, "latestVersion": "0.177.3"],
            ],
        ]]]
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }
}
