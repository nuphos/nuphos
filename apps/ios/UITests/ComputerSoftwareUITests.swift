import XCTest

/// #6794: whoever manages a computer opens its software from the header's Update chip, updates
/// one CLI while the rest keep running, then the Nuphos runtime, watches Nuphos restart and sees
/// it up to date. Any computer works the same way. Uses a copy of the offline Runtimes fixture,
/// rewritten while the app runs as the backend would answer.
final class ComputerSoftwareUITests: XCTestCase {
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let runtime = "local_507f1f77bcf86cd799439011_pc-1"
    private var live: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/runtimes-desktop-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "computer-software-live-\(UUID().uuidString).json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let local = ["ownerUserId": "507f1f77bcf86cd799439011", "deviceId": "pc-1", "deviceLabel": "Acme build server", "online": true, "signedIn": true] as [String: Any]
        responses["GET /teams/\(team)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": runtime, "provider": "claude-code", "label": "Claude Code in Acme build server", "status": "active", "kind": "local", "local": local],
            ["id": "\(runtime)_codex", "provider": "codex", "label": "Codex in Acme build server", "status": "active", "kind": "local", "local": local],
        ]]]
        responses["POST /teams/\(team)/agent-runtimes/\(runtime)/update"] = ["status": 202, "body": [:] as [String: Any]]
    }

    override func tearDown() {
        XCUIDevice.shared.appearance = .light
        try? FileManager.default.removeItem(at: live)
    }

    func testWhoeverManagesItUpdatesOneCliThenNuphos() throws {
        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0")
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Update chip")
        XCTAssertEqual(chip.label, "Update", "An outdated computer does not say Update")
        attach(app, "0 Computers")
        chip.tap()
        XCTAssertTrue(text(app, "Software on this computer").waitForExistence(timeout: 10), "The software sheet does not open")
        XCTAssertTrue(text(app, "0.31.0").exists, "The newer runtime is not offered")
        XCTAssertTrue(text(app, "0.177.3").exists, "The newer Codex is not offered")
        XCTAssertFalse(app.descendants(matching: .any)["software-grok"].exists, "Grok updates itself and has no row")
        attach(app, "1 Sheet")

        // One CLI: only Codex restarts.
        app.buttons["update-codex"].tap()
        let codex = app.alerts["Update Codex?"]
        XCTAssertTrue(codex.waitForExistence(timeout: 5), "No confirmation before Codex restarts")
        XCTAssertTrue(codex.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "other Tasks keep running")).firstMatch.exists,
                      "The confirmation does not say other Tasks keep running")
        // The host notes the CLI's update before the backend answers.
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0", codexUpdating: true)
        try write()
        codex.buttons["Update and restart"].tap()
        XCTAssertTrue(text(app, "Restarting Codex…").waitForExistence(timeout: 10), "Codex's restart does not show")
        XCTAssertFalse(app.buttons["update-claude-code"].isEnabled, "A second update can start while one runs")
        attach(app, "2 Codex updating")

        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.177.3")
        try write()
        XCTAssertTrue(text(app, "Codex updated").waitForExistence(timeout: 20), "Codex's update does not end")
        XCTAssertTrue(text(app, "0.177.3 · Updated").exists, "Codex's row does not show its new version")
        attach(app, "3 Codex updated")

        // The page follows a CLI's update with the sheet closed, and drops Updating… once it is back.
        app.buttons["update-claude-code"].tap()
        let claude = app.alerts["Update Claude Code?"]
        XCTAssertTrue(claude.waitForExistence(timeout: 5), "No confirmation before Claude Code restarts")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.177.3", claudeUpdating: true)
        try write()
        claude.buttons["Update and restart"].tap()
        XCTAssertTrue(text(app, "Restarting Claude Code…").waitForExistence(timeout: 10), "Claude Code's restart does not show")
        close(app)
        XCTAssertTrue(chip.label.contains("Updating"), "The header does not show the update with the sheet closed")
        // It fails this time, so Claude Code stays outdated beside the runtime.
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.177.3", claudeError: "npm error code EACCES")
        try write()
        XCTAssertTrue(chip.wait(for: \.label, toEqual: "Update", timeout: 20), "The header stays on Updating… after the CLI is back")
        chip.tap()
        XCTAssertTrue(text(app, "Couldn't update Claude Code").waitForExistence(timeout: 10), "The failed update does not show when the sheet opens again")
        XCTAssertTrue(app.buttons["update-claude-code"].label == "Retry", "A failed CLI offers no Retry")
        attach(app, "4 Claude Code failed")

        // The runtime's Update restarts Nuphos on the computer.
        app.buttons["update-runtime"].tap()
        let confirm = app.alerts["Update Nuphos runtime?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "No confirmation before Nuphos restarts")
        XCTAssertTrue(confirm.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Every Task running on it stops")).firstMatch.exists,
                      "The confirmation does not say every Task stops")
        confirm.buttons["Update and restart"].tap()
        XCTAssertTrue(text(app, "Updating, restarting…").waitForExistence(timeout: 10), "The restart does not show")
        XCTAssertFalse(app.buttons["update-codex"].exists, "A CLI that is up to date says it is updating with Nuphos")
        attach(app, "5 Restarting")

        // Away while it restarts: it reports nothing, and the restart still shows.
        responses["GET /teams/\(team)/agent-runtimes/\(runtime)/status"] = ["status": 200, "body": ["online": false]]
        try write()
        sleep(4)
        XCTAssertTrue(text(app, "Updating, restarting…").exists, "The restart ends while the computer is away")

        // Back with the new versions.
        versions(runtime: "0.31.0", claude: "2.1.346", codex: "0.177.3")
        try write()
        XCTAssertTrue(text(app, "Updating, restarting…").waitForNonExistence(timeout: 20), "The update does not end")
        XCTAssertTrue(text(app, "Up to date").exists, "The sheet does not say it is up to date")
        XCTAssertFalse(app.buttons["update-runtime"].exists, "Update is offered with nothing to update")
        attach(app, "6 Up to date")
        close(app)
        XCTAssertTrue(chip.waitForNonExistence(timeout: 10), "The header still offers Update")
        app.buttons["actions-device:pc-1"].tap()
        app.buttons["software-menu-device:pc-1"].tap()
        XCTAssertTrue(text(app, "Up to date").waitForExistence(timeout: 10))
    }

    func testOneItIsSharedWithUpdatesIt() throws {
        computer(access: "use")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0")
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Update chip")
        chip.tap()
        // Whoever the computer is shared with updates it (#7535).
        XCTAssertTrue(app.buttons["update-runtime"].waitForExistence(timeout: 10), "One it is shared with is not offered Update")
        XCTAssertTrue(app.buttons["update-codex"].exists, "One it is shared with is not offered Update")
        XCTAssertFalse(text(app, "Ask whoever manages this computer to update it.").exists, "It still sends them to someone else")
        attach(app, "Shared with you")
    }

    /// A failed update says why, in the computer's own words and in full (#8193).
    func testAFailedUpdateSaysWhy() throws {
        let reason = """
        npm error code EACCES
        npm error syscall mkdir
        npm error path /usr/local/lib/node_modules/@anthropic-ai/claude-code/node_modules/.claude-code-a1b2c3d4
        """
        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0", claudeError: reason)
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Update chip")
        chip.tap()
        XCTAssertTrue(text(app, "Couldn't update Claude Code").waitForExistence(timeout: 10), "The failed update does not show")
        attach(app, "Failed, with the reason")
        XCTAssertTrue(text(app, reason).exists, "The failed update does not say why")
        XCTAssertTrue(text(app, "Other CLIs, Nuphos and Tasks on other CLIs were not affected.").exists,
                      "The failed update does not say what was not affected")
        XCTAssertFalse(text(app, "Try again").exists, "It says to try again though the reason may be elsewhere")
        XCTAssertEqual(app.buttons["update-claude-code"].label, "Retry", "A failed CLI offers no Retry")

        // A computer that gives no reason. With no update underway, the sheet reads it when it opens.
        close(app)
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0", claudeError: "")
        try write()
        chip.tap()
        XCTAssertTrue(text(app, "were not affected. Try again.").waitForExistence(timeout: 20), "With no reason it does not say to try again")
    }

    /// A reason that already says which version the CLI is still on is not followed by the same words again.
    func testAFailedUpdateSaysTheVersionOnce() throws {
        let reason = "Claude Code is still 2.1.310: npm on this computer found nothing newer. Check its npm registry and release-age settings."
        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0", claudeError: reason)
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Update chip")
        chip.tap()
        XCTAssertTrue(text(app, "Couldn't update Claude Code").waitForExistence(timeout: 10), "The failed update does not show")
        attach(app, "Failed, with the version in the reason")
        let shown = app.descendants(matching: .any)["software-state"].firstMatch.label
        XCTAssertTrue(shown.hasSuffix(reason + "\nOther CLIs, Nuphos and Tasks on other CLIs were not affected."), shown)
        XCTAssertEqual(shown.components(separatedBy: "is still").count - 1, 1, "It says which version it is still on more than once: \(shown)")
        XCTAssertTrue(app.staticTexts["Couldn't update"].exists, "The row says the version the reason already says")
    }

    /// A reason that names no version leaves it to the CLI's row, and an unknown version leaves nothing.
    func testAFailedUpdateShowsTheVersionItsReasonLeavesOut() throws {
        let reason = "npm error code ECONNREFUSED\nnpm error syscall connect\nnpm error errno ECONNREFUSED"
        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0", claudeError: reason)
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Update chip")
        chip.tap()
        XCTAssertTrue(text(app, "Couldn't update Claude Code").waitForExistence(timeout: 10), "The failed update does not show")
        attach(app, "Failed, with no version in the reason")
        XCTAssertTrue(app.staticTexts["2.1.310 · Couldn't update"].exists, "Nothing says which version the CLI is still on")
        let shown = app.descendants(matching: .any)["software-state"].firstMatch.label
        XCTAssertTrue(shown.hasSuffix(reason + "\nOther CLIs, Nuphos and Tasks on other CLIs were not affected."), shown)

        // The computer cannot tell which version it has. With no update underway, the sheet reads it when it opens.
        close(app)
        versions(runtime: "0.30.2", claude: nil, codex: "0.176.0", claudeError: reason)
        try write()
        chip.tap()
        XCTAssertTrue(app.staticTexts["Couldn't update"].waitForExistence(timeout: 20), "An unknown version changes what the row says")
        XCTAssertFalse(text(app, "· Couldn't update").exists, "The row has a place for a version it does not have")
    }

    /// A computer that drops mid-update is offline, not still installing (#8076).
    func testOfflineMidUpdateSaysOffline() throws {
        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0", codexUpdating: true)
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Updating chip")
        chip.tap()
        XCTAssertTrue(text(app, "Installing 0.177.3").waitForExistence(timeout: 10), "Codex's update does not show")

        // It drops: it reports nothing, and what was last read is not what is happening now.
        computer(access: "manage", online: false)
        responses["GET /teams/\(team)/agent-runtimes/\(runtime)/status"] = ["status": 200, "body": ["online": false]]
        try write()
        XCTAssertTrue(text(app, "Acme build server is offline").waitForExistence(timeout: 20), "The sheet does not say the computer is offline")
        XCTAssertFalse(text(app, "Installing 0.177.3").exists, "An offline computer still says it is installing")
        XCTAssertFalse(text(app, "Restarting Codex…").exists, "An offline computer still says Codex is restarting")
        XCTAssertFalse(app.buttons["update-claude-code"].isEnabled, "An offline computer offers Update")
        attach(app, "Offline mid-update")

        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.177.3")
        try write()
        XCTAssertTrue(text(app, "Codex updated").waitForExistence(timeout: 20), "The update does not end once it is back")

        // Nothing can be updated on an offline computer, so its header offers nothing.
        computer(access: "manage", online: false)
        try write()
        XCTAssertTrue(text(app, "Acme build server is offline").waitForExistence(timeout: 20))
        close(app)
        XCTAssertTrue(chip.waitForNonExistence(timeout: 10), "An offline computer's header still offers Update")
    }

    func testAPressedUpdateShowsBeforeTheServerAnswers() throws {
        computer(access: "manage")
        versions(runtime: "0.30.2", claude: "2.1.310", codex: "0.176.0")
        // A slow connection: the request to update is still on its way.
        responses["POST /teams/\(team)/agent-runtimes/\(runtime)/update"] = ["status": 202, "body": [:] as [String: Any], "delayMs": 20000]
        try write()
        let app = launch()

        let chip = app.buttons["software-device:pc-1"]
        XCTAssertTrue(chip.waitForExistence(timeout: 30), "A computer has no Update chip")
        chip.tap()
        app.buttons["update-codex"].tap()
        let confirm = app.alerts["Update Codex?"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "No confirmation before Codex restarts")
        confirm.buttons["Update and restart"].tap()

        XCTAssertTrue(text(app, "Installing 0.177.3").waitForExistence(timeout: 5), "A pressed Update shows no progress")
        XCTAssertTrue(text(app, "Restarting Codex…").exists, "A pressed Update says nothing about what is happening")
        XCTAssertFalse(app.buttons["update-claude-code"].isEnabled, "A second update can start while one is sent")
        attach(app, "Sent, not answered")
    }

    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    /// Down by its grabber; an iPad's sheet has none and closes from outside it.
    private func close(_ app: XCUIApplication) {
        let grabber = app.buttons["Sheet Grabber"]
        if grabber.exists {
            grabber.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(
                forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)), withVelocity: .fast, thenHoldForDuration: 0)
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.05)).tap()
        }
        XCTAssertTrue(text(app, "Software on this computer").waitForNonExistence(timeout: 10), "The sheet does not close")
    }

    private func text(_ app: XCUIApplication, _ value: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", value)).firstMatch
    }

    /// In Light, then in Dark.
    private func attach(_ app: XCUIApplication, _ name: String) {
        for (style, appearance) in [("Light", XCUIDevice.Appearance.light), ("Dark", .dark)] {
            XCUIDevice.shared.appearance = appearance
            sleep(1)
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = "\(name) \(style)"
            shot.lifetime = .keepAlways
            add(shot)
        }
        XCUIDevice.shared.appearance = .light
    }

    private func computer(access: String, online: Bool = true) {
        responses["GET /agent/devices"] = ["status": 200, "body": ["boxAvailable": true, "canCreateBox": true, "devices": [
            ["deviceId": "pc-1", "label": "Acme build server", "access": access, "online": online, "metricsStatus": "offline", "metrics": NSNull()],
        ]]]
    }

    private func versions(runtime current: String, claude: String?, codex: String, codexUpdating: Bool = false, claudeUpdating: Bool = false, claudeError: String? = nil) {
        responses["GET /teams/\(team)/agent-runtimes/\(runtime)/status"] = ["status": 200, "body": ["runtimeUpdate": [
            "state": current == "0.31.0" ? "current" : "available", "currentVersion": current, "latestVersion": "0.31.0",
            "releaseUrl": "https://example.com/releases",
            "targets": ["runtime", "claude-code", "codex"],
            "agents": [
                ["provider": "claude-code", "currentVersion": claude.map { $0 as Any } ?? NSNull(), "latestVersion": "2.1.346", "updating": claudeUpdating, "error": claudeError.map { $0 as Any } ?? NSNull()],
                ["provider": "codex", "currentVersion": codex, "latestVersion": "0.177.3", "updating": codexUpdating],
                ["provider": "grok", "currentVersion": "1.0.0"],
            ],
        ]]]
    }

    private func write() throws {
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }
}
