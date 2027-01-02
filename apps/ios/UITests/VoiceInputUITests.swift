import XCTest

/// Voice input in a chat: Stop puts what was said into the input, and Send
/// transcribes and posts it. A chat's composer once had no token to
/// transcribe with, so both buttons did nothing.
/// Uses a copy of the offline chats fixture with canned answers.
final class VoiceInputUITests: XCTestCase {
    func testStopAndSendInAChat() throws {
        // A team that may use voice input: the check before recording answers 204.
        let app = try launch([
            "GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions/access": ["status": 204],
            "POST /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions": ["status": 200, "body": ["text": "Ship it", "language": "english"]],
        ])

        app.staticTexts["release-planning"].firstMatch.tap()
        let mic = app.buttons["Voice input"]
        let stop = app.buttons["Finish voice input"]
        let send = app.buttons["Send voice input"]

        startRecording(app, mic: mic, stop: stop)
        stop.tap()
        let input = app.descendants(matching: .any).matching(NSPredicate(format: "value == 'Ship it'")).firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 10), "Stop did not put the transcription into the input")

        startRecording(app, mic: mic, stop: send)
        send.tap()
        // Sent, the take ends and the draft it was added to is gone.
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "Send did not end voice input")
        XCTAssertFalse(input.exists, "Send left the transcription in the input")
    }

    /// Account → Voice input shows the Chinese characters choice, and a take is written in the chosen ones.
    /// The choice arrives as a launch argument, so no other test inherits it.
    func testTraditionalChineseChoiceWritesTheTakeInIt() throws {
        let app = try launch([
            "GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions/access": ["status": 204],
            "POST /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions": ["status": 200, "body": ["text": "我们用 GitHub 发布软件", "language": "chinese"]],
        ])
        app.terminate()
        app.launchArguments += ["-whisper-chinese-script", "traditional"]
        app.launch()

        app.buttons["Account"].firstMatch.tap()
        app.buttons["Voice input"].firstMatch.tap()
        let picker = app.descendants(matching: .any)["voice.chineseScript"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "Voice input settings has no Chinese characters choice")
        snap(app, "voice-chinese-1-setting")
        picker.tap()
        XCTAssertTrue(app.buttons["Simplified"].waitForExistence(timeout: 5), "The choices did not open")
        snap(app, "voice-chinese-2-choices")

        app.terminate()
        app.launch()
        app.staticTexts["release-planning"].firstMatch.tap()
        let stop = app.buttons["Finish voice input"]
        startRecording(app, mic: app.buttons["Voice input"], stop: stop)
        stop.tap()
        let input = app.descendants(matching: .any).matching(NSPredicate(format: "value == %@", "我們用 GitHub 發佈軟件")).firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 10), "The take was not written in Traditional characters")
        snap(app, "voice-chinese-3-take")
    }

    /// A team without a subscription is shown the plans before recording: the microphone opens
    /// the paywall, never the microphone prompt or the recording bar. Each paywall test attaches a
    /// shot in the simulator's appearance: neither `XCUIDevice.appearance` nor a launch argument
    /// reaches the app on the CI runtime. The microphone opens a fresh paywall each time: once more
    /// to find nothing to restore, and once more to buy a plan billing confirms.
    func testPaywallBeforeRecordingThenNothingToRestoreThenAConfirmedPurchase() throws {
        let app = try openPaywall()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(app.buttons["Finish voice input"].exists, "Voice input started recording")
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "Voice input asked for the microphone")
        XCTAssertFalse(app.alerts.firstMatch.exists, "The refusal showed an alert as well")
        let subscribe = waitUntilEnabled(app.buttons["paywall-subscribe"])
        XCTAssertTrue(app.buttons["paywall-plan-Pro"].isSelected, "Pro is not chosen at first")
        XCTAssertTrue(subscribe.label.contains("$50.00"), "Subscribe does not show Pro's price: \(subscribe.label)")
        snap(app, "paywall-1-plans")

        app.buttons["paywall-plan-Scale"].tap()
        XCTAssertTrue(app.buttons["paywall-plan-Scale"].isSelected, "Tapping Scale did not choose it")
        XCTAssertTrue(subscribe.label.contains("$100.00"), "Subscribe does not show Scale's price: \(subscribe.label)")

        app.buttons["paywall-close"].tap()
        let mic = app.buttons["Voice input"]
        XCTAssertTrue(mic.waitForExistence(timeout: 5), "Close did not go back to the composer")
        XCTAssertFalse(app.buttons["Finish voice input"].exists, "Voice input started recording after the paywall")

        mic.tap()
        XCTAssertTrue(app.descendants(matching: .any)["paywall-title"].waitForExistence(timeout: 10), "The microphone did not open the paywall")
        waitUntilEnabled(app.buttons["paywall-restore"]).tap()
        expectNotice(app, "No subscription found for this Apple ID.")
        snap(app, "paywall-7-nothing-to-restore")

        app.buttons["paywall-close"].tap()
        XCTAssertTrue(mic.waitForExistence(timeout: 5), "Close did not go back to the composer")
        mic.tap()
        XCTAssertTrue(app.descendants(matching: .any)["paywall-title"].waitForExistence(timeout: 10), "The microphone did not open the paywall")
        waitUntilEnabled(app.buttons["paywall-subscribe"]).tap()
        XCTAssertTrue(app.buttons["Voice input"].waitForExistence(timeout: 10), "A confirmed purchase did not close the paywall")
    }

    func testPaywallWhilePurchasing() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "purchase": "waiting"])
        let subscribe = waitUntilEnabled(app.buttons["paywall-subscribe"])
        subscribe.tap()
        let underWay = NSPredicate(format: "label CONTAINS 'Subscribing'")
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: underWay, evaluatedWith: subscribe)], timeout: 5), .completed,
                       "Subscribe does not show the purchase under way")
        XCTAssertFalse(app.buttons["paywall-close"].isEnabled, "The paywall can be closed mid-purchase")
        snap(app, "paywall-2-purchasing")
    }

    func testPaywallWhilePricesLoad() throws {
        let app = try openPaywall(store: [:])
        let subscribe = app.buttons["paywall-subscribe"]
        XCTAssertTrue(subscribe.waitForExistence(timeout: 5), "No Subscribe button")
        XCTAssertFalse(subscribe.isEnabled, "Subscribe can be tapped without prices")
        XCTAssertTrue(subscribe.label.contains("Loading prices"), "Subscribe does not say prices are loading: \(subscribe.label)")
        snap(app, "paywall-3-loading")
    }

    func testPaywallForAMemberWhoIsNotAnAdmin() throws {
        let app = try openPaywall(admin: false)
        let ask = app.descendants(matching: .any)["paywall-ask-admin"]
        XCTAssertTrue(ask.waitForExistence(timeout: 10), "A member who is not an admin is not told to ask one")
        XCTAssertTrue(ask.label.contains("Jordan Lee is an admin"), "The admin is not named: \(ask.label)")
        XCTAssertFalse(app.buttons["paywall-subscribe"].exists, "A member who is not an admin can subscribe")
        XCTAssertFalse(app.buttons["paywall-restore"].exists, "A member who is not an admin can restore")
        snap(app, "paywall-4-not-admin")
    }

    func testPaywallForATeamSubscribedOnTheWeb() throws {
        let app = try openPaywall(admin: false, planSource: "stripe")
        let plan = app.descendants(matching: .any)["paywall-web-plan"]
        XCTAssertTrue(plan.waitForExistence(timeout: 10), "A team subscribed on the web is not told so")
        XCTAssertTrue(plan.label.contains("Pro · managed on the web"), "The web plan is not named: \(plan.label)")
        for id in ["paywall-subscribe", "paywall-restore", "paywall-plan-Pro", "paywall-ask-admin"] {
            XCTAssertFalse(app.descendants(matching: .any)[id].exists, "A team subscribed on the web is shown \(id)")
        }
        snap(app, "paywall-9-subscribed-on-the-web")
        app.buttons["paywall-done"].tap()
        XCTAssertTrue(app.buttons["Voice input"].waitForExistence(timeout: 5), "Done did not close the paywall")
    }

    func testPaywallWhenAPurchaseFails() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "purchase": "failed"])
        let subscribe = waitUntilEnabled(app.buttons["paywall-subscribe"])
        subscribe.tap()
        expectNotice(app, "Purchase failed. You weren’t charged.")
        XCTAssertTrue(subscribe.label.contains("Try again"), "A failed purchase is not offered again: \(subscribe.label)")
        snap(app, "paywall-5-failed")
    }

    func testPaywallWhenAPurchaseIsCancelled() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "purchase": "cancelled"])
        waitUntilEnabled(app.buttons["paywall-subscribe"]).tap()
        expectNotice(app, "Purchase canceled. You weren’t charged.")
        snap(app, "paywall-6-cancelled")
    }

    func testPaywallWhenAPlanIsRestored() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "restore": "ai.nuphos.ios.plan.pro.monthly"])
        waitUntilEnabled(app.buttons["paywall-restore"]).tap()
        expectNotice(app, "Pro restored. Acme Inc. is all set.")
        XCTAssertTrue(app.buttons["paywall-plan-Pro"].isSelected, "The restored plan is not shown as the team's")
        snap(app, "paywall-8-restored")
        app.buttons["paywall-subscribe"].tap()
        XCTAssertTrue(app.buttons["Voice input"].waitForExistence(timeout: 5), "Continue did not close the paywall")
    }

    func testPaywallWhenARestoredPlanIsAnotherTeams() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "restore": "ai.nuphos.ios.plan.pro.monthly"], billing: 409)
        waitUntilEnabled(app.buttons["paywall-restore"]).tap()
        expectNotice(app, "This subscription belongs to another team.")
        XCTAssertTrue(app.buttons["paywall-subscribe"].label.contains("Subscribe"), "Another team's plan is taken as this team's")
        snap(app, "paywall-10-another-teams-plan")
    }

    func testPaywallWhenThisAppleIDPaysForAnotherTeam() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "purchase": "otherTeam"])
        let subscribe = waitUntilEnabled(app.buttons["paywall-subscribe"])
        subscribe.tap()
        expectNotice(app, "This subscription belongs to another team.")
        XCTAssertTrue(subscribe.label.contains("Subscribe"), "Another team's plan is taken as this team's: \(subscribe.label)")
    }

    func testPaywallWhenBillingSaysAPurchaseIsAnotherTeams() throws {
        let app = try openPaywall(billing: 409)
        let subscribe = waitUntilEnabled(app.buttons["paywall-subscribe"])
        subscribe.tap()
        expectNotice(app, "This subscription belongs to another team.")
        XCTAssertTrue(subscribe.label.contains("Subscribe"), "Another team's plan is taken as this team's: \(subscribe.label)")
    }

    func testPaywallBeforeBillingConfirmsAPurchase() throws {
        let app = try openPaywall(billing: 503)
        let subscribe = waitUntilEnabled(app.buttons["paywall-subscribe"])
        subscribe.tap()
        expectNotice(app, "Purchase complete. Your plan will apply within a few minutes.")
        XCTAssertTrue(subscribe.label.contains("Continue"), "A purchase billing has yet to confirm is offered again: \(subscribe.label)")
        snap(app, "paywall-11-purchase-unconfirmed")
    }

    func testPaywallWhileAPurchaseAwaitsApproval() throws {
        let app = try openPaywall(store: ["prices": Self.prices, "purchase": "pending"])
        waitUntilEnabled(app.buttons["paywall-subscribe"]).tap()
        expectNotice(app, "Waiting for approval…")
        snap(app, "paywall-12-awaiting-approval")
    }

    func testPaywallWhenATakeIsRefused() throws {
        let refused: [String: Any] = ["status": 402, "body": ["error": ["code": "subscription_required", "message": "Voice input is included with a Nuphos subscription."]]]
        // The check is not answered (404, as from a backend without the route), so the take goes ahead.
        let app = try launch(["POST /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions": refused])

        app.staticTexts["release-planning"].firstMatch.tap()
        let stop = app.buttons["Finish voice input"]
        startRecording(app, mic: app.buttons["Voice input"], stop: stop)
        stop.tap()

        XCTAssertTrue(app.descendants(matching: .any)["paywall-title"].waitForExistence(timeout: 10), "A refused take did not open the paywall")
        XCTAssertFalse(app.alerts["Voice input failed"].exists, "A refused take showed an alert")
    }

    private static let prices = [
        "ai.nuphos.ios.plan.starter.monthly": "$20.00", "ai.nuphos.ios.plan.pro.monthly": "$50.00", "ai.nuphos.ios.plan.scale.monthly": "$100.00",
    ]

    /// Opens a chat of a team and taps the microphone. `store` stands in for the App Store; a
    /// member who is not an `admin` has Jordan Lee as the team's admin; `planSource` is where
    /// the team's Pro plan is billed, none by default; `billing` is how billing answers an App
    /// Store transaction.
    private func openPaywall(
        store: [String: Any] = ["prices": prices], admin: Bool = true, planSource: String? = nil, billing: Int = 200
    ) throws -> XCUIApplication {
        let team = "64b5f1c2e4b0a1d2c3e4f5a6"
        var usage: [String: Any] = planSource.map { ["planSource": $0, "limitVcpus": 12, "subscribed": true] } ?? ["subscribed": false]
        usage["billingUrl"] = "https://api.preview.invalid/billing"
        var responses: [String: Any] = [
            "GET /teams/\(team)/computer-usage": ["status": 200, "body": usage],
            "POST /billing/teams/\(team)/apple/transactions": ["status": billing, "body": ["source": "apple", "vcpus": 12]],
            "GET /teams/\(team)/voice-transcriptions/access": ["status": 402, "body": ["error": ["code": "subscription_required", "message": "Voice input is included with a Nuphos subscription."]]],
            "GET /teams": ["status": 200, "body": ["teams": [["id": team, "name": "Acme Inc.", "isOwner": admin, "role": admin ? "ADMINISTRATOR" : "EDITOR"]]]],
        ]
        if !admin {
            responses["GET /teams/\(team)/members"] = ["status": 200, "body": ["members": [
                ["id": "64b5f1c2e4b0a1d2c3e4f5b1", "name": "Jordan Lee", "email": "jordan@example.com", "username": "jordan", "role": "ADMINISTRATOR"],
            ]]]
        }
        let app = try launch(responses, store: store)
        app.staticTexts["release-planning"].firstMatch.tap()
        let mic = app.buttons["Voice input"]
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "No microphone in the chat composer")
        mic.tap()
        XCTAssertTrue(app.descendants(matching: .any)["paywall-title"].waitForExistence(timeout: 10), "The microphone did not open the paywall")
        return app
    }

    @discardableResult
    private func waitUntilEnabled(_ element: XCUIElement) -> XCUIElement {
        let enabled = NSPredicate(format: "exists == true AND isEnabled == true")
        XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: enabled, evaluatedWith: element)], timeout: 10), .completed,
                       "\(element.identifier) never became enabled")
        return element
    }

    private func expectNotice(_ app: XCUIApplication, _ text: String) {
        let notice = app.descendants(matching: .any)["paywall-notice"]
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "No notice for \(text)")
        XCTAssertTrue(notice.label.contains(text), "The notice says \(notice.label), not \(text)")
    }

    private func snap(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The offline chats fixture with `responses` added, and `store` standing in for the App Store, launched with the microphone prompt
    /// answered when it comes up.
    private func launch(_ responses: [String: Any], store: [String: Any]? = nil) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        let live = fixture.deletingLastPathComponent().appending(path: "voice-input-\(name.filter(\.isLetter)).json")
        var all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        all.merge(responses) { $1 }
        try JSONSerialization.data(withJSONObject: all).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        if let store {
            app.launchEnvironment["NUPHOS_PREVIEW_STORE"] = String(decoding: try JSONSerialization.data(withJSONObject: store), as: UTF8.self)
        }
        answerMicrophonePrompt(of: app, with: ["Allow"])
        app.launch()
        return app
    }
}

/// Shared with the Inbox's voice input.
extension XCTestCase {
    /// Asks for the microphone afresh, and answers the prompt with the first of `labels` it has.
    func answerMicrophonePrompt(of app: XCUIApplication, with labels: [String]) {
        app.resetAuthorizationStatus(for: .microphone)
        addUIInterruptionMonitor(withDescription: "Microphone") { alert in
            guard let answer = labels.map({ alert.buttons[$0].firstMatch }).first(where: \.exists) else { return false }
            answer.tap()
            return true
        }
    }

    /// Taps the microphone and waits until `ready` takes taps; the first
    /// time, the microphone prompt comes up, and touching the app answers it.
    func startRecording(_ app: XCUIApplication, mic: XCUIElement, stop ready: XCUIElement) {
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "No microphone")
        mic.tap()
        let enabled = NSPredicate(format: "exists == true AND isEnabled == true")
        for _ in 0..<5 where XCTWaiter.wait(for: [expectation(for: enabled, evaluatedWith: ready)], timeout: 3) != .completed {
            app.swipeUp()
        }
        XCTAssertTrue(ready.isEnabled, "Voice input never started recording")
    }
}
