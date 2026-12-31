import XCTest

/// Live voice calls in 1:1 Bot chats (#7392): call entry in the empty composer,
/// active call bar states (listening / muted / end), subscription gating, minutes
/// exhausted notice, and omission in group chats. Uses an offline fixture copy.
final class LiveVoiceUITests: XCTestCase {
    private static let teamId = "64b5f1c2e4b0a1d2c3e4f5a6"
    private static let prices = #"{"pro":"$50.00 / month","scale":"$100.00 / month"}"#

    func testStartMuteAndEndCallInOneToOneBotChat() throws {
        let requestsLog = FileManager.default.temporaryDirectory
            .appending(path: "live-voice-requests-\(UUID().uuidString).jsonl")
        addTeardownBlock { try? FileManager.default.removeItem(at: requestsLog) }

        let app = try launch(
            extraResponses: [
                "GET /teams/\(Self.teamId)/voice-usage": [
                    "status": 200,
                    // A slow answer still brings the call button.
                    "delayMs": 6000,
                    "body": [
                        "available": true,
                        "subscribed": true,
                        "usedSeconds": 120,
                        "limitSeconds": 3600,
                        "resetsAt": "2027-01-01T00:00:00.000Z",
                    ],
                ],
                "POST /teams/\(Self.teamId)/voice-calls": [
                    "status": 201,
                    "body": [
                        "callId": "call-preview-1",
                        "token": "tok-preview",
                        "websocketUrl": "wss://preview.invalid/live",
                        "model": "models/gemini-2.5-flash",
                        "expiresAt": "2099-01-01T00:05:00.000Z",
                        "remainingSeconds": 3000,
                    ],
                ],
                "POST /teams/\(Self.teamId)/voice-calls/call-preview-1/end": [
                    "status": 200,
                    "body": ["chargedSeconds": 300],
                ],
            ],
            requestsLog: requestsLog.path
        )

        open(app, chat: "Trip planner")
        let callButton = app.buttons["live-voice.call"]
        XCTAssertTrue(callButton.waitForExistence(timeout: 20), "1:1 Bot chat did not show the live voice call button")
        XCTAssertTrue(callButton.isEnabled)
        snap("live-voice-1-entry")
        callButton.tap()

        let bar = app.descendants(matching: .any)["live-voice.bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "Call bar did not appear")

        let status = app.staticTexts["live-voice.status"]
        XCTAssertTrue(waitForLabel(status, equals: "Listening", timeout: 10),
                      "Call did not reach Listening state: \(status.label)")

        snap("live-voice-2-listening")
        let mute = app.buttons["live-voice.mute"]
        XCTAssertTrue(mute.exists)
        mute.tap()
        XCTAssertTrue(waitForLabel(status, equals: "Muted", timeout: 5),
                      "Mute did not update status to Muted: \(status.label)")

        snap("live-voice-3-muted")
        mute.tap()
        XCTAssertTrue(waitForLabel(status, equals: "Listening", timeout: 5),
                      "Unmute did not return status to Listening: \(status.label)")

        app.buttons["live-voice.end"].tap()
        XCTAssertTrue(callButton.waitForExistence(timeout: 10), "Ending the call did not restore the composer")
        XCTAssertFalse(bar.exists, "Call bar remained after hangup")

        let logged = readRequests(at: requestsLog)
        let started = logged.first { ($0["request"] as? String) == "POST /teams/\(Self.teamId)/voice-calls" }
        XCTAssertNotNil(started, "Missing POST /voice-calls request in \(logged)")
        XCTAssertEqual((started?["body"] as? [String: Any])?["sessionId"] as? String, "chat-bot-trip")
        let ended = logged.first { ($0["request"] as? String) == "POST /teams/\(Self.teamId)/voice-calls/call-preview-1/end" }
        XCTAssertNotNil(ended, "Ending the call did not notify POST /voice-calls/:id/end in \(logged)")
    }

    /// The chat's lookup failed: it asks again when the app comes back to the foreground.
    func testComingBackToTheAppBringsTheCallButton() throws {
        let usage = "GET /teams/\(Self.teamId)/voice-usage"
        let live = FileManager.default.temporaryDirectory.appending(path: "live-voice-return-\(UUID().uuidString).json")
        let app = try launch(extraResponses: [usage: ["status": 500, "body": ["error": ["message": "Synthetic failure"]]]], live: live)

        open(app, chat: "Trip planner")
        let callButton = app.buttons["live-voice.call"]
        XCTAssertFalse(callButton.waitForExistence(timeout: 3), "The call button shows without an answer")

        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        responses[usage] = [
            "status": 200,
            "body": ["available": true, "subscribed": true, "usedSeconds": 120, "limitSeconds": 3600, "resetsAt": "2027-01-01T00:00:00.000Z"],
        ]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended, "The app did not leave the foreground")
        app.activate()
        XCTAssertTrue(callButton.waitForExistence(timeout: 10), "Coming back did not bring the call button")
    }

    func testPaywallWhenTeamNotSubscribed() throws {
        let requestsLog = FileManager.default.temporaryDirectory
            .appending(path: "live-voice-paywall-\(UUID().uuidString).jsonl")
        addTeardownBlock { try? FileManager.default.removeItem(at: requestsLog) }

        let app = try launch(
            extraResponses: [
                "GET /teams/\(Self.teamId)/voice-usage": [
                    "status": 200,
                    "body": [
                        "available": true,
                        "subscribed": false,
                        "usedSeconds": 0,
                        "limitSeconds": 0,
                        "resetsAt": "2027-01-01T00:00:00.000Z",
                    ],
                ],
                "GET /teams/\(Self.teamId)": [
                    "status": 200,
                    "body": [
                        "id": Self.teamId,
                        "name": "Preview workspace",
                        "isOwner": true,
                        "role": "ADMINISTRATOR",
                    ],
                ],
            ],
            extraEnv: ["NUPHOS_PREVIEW_STORE": Self.prices],
            requestsLog: requestsLog.path
        )

        open(app, chat: "Trip planner")
        let callButton = app.buttons["live-voice.call"]
        XCTAssertTrue(callButton.waitForExistence(timeout: 10), "Call button missing before paywall check")
        callButton.tap()

        XCTAssertTrue(app.buttons["paywall-subscribe"].waitForExistence(timeout: 10),
                      "Unsubscribed team did not see the subscription sheet")
        XCTAssertFalse(app.descendants(matching: .any)["live-voice.bar"].exists,
                       "Call bar opened for an unsubscribed team")

        let logged = readRequests(at: requestsLog)
        XCTAssertFalse(logged.contains { ($0["request"] as? String)?.contains("/voice-calls") == true }, "Unsubscribed team should not mint a voice token")
    }

    func testMinutesExhaustedNoticeAndGroupChatHidesCall() throws {
        let app = try launch(
            extraResponses: [
                "GET /teams/\(Self.teamId)/voice-usage": [
                    "status": 200,
                    "body": [
                        "available": true,
                        "subscribed": true,
                        "usedSeconds": 3600,
                        "limitSeconds": 3600,
                        "resetsAt": "2027-01-01T00:00:00.000Z",
                    ],
                ],
                "POST /teams/\(Self.teamId)/voice-calls": [
                    "status": 402,
                    "body": [
                        "error": [
                            "code": "voice_minutes_exhausted",
                            "message": "This month's voice minutes are used up.",
                        ],
                    ],
                ],
            ]
        )

        // Group chat must not offer live voice calls.
        open(app, chat: "weekend-hike")
        XCTAssertFalse(app.buttons["live-voice.call"].waitForExistence(timeout: 2),
                       "Group chat unexpectedly showed live voice call button")

        app.navigationBars.buttons["BackButton"].tap()

        // 1:1 Bot chat shows a dismissible notice when minutes are used up.
        open(app, chat: "Trip planner")
        let callButton = app.buttons["live-voice.call"]
        XCTAssertTrue(callButton.waitForExistence(timeout: 10))
        callButton.tap()

        let notice = app.descendants(matching: .any)["live-voice.notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "Exhausted minutes notice did not appear")
        snap("live-voice-4-notice")
        app.buttons["live-voice.notice.dismiss"].tap()
        XCTAssertFalse(notice.exists, "Notice did not dismiss")
    }


    func testThinkingStateShowsBotWorking() throws {
        let requestsLog = FileManager.default.temporaryDirectory
            .appending(path: "live-voice-thinking-\(UUID().uuidString).jsonl")
        addTeardownBlock { try? FileManager.default.removeItem(at: requestsLog) }

        let app = try launch(
            extraResponses: [
                "GET /teams/\(Self.teamId)/voice-usage": [
                    "status": 200,
                    "body": [
                        "available": true,
                        "subscribed": true,
                        "usedSeconds": 120,
                        "limitSeconds": 3600,
                        "resetsAt": "2027-01-01T00:00:00.000Z",
                    ],
                ],
                "POST /teams/\(Self.teamId)/voice-calls": [
                    "status": 201,
                    "body": [
                        "callId": "call-thinking-1",
                        "token": "tok-thinking",
                        "websocketUrl": "wss://preview.invalid/live?demo=thinking",
                        "model": "models/gemini-2.5-flash",
                        "expiresAt": "2099-01-01T00:05:00.000Z",
                        "remainingSeconds": 3000,
                    ],
                ],
                "POST /teams/\(Self.teamId)/voice-calls/call-thinking-1/end": [
                    "status": 200,
                    "body": ["chargedSeconds": 300],
                ],
            ],
            requestsLog: requestsLog.path
        )

        open(app, chat: "Trip planner")
        let callButton = app.buttons["live-voice.call"]
        XCTAssertTrue(callButton.waitForExistence(timeout: 10))
        callButton.tap()

        let status = app.staticTexts["live-voice.status"]
        XCTAssertTrue(waitForLabel(status, equals: "Thinking…", timeout: 10),
                      "Call did not enter Thinking state: \(status.label)")
        snap("live-voice-5-thinking")

        app.buttons["live-voice.end"].tap()
        XCTAssertTrue(callButton.waitForExistence(timeout: 10))

        let logged = readRequests(at: requestsLog)
        let posted = logged.first { ($0["request"] as? String) == "POST /agent/conversations/chat-bot-trip/channel-messages" }
        XCTAssertNotNil(posted, "ask_nuphos did not post spoken request to channel-messages")
    }

    func testDefersCallTranscriptUntilCallEnds() throws {
        let liveFixture = FileManager.default.temporaryDirectory
            .appending(path: "live-voice-defer-\(UUID().uuidString).json")
        addTeardownBlock { try? FileManager.default.removeItem(at: liveFixture) }

        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "bot-header-responses.json"))
        ) as? [String: Any])
        responses["GET /teams/\(Self.teamId)/voice-usage"] = [
            "status": 200,
            "body": [
                "available": true,
                "subscribed": true,
                "usedSeconds": 120,
                "limitSeconds": 3600,
                "resetsAt": "2027-01-01T00:00:00.000Z",
            ],
        ]
        responses["POST /teams/\(Self.teamId)/voice-calls"] = [
            "status": 201,
            "body": [
                "callId": "call-defer-1",
                "token": "tok-defer",
                "websocketUrl": "wss://preview.invalid/live?demo=speaking-reply",
                "model": "models/gemini-2.5-flash",
                "expiresAt": "2099-01-01T00:05:00.000Z",
                "remainingSeconds": 3000,
            ],
        ]
        responses["POST /teams/\(Self.teamId)/voice-calls/call-defer-1/end"] = [
            "status": 200,
            "body": ["chargedSeconds": 300],
        ]
        responses["POST /agent/conversations/chat-bot-trip/channel-messages"] = [
            "status": 200,
            "body": ["ok": true],
        ]
        try JSONSerialization.data(withJSONObject: responses).write(to: liveFixture, options: .atomic)

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-no-animations", "-page", "chats"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": liveFixture.path]
        app.launch()

        open(app, chat: "Trip planner")
        let callButton = app.buttons["live-voice.call"]
        XCTAssertTrue(callButton.waitForExistence(timeout: 10))
        callButton.tap()

        let bar = app.descendants(matching: .any)["live-voice.bar"]
        XCTAssertTrue(bar.waitForExistence(timeout: 10), "Call bar did not appear")

        // Append spoken request and Bot reply to the fixture after the call's baseline was locked.
        if var conv = responses["GET /agent/conversations/chat-bot-trip"] as? [String: Any],
           var body = conv["body"] as? [String: Any],
           var messages = body["messages"] as? [[String: Any]] {
            messages.append([
                "id": "voice-user-1",
                "role": "user",
                "parts": [["type": "text", "text": "What should we pack for Saturday's hike?"]],
                "createdAt": "2026-12-17T10:05:00.000Z",
                "metadata": [
                    "version": 1,
                    "sender": ["type": "user", "id": "507f1f77bcf86cd799439011", "displayName": "Alex"],
                    "source": "nuphos",
                    "sentAt": "2026-12-17T10:05:00.000Z",
                ],
            ])
            messages.append([
                "id": "voice-bot-1",
                "role": "user",
                "parts": [["type": "text", "text": "Saturday looks sunny around 22C. Pack layers, a light windbreaker, and 2 liters of water."]],
                "createdAt": "2026-12-17T10:05:05.000Z",
                "metadata": [
                    "version": 1,
                    "sender": ["type": "agent", "id": "bot-trip", "displayName": "Trip planner"],
                    "source": "agent.thread",
                    "sourceSessionId": "bot-trip",
                    "sentAt": "2026-12-17T10:05:05.000Z",
                ],
            ])
            body["messages"] = messages
            conv["body"] = body
            responses["GET /agent/conversations/chat-bot-trip"] = conv
            try JSONSerialization.data(withJSONObject: responses).write(to: liveFixture, options: .atomic)
        }

        let status = app.staticTexts["live-voice.status"]
        XCTAssertTrue(waitForLabel(status, equals: "Speaking", timeout: 10),
                      "Call did not reach Speaking state: \(status.label)")

        let heldNotice = app.descendants(matching: .any)["live-voice.transcript-held"]
        XCTAssertTrue(heldNotice.waitForExistence(timeout: 12),
                      "Held transcript notice did not appear during active call")
        let replyText = app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Saturday looks sunny")).firstMatch
        XCTAssertFalse(replyText.exists, "Bot reply text expanded prematurely while the voice call was still open")
        snap("live-voice-6-during-call-deferred")

        app.buttons["live-voice.end"].tap()
        XCTAssertTrue(callButton.waitForExistence(timeout: 10), "Ending the call did not restore the composer")
        XCTAssertFalse(heldNotice.exists, "Held transcript notice remained after the call ended")
        XCTAssertTrue(replyText.waitForExistence(timeout: 10),
                      "Deferred Bot reply did not expand after the voice call ended")
        snap("live-voice-7-after-call-expanded")
    }

    // MARK: - Helpers

    private func launch(
        extraResponses: [String: Any],
        extraEnv: [String: String] = [:],
        requestsLog: String? = nil,
        live: URL = FileManager.default.temporaryDirectory.appending(path: "live-voice-fixture-\(UUID().uuidString).json")
    ) throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(
            with: Data(contentsOf: fixtures.appending(path: "bot-header-responses.json"))
        ) as? [String: Any])
        for (key, value) in extraResponses {
            responses[key] = value
        }
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-no-animations", "-page", "chats"]
        var env = extraEnv
        env["NUPHOS_PREVIEW_RESPONSES"] = live.path
        if let requestsLog { env["NUPHOS_PREVIEW_REQUESTS"] = requestsLog }
        app.launchEnvironment = env
        app.launch()
        return app
    }

    private func open(_ app: XCUIApplication, chat: String) {
        let row = app.staticTexts[chat].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15), "The Bots page does not list \(chat)")
        row.tap()
        XCTAssertTrue(app.collectionViews["chat.transcript"].cells.firstMatch.waitForExistence(timeout: 15),
                      "\(chat) did not load")
    }

    private func readRequests(at url: URL) -> [[String: Any]] {
        guard let raw = try? String(contentsOf: url, encoding: .utf8) else { return [] }
        return raw.split(separator: "\n").compactMap { line in
            (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
        }
    }

    private func snap(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitForLabel(_ element: XCUIElement, equals value: String, timeout: TimeInterval) -> Bool {
        let predicate = NSPredicate(format: "label == %@", value)
        return XCTWaiter.wait(for: [expectation(for: predicate, evaluatedWith: element)], timeout: timeout) == .completed
    }
}
