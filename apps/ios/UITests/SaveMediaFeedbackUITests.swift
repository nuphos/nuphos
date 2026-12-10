import XCTest

/// Saving the open image or video to Photos says what is happening: saving, then saved or why not.
final class SaveMediaFeedbackUITests: XCTestCase {
    private static let team = "64b5f1c2e4b0a1d2c3e4f5a6"
    private static let sent = "0123456789abcdef01234567"
    private static let gone = "fedcba9876543210fedcba98"

    override func setUp() {
        continueAfterFailure = false
        XCUIApplication().resetAuthorizationStatus(for: .photos)
    }

    func testSavingAVideoAndAPhotoShowsTheOutcome() throws {
        let app = try launch()
        for name in ["clip.mp4", "wide.png"] {
            try save(name, in: app)
            expect("Saved", allowing: true, in: app)
            shot("\(name)-saved")
            app.buttons["Done"].tap()
        }
    }

    func testDeniedPhotosAccessPointsToSettings() throws {
        let app = try launch()
        try save("wide.png", in: app)
        expect("Allow Photos access in Settings.", allowing: false, in: app)
        shot("denied")
    }

    /// A video whose file is gone cannot be saved: the viewer says so and Save stays usable.
    func testAFailedSaveSaysSoAndCanBeTriedAgain() throws {
        let app = try launch()
        try save("gone.mp4", in: app)
        expect("Couldn't save. Try again.", allowing: true, in: app)
        XCTAssertTrue(app.buttons["media-save"].isEnabled, "Save cannot be tried again")
        shot("failed")
    }

    /// Needs a local server that sends the clip slowly (a Mac's, never production):
    /// SAVE_MEDIA_REMOTE_URL is its link. Shows the megabytes as they arrive.
    func testSavingFromALinkCountsTheMegabytes() throws {
        guard let link = ProcessInfo.processInfo.environment["SAVE_MEDIA_REMOTE_URL"] else { throw XCTSkip("no slow server") }
        // A name no earlier run used: the app keeps each opened file by its id.
        let clip = "remote-\(UUID().uuidString.prefix(8)).mp4"
        let app = try launch(video: link, named: clip)
        try save(clip, in: app)
        let status = app.descendants(matching: .any)["media-save-status"]
        var seen: [String] = []
        let end = Date(timeIntervalSinceNow: 90)
        // The Photos prompt comes once the download is done, long after Save was tapped.
        while Date() < end, seen.last != "Saved" {
            answerPhotosPrompt(allowing: true)
            if status.exists, !status.label.isEmpty, seen.last != status.label {
                seen.append(status.label)
                if status.label.contains(" / "), !seen.dropLast().contains(where: { $0.contains(" / ") }) { shot("megabytes") }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTAssertTrue(seen.contains { $0.contains(" / ") }, "No megabytes shown, saw \(seen)")
        XCTAssertEqual(seen.last, "Saved", "Saw \(seen)")
    }

    /// Opens `name` and taps Save. The Photos prompt comes later and is answered by `expect`.
    private func save(_ name: String, in app: XCUIApplication) throws {
        let item = app.buttons["Open \(name)"]
        XCTAssertTrue(item.waitForExistence(timeout: 30), "\(name) never showed")
        item.tap()
        let save = app.buttons["media-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 15), "The viewer has no Save button for \(name)")
        save.tap()
    }

    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    /// Taps the Photos prompt's answer if the prompt is up, and says whether it was.
    @discardableResult
    private func answerPhotosPrompt(allowing: Bool) -> Bool {
        for name in allowing ? ["Allow Full Access", "Allow"] : ["Don\u{2019}t Allow", "Don't Allow"] {
            let button = springboard.buttons[name].firstMatch
            if button.exists {
                button.tap()
                return true
            }
        }
        return false
    }

    /// Waits for the save status to read `text`. The Photos prompt can come long after Save
    /// was tapped, on a fresh simulator, so it is answered whenever it shows. A miss says what
    /// the status read and what the prompt did, and keeps a screenshot.
    private func expect(_ text: String, allowing: Bool, in app: XCUIApplication, timeout: TimeInterval = 60) {
        let status = app.descendants(matching: .any)["media-save-status"]
        let end = Date(timeIntervalSinceNow: timeout)
        var seen: [String] = []
        var answered = 0
        while Date() < end {
            if answerPhotosPrompt(allowing: allowing) { answered += 1 }
            if status.exists {
                let label = status.label
                if label == text { return }
                if seen.last != label { seen.append(label) }
            }
            Thread.sleep(forTimeInterval: 0.25)
        }
        shot("timeout")
        let alerts = springboard.alerts.allElementsBoundByIndex.map(\.label)
        XCTFail("Waited \(Int(timeout)) s for \"\(text)\". Status read \(seen), Photos prompt answered \(answered) time(s), springboard alerts now \(alerts)")
    }

    /// Opens the dock-a Task, whose reply cites both groups.
    private func launch(video: String = "file://$FIXTURE_DIR/media/clip.mp4", named clip: String = "clip.mp4") throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        let live = fixtures.appending(path: "reply-files-live.json")
        let reply = "Type your email and password there."
        let cite = { (alt: String, id: String) in "\\n\\n![\(alt)](https://nuphos.ai/_reply-images/\(id))" }
        let text = try String(contentsOf: fixtures.appending(path: "dock-responses.json"), encoding: .utf8)
            .replacingOccurrences(of: "\(reply)\"", with: "\(reply)\(cite("shot", Self.sent))\(cite("old", Self.gone))\"")
        var responses = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        let file = { (name: String, type: String, link: String) -> [String: Any] in
            ["id": "f-\(name)", "fileName": name, "contentType": type, "status": "ready", "downloadUrl": link]
        }
        let group: [String: Any] = [
            "groupId": Self.sent, "createdAt": "2026-11-03T09:00:00.000Z", "expiresAt": "2027-12-31T00:00:00.000Z",
            "files": [file(clip, "video/mp4", video),
                      file("gone.mp4", "video/mp4", "file://$FIXTURE_DIR/media/gone.mp4"),
                      file("wide.png", "image/png", "file://$FIXTURE_DIR/media/wide.png"),
                      file("notes.pdf", "application/pdf", "file://$FIXTURE_DIR/media/wide.png")],
        ]
        responses["GET /teams/\(Self.team)/file-transfers/\(Self.sent)/download"] = ["status": 200, "body": group]
        responses["GET /teams/\(Self.team)/file-transfers/\(Self.gone)/download"] = ["status": 404, "body": ["error": "Not found"]]
        responses["GET /agent-sessions/dock-a/teams/\(Self.team)/file-transfers/downloads"] = ["status": 200, "body": ["groups": [group]]]
        try JSONSerialization.data(withJSONObject: responses).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-open-links",
                               "https://nuphos.ai/teams/\(Self.team)/agent/dock-a"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        let allow = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        if allow.waitForExistence(timeout: 3) { allow.tap() }
        return app
    }

    private func shot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
