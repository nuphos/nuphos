import XCTest

/// Moving an offline Bot to another runtime clears its chat's offline strip:
/// the move changes the Bot's runtime, and so its presence, without anyone
/// posting, so only reading who is here again clears the strip (#5399).
final class BotRuntimeSwitchUITests: XCTestCase {
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let cloudRuntime = "11111111-1111-4111-8111-111111111111"
    private let laptop = "local:preview:preview-mac:claude-code"
    private let otherSignedOut = "local:preview:preview-mac:codex"
    private let offline: [String: Any] = ["state": "offline", "reason": "computer_offline"]
    private var live: URL!
    private var responses: [String: Any] = [:]

    override func setUpWithError() throws { continueAfterFailure = false }

    func testMovingAnOfflineBotToAnotherRuntimeClearsItsStrip() throws {
        let app = try launch()
        let strip = offlineStrip(in: app)
        XCTAssertTrue(strip.waitForExistence(timeout: 20), "The offline Bot's chat did not say its computer is away")
        XCTAssertTrue(app.staticTexts["Offline"].exists, "The Bot's status line did not say Offline")

        let switchRuntime = app.buttons["Switch runtime"].firstMatch
        XCTAssertTrue(switchRuntime.waitForExistence(timeout: 10), "The owner was not offered another runtime")
        switchRuntime.tap()
        let picker = app.navigationBars["Choose runtime"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "Switch runtime did not open the runtimes")

        let runtime = app.descendants(matching: .any)["agent-\(cloudRuntime)"].firstMatch
        if !runtime.waitForExistence(timeout: 5) {
            app.descendants(matching: .any)["box-runtime:\(cloudRuntime)"].firstMatch.tap()
            XCTAssertTrue(runtime.waitForExistence(timeout: 5), "The picker did not list another runtime to move to")
        }
        runtime.tap()
        XCTAssertTrue(picker.waitForNonExistence(timeout: 10), "The picker stayed up after choosing a runtime")

        // The move is done: the Bot now answers from the cloud runtime, which is up.
        try rewrite(presence: ["state": "online"])
        XCTAssertTrue(strip.waitForNonExistence(timeout: 25), "The chat still says the computer is offline after the Bot moved")
        XCTAssertFalse(app.staticTexts["Offline"].exists, "The Bot's status line still says Offline after it moved")
        shot("bot-runtime-switch-cleared")
    }

    /// The Bot's own runtime stays in its picker though its computer reports it signed out, checked and
    /// offering its sign-in; another signed out there stays hidden.
    func testTheBotsSignedOutRuntimeStaysInThePickerAndSignsIn() throws {
        for style in ["dark", "light"] {
            let app = try launch(signedOut: true, style: style)
            let switchRuntime = app.buttons["Switch runtime"].firstMatch
            XCTAssertTrue(switchRuntime.waitForExistence(timeout: 20), "The owner was not offered another runtime")
            switchRuntime.tap()
            XCTAssertTrue(app.navigationBars["Choose runtime"].waitForExistence(timeout: 10), "Switch runtime did not open the runtimes")

            let row = app.descendants(matching: .any)["agent-\(laptop)"].firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10), "The Bot's signed-out runtime is not in its picker")
            XCTAssertTrue(row.label.contains("Signed out") && row.label.contains("Sign in"), "Its row does not offer its sign-in: \(row.label)")
            XCTAssertFalse(app.descendants(matching: .any)["agent-\(otherSignedOut)"].firstMatch.exists, "Another signed-out runtime is listed")
            shot("picker-current-signed-out-\(style)")
            row.tap()
            XCTAssertTrue(app.buttons["Sign In"].waitForExistence(timeout: 15), "Choosing it does not open its sign-in")
            shot("picker-current-signed-out-sign-in")
        }
    }

    // MARK: - Helpers

    private func offlineStrip(in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.containing(
            NSPredicate(format: "label BEGINSWITH %@", "The computer running this runtime is offline")).firstMatch
    }

    private func launch(signedOut: Bool = false, style: String = "light") throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        live = URL.temporaryDirectory.appending(path: "bot-runtime-switch-\(UUID()).json")
        let file: URL = live
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }

        // The chat is the Bot's own, so the strip and the Switch runtime button are its Bot's.
        var channel = try XCTUnwrap(responses["GET /agent/conversations/chat-bot-plain"] as? [String: Any])
        var body = try XCTUnwrap(channel["body"] as? [String: Any])
        body["botId"] = "bot-plain"
        channel["body"] = body
        responses["GET /agent/conversations/chat-bot-plain"] = channel
        // The Bot's own conversation, which the chat reads to offer the move.
        responses["GET /agent/conversations/bot-plain"] = ["status": 200, "body": [
            "sessionId": "bot-plain", "title": "Release notes", "messages": [], "messagesFirstIndex": 0,
            "messageCount": 0, "isOwner": true, "canManage": true, "readOnly": false,
            "agentRuntime": "claude-code", "runtimeId": laptop, "runtimeLabel": "Claude Code in Preview Mac",
            "runtimeState": ["schemaVersion": 2, "epoch": "test", "revision": 1, "state": "idle",
                             "phase": "idle", "label": "Ready",
                             "actions": ["send": true, "cancel": false, "reply": false, "steer": false]],
        ]]
        // Its computer is off; the cloud runtime is the one to move to.
        var runtimes: [[String: Any]] = [
            ["id": cloudRuntime, "provider": "codex", "label": "Preview Codex", "status": "active", "kind": "development"],
            ["id": laptop, "provider": "claude-code", "label": "Claude Code in Preview Mac", "status": "active",
             "kind": "local",
             "local": ["ownerUserId": "preview", "deviceId": "preview-mac", "deviceLabel": "Preview Mac",
                       "online": signedOut, "signedIn": !signedOut]],
        ]
        if signedOut {
            runtimes.append(["id": otherSignedOut, "provider": "codex", "label": "Codex in Preview Mac", "status": "active",
                             "kind": "local",
                             "local": ["ownerUserId": "preview", "deviceId": "preview-mac", "deviceLabel": "Preview Mac",
                                       "online": true, "signedIn": false]])
            responses["GET /agent/devices"] = ["status": 200, "body": ["devices": [
                ["deviceId": "preview-mac", "label": "Preview Mac", "online": true, "access": "owner"],
            ]]]
        }
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": runtimes]]
        responses["POST /agent/conversations/bot-plain/runtime"] = ["status": 200, "body": [
            "runtimeId": cloudRuntime, "runtimeLabel": "Preview Codex", "agentRuntime": "codex",
        ]]
        try rewrite(presence: offline)

        let app = XCUIApplication()
        // The app's own theme setting: the CI simulator ignores a system appearance change.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "chats", "-appTheme", style]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let row = app.staticTexts["Release notes"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20)); row.tap()
        return app
    }

    /// Who is here, as the server answers it now.
    private func rewrite(presence: [String: Any]) throws {
        responses["GET /agent/conversations/chat-bot-plain/agents"] = ["status": 200, "body": ["agents": [[
            "sessionId": "bot-plain", "title": "Release notes", "ownerId": "507f1f77bcf86cd799439011",
            "avatar": "02-leonardo", "provider": "claude-code", "presence": presence,
        ]]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
