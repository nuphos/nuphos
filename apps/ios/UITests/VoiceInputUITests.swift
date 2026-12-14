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

    /// A team without a subscription is told so before recording: the microphone opens a
    /// sheet, never the microphone prompt or the recording bar. A refusal when a take is sent
    /// (the plan changed after the check) opens the same sheet, not an alert.
    func testSubscriptionSheetBeforeRecording() throws {
        let refused: [String: Any] = ["status": 402, "body": ["error": ["code": "subscription_required", "message": "Voice input is included with a Nuphos subscription."]]]
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        // Launched once per appearance: `XCUIDevice.appearance` does not reach the app on the CI runtime.
        for dark in [false, true] {
            let app = try launch(["GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions/access": refused], dark: dark)
            app.staticTexts["release-planning"].firstMatch.tap()
            let mic = app.buttons["Voice input"]
            XCTAssertTrue(mic.waitForExistence(timeout: 10), "No microphone in the chat composer")
            mic.tap()

            let title = app.staticTexts["Voice input needs a subscription"]
            XCTAssertTrue(title.waitForExistence(timeout: 10), "The microphone did not open the subscription sheet")
            XCTAssertFalse(app.buttons["Finish voice input"].exists, "Voice input started recording")
            XCTAssertFalse(springboard.alerts.firstMatch.exists, "Voice input asked for the microphone")
            XCTAssertFalse(app.alerts.firstMatch.exists, "The refusal showed an alert as well")
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = "voice-subscription-\(dark ? "dark" : "light")"
            shot.lifetime = .keepAlways
            add(shot)

            app.buttons["voice-subscription-ok"].tap()
            XCTAssertTrue(title.waitForNonExistence(timeout: 5), "OK did not close the sheet")
            XCTAssertTrue(mic.waitForExistence(timeout: 5), "The composer lost its microphone")
            XCTAssertFalse(app.buttons["Finish voice input"].exists, "Voice input started recording after the sheet")
            app.terminate()
        }
    }

    func testSubscriptionSheetWhenATakeIsRefused() throws {
        let refused: [String: Any] = ["status": 402, "body": ["error": ["code": "subscription_required", "message": "Voice input is included with a Nuphos subscription."]]]
        // The check is not answered (404, as from a backend without the route), so the take goes ahead.
        let app = try launch(["POST /teams/64b5f1c2e4b0a1d2c3e4f5a6/voice-transcriptions": refused])

        app.staticTexts["release-planning"].firstMatch.tap()
        let stop = app.buttons["Finish voice input"]
        startRecording(app, mic: app.buttons["Voice input"], stop: stop)
        stop.tap()

        XCTAssertTrue(app.staticTexts["Voice input needs a subscription"].waitForExistence(timeout: 10), "A refused take did not open the subscription sheet")
        XCTAssertFalse(app.alerts["Voice input failed"].exists, "A refused take showed an alert")
    }

    /// The offline chats fixture with `responses` added, launched with the microphone prompt
    /// answered when it comes up.
    private func launch(_ responses: [String: Any], dark: Bool = false) throws -> XCUIApplication {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/channel-responses.json")
        let live = fixture.deletingLastPathComponent().appending(path: "voice-input-\(name.filter(\.isLetter)).json")
        var all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        all.merge(responses) { $1 }
        try JSONSerialization.data(withJSONObject: all).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push"] + (dark ? ["-AppleInterfaceStyle", "Dark"] : [])
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.resetAuthorizationStatus(for: .microphone)
        addUIInterruptionMonitor(withDescription: "Microphone") { alert in
            let allow = alert.buttons["Allow"].firstMatch
            guard allow.exists else { return false }
            allow.tap()
            return true
        }
        app.launch()
        return app
    }

    /// Taps the microphone and waits until `ready` takes taps; the first
    /// time, the microphone prompt comes up, and touching the app answers it.
    private func startRecording(_ app: XCUIApplication, mic: XCUIElement, stop ready: XCUIElement) {
        XCTAssertTrue(mic.waitForExistence(timeout: 10), "No microphone in the chat composer")
        mic.tap()
        let enabled = NSPredicate(format: "exists == true AND isEnabled == true")
        for _ in 0..<5 where XCTWaiter.wait(for: [expectation(for: enabled, evaluatedWith: ready)], timeout: 3) != .completed {
            app.swipeUp()
        }
        XCTAssertTrue(ready.isEnabled, "Voice input never started recording")
    }
}
