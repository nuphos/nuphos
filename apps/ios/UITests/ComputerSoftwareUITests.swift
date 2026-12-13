import XCTest

/// #6798: the owner of a computer opens its software from the header's Update chip, sees its CLIs
/// listed without an Update, restarts Nuphos Desktop into the update it downloaded and sees it
/// back up to date. A teammate's computer shows no version. Uses a copy of the offline Runtimes
/// fixture, rewritten while the app runs as the backend would answer.
final class ComputerSoftwareUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let owner = "507f1f77bcf86cd799439011"
    private let teammate = "507f1f77bcf86cd799439012"
    private var live: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "computer-software-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let mine = ["ownerUserId": owner, "deviceId": "mac-1", "deviceLabel": "Acme studio Mac", "online": true, "signedIn": true] as [String: Any]
        let theirs = ["ownerUserId": teammate, "deviceId": "mac-2", "deviceLabel": "Acme design Mac", "online": true, "signedIn": true] as [String: Any]
        responses["GET /teams/\(team)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": "local_\(owner)_mac-1", "provider": "claude-code", "label": "Claude Code in Acme studio Mac", "status": "active", "kind": "local", "local": mine],
            ["id": "local_\(owner)_mac-1_codex", "provider": "codex", "label": "Codex in Acme studio Mac", "status": "active", "kind": "local", "local": mine],
            ["id": "local_\(teammate)_mac-2", "provider": "claude-code", "label": "Claude Code in Acme design Mac", "status": "active", "kind": "local", "local": theirs],
        ]]]
        for (runtime, version) in [("local_\(owner)_mac-1", "claude-code 2.1.310"), ("local_\(owner)_mac-1_codex", "codex 0.176.0"), ("local_\(teammate)_mac-2", "claude-code 2.1.346")] {
            responses["GET /teams/\(team)/agent-runtimes/\(runtime)/status"] = ["status": 200, "body": ["online": true, "runtimeAdapterVersion": version]]
        }
        responses["POST /teams/\(team)/computers/mac-1/app-update"] = ["status": 200, "body": ["ok": true]]
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testTheOwnerRestartsNuphosDesktopIntoItsUpdate() throws {
        devices(app: ["version": "0.140.0", "update": ["version": "0.141.0", "ready": true]], lastSeenAt: "2026-01-01T00:00:00.000Z")
        try write()

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()

        let chip = app.buttons["software-device:mac-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A person's computer has no software chip")
        XCTAssertEqual(chip.label, "Update", "A computer with a downloaded Nuphos Desktop update does not say Update")
        attach(app, "0 Computers")
        chip.tap()
        XCTAssertTrue(text(app, "Software on this computer").waitForExistence(timeout: 10), "The software sheet does not open")
        XCTAssertTrue(text(app, "0.141.0").exists, "The downloaded Nuphos Desktop is not offered")
        XCTAssertTrue(text(app, "2.1.310").waitForExistence(timeout: 10), "Claude Code's version is not listed")
        XCTAssertTrue(text(app, "0.176.0").exists, "Codex's version is not listed")
        XCTAssertFalse(app.buttons["update-claude-code"].exists || app.buttons["update-codex"].exists, "A person's CLIs are updated on that computer")
        XCTAssertTrue(text(app, "update those on that computer").exists, "The footnote does not say the CLIs are not changed")
        attach(app, "1 Sheet")

        app.buttons["restart-desktop"].tap()
        let confirm = app.alerts["Restart Nuphos on Acme studio Mac?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "No confirmation before Nuphos Desktop restarts")
        XCTAssertTrue(confirm.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "CLIs are not changed")).firstMatch.exists,
                      "The confirmation does not say the CLIs are not changed")
        attach(app, "2 Confirm")
        confirm.buttons["Restart to update"].tap()

        // Its host is still on the connection the Restart was asked on.
        XCTAssertTrue(text(app, "Restarting Nuphos…").waitForExistence(timeout: 10), "The sheet does not follow the restart")
        XCTAssertFalse(app.buttons["restart-desktop"].exists, "Restart is offered again while it restarts")
        attach(app, "3 Restarting")

        // Back on a new connection with the new version.
        devices(app: ["version": "0.141.0"], lastSeenAt: "2026-01-01T00:01:00.000Z")
        try write()
        XCTAssertTrue(text(app, "Nuphos Desktop is on the latest version.").waitForExistence(timeout: 20), "The sheet does not see it back up to date")
        attach(app, "4 Up to date")

        // Down by its grabber; an iPad's sheet has none and closes from outside it.
        let grabber = app.buttons["Sheet Grabber"]
        if grabber.exists {
            grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
                forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)), withVelocity: .fast, thenHoldForDuration: 0)
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)).tap()
        }
        XCTAssertTrue(text(app, "Software on this computer").waitForNonExistence(timeout: 10), "The sheet does not close")
        XCTAssertEqual(chip.label, "Software", "The header still offers an Update after the restart")

        // A teammate's computer: its CLI is listed, its Nuphos Desktop is not theirs to see.
        let theirs = app.buttons["software-device:mac-2"]
        XCTAssertTrue(theirs.waitForExistence(timeout: 5), "A teammate's computer with a runtime has no software chip")
        theirs.tap()
        XCTAssertTrue(text(app, "Only the owner of Acme design Mac can update Nuphos on it.").waitForExistence(timeout: 10),
                      "A teammate's computer does not say who updates it")
        XCTAssertTrue(text(app, "2.1.346").waitForExistence(timeout: 10), "The teammate's Claude Code version is not listed")
        XCTAssertFalse(app.buttons["restart-desktop"].exists, "Restart is offered on a teammate's computer")
        attach(app, "5 Teammate")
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

    private func devices(app: [String: Any], lastSeenAt: String) {
        responses["GET /agent/devices"] = ["status": 200, "body": ["boxAvailable": true, "canCreateBox": true, "devices": [
            ["deviceId": "mac-1", "label": "Acme studio Mac", "access": "owner", "online": true, "lastSeenAt": lastSeenAt, "app": app, "metricsStatus": "offline", "metrics": NSNull()],
            ["deviceId": "mac-2", "label": "Acme design Mac", "access": "use", "online": true, "lastSeenAt": "2026-01-01T00:00:00.000Z", "metricsStatus": "offline", "metrics": NSNull()],
        ]]]
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }
}
