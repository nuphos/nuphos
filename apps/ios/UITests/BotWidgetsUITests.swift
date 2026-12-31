import XCTest

/// The Bot widget end to end, from fixtures (#5803): the app lists its Bots and writes the
/// widget's snapshot, the Home Screen widget shows the Bot whose reply is unread, a tap opens
/// that Bot's chat, and signing out leaves the widget signed out.
final class BotWidgetsUITests: XCTestCase {
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    /// The preview server's answers.
    private let live = URL.temporaryDirectory.appending(path: "bot-widgets-\(UUID()).json")

    func testWidgetShowsTheUnreadBotOpensItAndSignsOut() throws {
        continueAfterFailure = false
        let app = try launch()
        XCTAssertTrue(app.staticTexts["Release notes"].firstMatch.waitForExistence(timeout: 15), "The app listed no Bots")

        XCUIDevice.shared.press(.home)
        addSmallWidget()
        let widget = element(containing: "Release notes")
        XCTAssertTrue(widget.waitForExistence(timeout: 20), "The widget does not show the Bot with the unread reply")
        XCTAssertTrue(widget.label.contains("New post"), "The widget's Bot is not unread: \(widget.label)")
        shot("widget-automatic-bot")

        widget.tap()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "The tap did not open the app")
        let title = app.buttons["bot-details-entry"]
        XCTAssertTrue(title.waitForExistence(timeout: 10), "The tap did not open a Bot's chat")
        XCTAssertEqual(title.label, "Release notes", "The tap opened another Bot")
        shot("widget-opened-bot")

        signOut(app)
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(element(containing: "Sign in to Nuphos").waitForExistence(timeout: 20), "The widget still shows a Bot after sign-out")
        shot("widget-signed-out")
    }

    /// The viewer wrote last in a Bot's chat: the bubble under the Bot's face says how the Bot is, never
    /// the viewer's own words as if the Bot had said them, until the Bot replies (#6570).
    func testWidgetLeavesTheViewersOwnMessageOutOfTheBotsBubble() throws {
        continueAfterFailure = false
        let mine = "Thanks, ship the release notes."
        var app = try launch(lastMessage: ["text": mine, "mine": true])
        XCTAssertTrue(app.staticTexts["Release notes"].firstMatch.waitForExistence(timeout: 15), "The app listed no Bots")

        XCUIDevice.shared.press(.home)
        addSmallWidget()
        let widget = element(containing: "Release notes")
        XCTAssertTrue(widget.waitForExistence(timeout: 20), "The widget does not show the Bot")
        XCTAssertTrue(widget.label.contains("New post"), "The widget's Bot is not unread: \(widget.label)")
        XCTAssertFalse(widget.label.contains(mine), "The Bot's bubble shows the viewer's message: \(widget.label)")
        shot("widget-viewer-wrote-last")

        let reply = "Shipped. The 0.26 release notes are live."
        app.terminate()
        app = try launch(lastMessage: ["text": reply, "from": "bot-plain"])
        XCTAssertTrue(app.staticTexts["Release notes"].firstMatch.waitForExistence(timeout: 15), "The app listed no Bots")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(element(containing: reply).waitForExistence(timeout: 20), "The widget does not show the Bot's reply")
        shot("widget-bot-replied")
    }

    /// Turning data sharing off in the app clears the widget, and agreeing to the notice again brings the Bots back.
    func testWidgetFollowsTheDataSharingChoice() throws {
        continueAfterFailure = false
        let app = try launch()
        XCTAssertTrue(app.staticTexts["Release notes"].firstMatch.waitForExistence(timeout: 15), "The app listed no Bots")
        XCUIDevice.shared.press(.home)
        addSmallWidget()
        XCTAssertTrue(element(containing: "Release notes").waitForExistence(timeout: 20), "The widget does not show the Bot")
        shot("widget-sharing-on")

        app.activate()
        try answerConsent(accepted: false)
        XCTAssertTrue(app.buttons["Account"].waitForExistence(timeout: 10))
        app.buttons["Account"].tap()
        let sharing = app.buttons["Data sharing"].firstMatch
        for _ in 0..<5 where !sharing.isHittable { app.swipeUp() }
        sharing.tap()
        app.buttons["Withdraw AI data sharing permission"].tap()
        let agree = app.buttons["Agree and continue"]
        XCTAssertTrue(agree.waitForExistence(timeout: 10), "Turning data sharing off did not show the notice")
        XCUIDevice.shared.press(.home)
        let cleared = element(containing: "Sign in to Nuphos").waitForExistence(timeout: 20)
        shot("widget-sharing-off")
        XCTAssertTrue(cleared, "The widget still shows a Bot after data sharing was turned off")

        app.activate()
        try answerConsent(accepted: true)
        agree.tap()
        XCTAssertTrue(app.staticTexts["Release notes"].firstMatch.waitForExistence(timeout: 15), "The app listed no Bots")
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(element(containing: "Release notes").waitForExistence(timeout: 20), "The Bots did not come back to the widget")
        shot("widget-sharing-on-again")
    }

    /// What the server answers the next choice with; the app reads the file on every request.
    private func answerConsent(accepted: Bool) throws {
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: live)) as? [String: Any])
        responses["PUT /auth/ai-consent"] = ["status": 200, "body": ["version": "2026-11-23", "accepted": accepted]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
    }

    /// Two Bots; Release notes has a reply the viewer has not read, and `lastMessage` is its chat's newest message.
    private func launch(
        lastMessage: [String: Any] = ["text": "The 0.26 release notes are ready for review.", "from": "bot-plain"]
    ) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/bot-desktop-responses.json")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        let key = "GET /agent/conversations?kind=channel"
        var listing = try XCTUnwrap(responses[key] as? [String: Any])
        var body = try XCTUnwrap(listing["body"] as? [String: Any])
        var rows = try XCTUnwrap(body["conversations"] as? [[String: Any]])
        let index = try XCTUnwrap(rows.firstIndex { $0["sessionId"] as? String == "chat-bot-plain" })
        rows[index]["activitySeq"] = 3
        rows[index]["lastMessage"] = lastMessage
        body["conversations"] = rows
        listing["body"] = body
        responses[key] = listing
        try JSONSerialization.data(withJSONObject: responses).write(to: live)
        addTeardownBlock { [live] in try? FileManager.default.removeItem(at: live) }
        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-saved-account", "-preview-no-push", "-page", "chats", "-AppleInterfaceStyle", "Light"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    /// Edit the Home Screen, find Nuphos in the widget gallery and add its first widget, the Small Bot.
    /// On CI the long press sometimes leaves no Add Widget button, so entering edit mode is retried (#6202).
    private func addSmallWidget() {
        let icon = springboard.icons["Safari"]
        let add = springboard.buttons["Add Widget"].firstMatch
        for attempt in 1...3 where !add.exists {
            if attempt > 1 { XCUIDevice.shared.press(.home) }
            XCTAssertTrue(icon.waitForExistence(timeout: 10))
            icon.press(forDuration: 1.5)
            let editHome = springboard.buttons["Edit Home Screen"]
            if editHome.waitForExistence(timeout: 3) { editHome.tap() }
            let edit = springboard.buttons["Edit"].firstMatch
            if edit.waitForExistence(timeout: 3) { edit.tap() }
            _ = add.waitForExistence(timeout: 5)
        }
        XCTAssertTrue(add.exists, "No Add Widget on the Home Screen")
        add.tap()
        let nuphos = springboard.cells["Nuphos"]
        XCTAssertTrue(nuphos.waitForExistence(timeout: 10), "Nuphos is not in the widget gallery")
        for _ in 0..<5 where !nuphos.isHittable || nuphos.frame.maxY > springboard.frame.maxY - 40 {
            springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
                .press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
        }
        nuphos.tap()
        // Its label starts with a symbol glyph.
        let confirm = springboard.buttons.matching(NSPredicate(format: "label ENDSWITH ' Add Widget'")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "The Nuphos gallery page has no Add Widget")
        shot("widget-gallery")
        confirm.tap()
        let done = springboard.buttons["Done"].firstMatch
        if done.waitForExistence(timeout: 5) { done.tap() }
    }

    private func signOut(_ app: XCUIApplication) {
        let back = app.navigationBars.buttons.element(boundBy: 0)
        while !app.buttons["Account"].exists, back.exists { back.tap() }
        let account = app.buttons["Account"]
        XCTAssertTrue(account.waitForExistence(timeout: 10), "No Account button to sign out from")
        account.tap()
        app.buttons["account.current"].tap()
        let options = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Account options for'")).firstMatch
        XCTAssertTrue(options.waitForExistence(timeout: 5))
        options.tap()
        app.buttons["Sign out"].firstMatch.tap()
        app.sheets.buttons["Sign out"].tap()
        XCTAssertTrue(app.textFields["login.email"].waitForExistence(timeout: 10), "Sign-out did not reach the sign-in screen")
    }

    private func element(containing text: String) -> XCUIElement {
        springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
