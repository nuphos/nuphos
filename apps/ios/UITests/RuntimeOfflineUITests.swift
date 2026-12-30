import XCTest

/// A conversation whose computer is offline says so before the person sends,
/// and offers another runtime (#3167). Uses a copy of the offline chats
/// fixture with the conversation on a computer that is offline.
final class RuntimeOfflineUITests: XCTestCase {
    private let sessionId = "agent-ops"
    private let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private let runtimeId = "local:preview:preview-mac:claude-code"
    private let offline = "The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime."
    private var live: URL!
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        continueAfterFailure = false
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        live = fixture.deletingLastPathComponent().appending(path: "runtime-offline-live-\(UUID().uuidString).json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        responses["GET /agent/conversations/\(sessionId)"] = ["status": 200, "body": conversation()]
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: live)
    }

    func testAnOfflineComputerOffersAnotherRuntimeBeforeSending() throws {
        try launch(online: false)

        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15), "The conversation did not load")
        XCTAssertTrue(hint.waitForExistence(timeout: 10), "An offline computer is not said before sending")
        let switchRuntime = app.buttons["Switch runtime"].firstMatch
        XCTAssertTrue(switchRuntime.isHittable, "The offline hint does not offer another runtime")
        let capture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        capture.name = "runtime-offline-3167-ios"
        capture.lifetime = .keepAlways
        add(capture)

        switchRuntime.tap()
        XCTAssertTrue(app.navigationBars["Choose runtime"].waitForExistence(timeout: 5), "Switch runtime did not open the runtimes")
    }

    func testAnOnlineComputerSaysNothing() throws {
        try launch(online: true)

        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15), "The conversation did not load")
        XCTAssertFalse(hint.waitForExistence(timeout: 3), "An online computer is called offline")
    }

    func testARefusedSendToAnOfflineComputerStillSaysOffline() throws {
        try launch(online: false, refused: true)

        XCTAssertTrue(hint.waitForExistence(timeout: 15))
        send()
        XCTAssertTrue(hint.exists, "An offline computer is no longer said to be offline")
        keep("offline-ios-refused")
        assertSwitchRuntimeOpensThePicker()
        try moveToPreviewCodex()

        // The message is still unsent, but nothing blames the runtime it left.
        XCTAssertTrue(hint.waitForNonExistence(timeout: 10), "After the move the chat still says to switch runtime")
        XCTAssertFalse(app.buttons["Switch runtime"].exists, "After the move the chat still offers to switch runtime")
        XCTAssertTrue(app.collectionViews["chat.transcript"].staticTexts["Not sent"].exists, "The unsent message is gone")
        XCTAssertTrue(app.buttons["Retry"].firstMatch.isHittable, "The unsent message cannot be resent")
        keep("offline-ios-moved")
    }

    func testAMoveFromAnotherDeviceClearsTheRefusal() throws {
        try launch(online: false, refused: true)

        XCTAssertTrue(hint.waitForExistence(timeout: 15))
        send()
        XCTAssertTrue(app.buttons["Switch runtime"].firstMatch.waitForExistence(timeout: 5))
        try serve(["GET /agent/conversations/\(sessionId)": conversation().merging(movedToCodex) { _, new in new }])

        XCTAssertTrue(hint.waitForNonExistence(timeout: 20), "The chat still says to switch runtime")
        XCTAssertFalse(app.buttons["Switch runtime"].exists, "The chat still offers to switch runtime")
        XCTAssertTrue(app.buttons["Retry"].firstMatch.isHittable, "The unsent message cannot be resent")
    }

    /// #8830: the computer is connected but the agent is not available on it.
    func testAnUnavailableAgentSaysWhyBeforeAndAfterARefusedSend() throws {
        // So a failing run still records the refused send.
        continueAfterFailure = true
        try launch(online: false, reason: longReason, refused: true)

        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15), "The conversation did not load")
        let why = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", String(longReason.prefix(80)))).firstMatch
        _ = why.waitForExistence(timeout: 10)
        keep("unavailable-ios-composer")
        XCTAssertTrue(why.exists, "The chat did not say why the agent is unavailable")
        XCTAssertFalse(hint.exists, "A connected computer was called offline")
        XCTAssertTrue(app.buttons["Switch runtime"].firstMatch.isHittable, "The hint does not offer another runtime")

        send()
        keep("unavailable-ios-refused")
        XCTAssertTrue(why.exists, "The refused send does not say why")
        XCTAssertFalse(hint.exists, "A refused send called a connected computer offline")
        assertSwitchRuntimeOpensThePicker()
    }

    // MARK: - Helpers

    private let longReason = "Codex could not start on this computer: the codex command was not found on the PATH that Nuphos searches. Install the Codex command line tool on Preview Mac, make sure it runs from a new terminal window, then reopen Nuphos there so it can check again. If Codex is already installed, its folder may be missing from the login shell's PATH."

    private func send() {
        let composer = app.textViews.firstMatch
        composer.tap()
        composer.typeText("Restart the crashed pods")
        app.buttons["Send"].firstMatch.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].staticTexts["Not sent"].waitForExistence(timeout: 10), "The send was not refused")
    }

    private func assertSwitchRuntimeOpensThePicker() {
        let switchRuntime = app.buttons["Switch runtime"].firstMatch
        XCTAssertTrue(switchRuntime.waitForExistence(timeout: 5), "A refused send does not offer another runtime")
        switchRuntime.tap()
        XCTAssertTrue(app.navigationBars["Choose runtime"].waitForExistence(timeout: 5), "Switch runtime did not open the runtimes")
    }

    /// In the open picker. The conversation reads as moved from here on.
    private func moveToPreviewCodex() throws {
        try serve([
            "POST /agent/conversations/\(sessionId)/runtime": movedToCodex,
            "GET /agent/conversations/\(sessionId)": conversation().merging(movedToCodex) { _, new in new },
        ])

        let codex = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Preview Codex"))
        XCTAssertTrue(codex.firstMatch.waitForExistence(timeout: 5), "The other runtime is not listed")
        // The first is its computer, which opens to show the runtime.
        if codex.count == 1 { codex.firstMatch.tap() }
        XCTAssertTrue(codex.element(boundBy: 1).waitForExistence(timeout: 5), "The other runtime cannot be picked")
        codex.element(boundBy: 1).tap()
        XCTAssertTrue(app.navigationBars["Choose runtime"].waitForNonExistence(timeout: 5), "Picking a runtime did not close the picker")
    }

    private let movedToCodex = [
        "runtimeId": "11111111-1111-4111-8111-111111111111", "runtimeLabel": "Preview Codex", "agentRuntime": "codex",
    ]

    /// Changes what the stubbed server answers from here on.
    private func serve(_ bodies: [String: Any]) throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        for (route, body) in bodies { responses[route] = ["status": 200, "body": body] }
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The hint row, wherever its text sits in the row's label.
    private var hint: XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", offline)).firstMatch
    }

    private func launch(online: Bool, reason: String? = nil, refused: Bool = false) throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        if refused {
            responses["POST /agent/chat"] = ["status": 409, "body": ["error": ["code": "runtime_offline", "message": "The computer is offline."]]]
        }
        var local: [String: Any] = ["ownerUserId": "preview", "deviceId": "preview-mac", "deviceLabel": "Preview Mac", "online": online, "signedIn": true]
        if let reason { local["probeError"] = reason }
        responses["GET /teams/\(teamId)/agent-runtimes"] = ["status": 200, "body": ["runtimes": [
            ["id": "11111111-1111-4111-8111-111111111111", "provider": "codex", "label": "Preview Codex", "status": "active", "kind": "development"],
            [
                "id": runtimeId, "provider": "claude-code", "label": "Claude Code in Preview Mac", "status": "active", "kind": "local",
                "local": local,
            ],
        ]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        app = XCUIApplication()
        app.launchArguments = [
            "-preview-home", "-preview-no-push",
            "-open-links", "https://nuphos.ai/teams/\(teamId)/agent/\(sessionId)",
        ]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
    }

    /// An idle conversation the person may move, on the computer's Claude Code.
    private func conversation() -> [String: Any] {
        [
            "sessionId": sessionId,
            "title": "Release ops",
            "messages": [
                ["id": "m0", "role": "user", "parts": [["type": "text", "text": "Is the release ready?"]], "createdAt": "2026-11-03T09:00:00.000Z"],
                ["id": "m1", "role": "assistant", "parts": [["type": "text", "text": "Signing is done. The upload is next."]], "createdAt": "2026-11-03T09:01:00.000Z"],
            ],
            "messagesFirstIndex": 0,
            "messageCount": 2,
            "transcriptUpdatedAt": "2026-11-03T09:01:00.000Z",
            "isOwner": true,
            "canManage": true,
            "readOnly": false,
            "agentRuntime": "claude-code",
            "runtimeId": runtimeId,
            "runtimeLabel": "Claude Code in Preview Mac",
            "runtimeState": [
                "schemaVersion": 2,
                "epoch": "test",
                "revision": 3,
                "state": "idle",
                "phase": "idle",
                "label": "Ready",
                "actions": ["send": true, "cancel": false, "reply": false, "steer": false],
            ],
        ]
    }
}
