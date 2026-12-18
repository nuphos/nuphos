import XCTest

/// Read aloud (#6007): the speaker under a finished reply reads it with the
/// device's own voice. Offline fixtures, no backend. The replies these tests
/// play are English, so the simulator's default voice reads them; where no
/// English voice is installed the app says so, and the test is skipped.
final class ReadAloudUITests: XCTestCase {
    private let fixtures = URL(filePath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "tests/fixtures")
    private let app = XCUIApplication()
    private let team = "64b5f1c2e4b0a1d2c3e4f5a6"

    override func setUp() {
        continueAfterFailure = false
    }

    override func tearDown() {
        app.terminate()
    }

    /// The speaker turns into stop in the same place and back; the capsule's
    /// stop resets it too, and the target is 44 points wide.
    func testTheButtonTogglesInPlace() throws {
        launch("read-en")
        let button = buttons.firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15), "no read-aloud button under the reply")
        XCTAssertEqual(button.label, "Read aloud")
        let idle = button.frame
        try start(button)
        XCTAssertTrue(waitLabel(button, "Stop reading"), "the button did not turn into stop")
        XCTAssertEqual(buttons.count, 1, "a second icon appeared")
        XCTAssertEqual(button.frame.minX, idle.minX, accuracy: 1, "stop is not where the speaker was")
        XCTAssertEqual(status.label, "Reading aloud")
        button.tap()
        XCTAssertTrue(waitGone(bar), "stop did not end the reading")
        XCTAssertTrue(waitLabel(button, "Read aloud"), "the button did not return to the speaker")

        // The target reaches past the 16-point icon.
        button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 18, dy: 18)).tap()
        XCTAssertTrue(bar.waitForExistence(timeout: 5), "the edge of the 44-point target missed")
        button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: -18, dy: -18)).tap()
        XCTAssertTrue(waitGone(bar), "the opposite edge of the 44-point target missed")

        button.tap()
        XCTAssertTrue(waitLabel(button, "Stop reading"))
        stopInCapsule.tap()
        XCTAssertTrue(waitGone(bar))
        XCTAssertTrue(waitLabel(button, "Read aloud"), "the capsule's stop left the button on stop")
    }

    /// Reading to the end hides the capsule and turns the button back on its own.
    func testReadingToTheEndResetsTheButton() throws {
        launch("read-en")
        let button = buttons.firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15))
        try start(button)
        XCTAssertTrue(waitGone(bar, timeout: 180), "the reply did not finish")
        XCTAssertTrue(waitLabel(button, "Read aloud"), "the button stayed on stop after the end")
    }

    /// In a chat, playing another reply stops the first; only one shows stop.
    func testPlayingAnotherReplySwitches() throws {
        launch("chat-release")
        XCTAssertTrue(text("Here is the").waitForExistence(timeout: 15))
        let onScreen = buttons.allElementsBoundByIndex.filter(\.isHittable)
        XCTAssertGreaterThanOrEqual(onScreen.count, 2, "two agent posts with the button are not on screen")
        let last = onScreen[onScreen.count - 1], previous = onScreen[onScreen.count - 2]
        try start(last)
        XCTAssertTrue(waitLabel(last, "Stop reading"))
        XCTAssertEqual(stopButtons.count, 1)
        previous.tap()
        XCTAssertTrue(waitLabel(previous, "Stop reading"), "the other post did not start")
        XCTAssertTrue(waitLabel(last, "Read aloud"), "the first post kept its stop")
        XCTAssertEqual(stopButtons.count, 1, "two posts show stop")
        XCTAssertTrue(bar.exists)
        previous.tap()
        XCTAssertTrue(waitGone(bar))
        XCTAssertEqual(stopButtons.count, 0)
    }

    /// Leaving the chat stops it, and coming back shows the speaker again. The
    /// app opens queued links two seconds apart: the long reply, links it
    /// ignores to wait, another Task, then the long reply again.
    func testLeavingTheChatStops() throws {
        let waits = (1...8).map { "https://example.invalid/wait\($0)" }
        launch("read-long", then: waits + [link("read-en"), link("read-long")])
        XCTAssertTrue(text("Step 1.").waitForExistence(timeout: 15))
        let button = buttons.firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        try start(button)
        XCTAssertTrue(text("Here is the").waitForExistence(timeout: 30), "the other Task did not open")
        XCTAssertFalse(bar.exists, "still reading after leaving the chat")
        XCTAssertTrue(text("Step 1.").waitForExistence(timeout: 15), "the long reply did not open again")
        let again = buttons.firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 5))
        XCTAssertFalse(bar.exists, "still reading after coming back")
        XCTAssertEqual(again.label, "Read aloud")
    }

    // MARK: - Helpers

    private var buttons: XCUIElementQuery { app.buttons.matching(identifier: "read-aloud.button") }
    private var stopButtons: XCUIElementQuery {
        app.buttons.matching(NSPredicate(format: "identifier == 'read-aloud.button' AND label == 'Stop reading'"))
    }
    private var bar: XCUIElement { app.descendants(matching: .any)["read-aloud.bar"].firstMatch }
    private var status: XCUIElement { app.descendants(matching: .any)["read-aloud.status"].firstMatch }
    private var notice: XCUIElement { app.descendants(matching: .any)["read-aloud.notice"].firstMatch }
    private var stopInCapsule: XCUIElement { app.descendants(matching: .any)["read-aloud.stop"].firstMatch }

    private func link(_ session: String) -> String { "https://nuphos.ai/teams/\(team)/agent/\(session)" }

    private func launch(_ session: String, then later: [String] = []) {
        app.launchEnvironment["NUPHOS_PREVIEW_RESPONSES"] = fixtures.appending(path: "read-aloud-responses.json").path
        app.launchArguments = ["-preview-home", "-preview-no-push", "-open-links", link(session)] + later
            + ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-AppleInterfaceStyle", "Light"]
        app.launch()
    }

    /// Taps a speaker and waits for the capsule; skips when the device has no voice for it.
    private func start(_ button: XCUIElement) throws {
        button.tap()
        if bar.waitForExistence(timeout: 5) { return }
        if notice.exists { throw XCTSkip("No voice to read with: \(notice.label)") }
        XCTFail("tapping the speaker neither started reading nor showed a notice")
    }

    private func text(_ fragment: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", fragment, fragment)).firstMatch
    }

    private func waitLabel(_ element: XCUIElement, _ label: String, timeout: TimeInterval = 3) -> Bool {
        let expectation = expectation(for: NSPredicate(format: "label == %@", label), evaluatedWith: element)
        return XCTWaiter().wait(for: [expectation], timeout: timeout) == .completed
    }

    private func waitGone(_ element: XCUIElement, timeout: TimeInterval = 3) -> Bool {
        let expectation = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        return XCTWaiter().wait(for: [expectation], timeout: timeout) == .completed
    }
}
