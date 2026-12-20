import XCTest

/// Read aloud (#6007): a finished reply's long-press menu reads it with the
/// device's own voice. Nothing shows under replies; while one is read, the
/// capsule at the top of the chat stops it. Offline fixtures, no backend. The
/// replies these tests play are English, so the simulator's default voice
/// reads them; where no English voice is installed the app says so, and the
/// test is skipped.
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

    /// Idle replies show nothing below them. The menu starts and stops the
    /// reply, and the capsule's stop ends it too.
    func testTheMenuStartsAndStops() throws {
        launch("read-en")
        let reply = text("Here is the")
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        XCTAssertFalse(controlOutsideMenu.exists, "a control shows under the idle reply")
        XCTAssertFalse(bar.exists)

        try start(reply)
        XCTAssertEqual(status.label, "Reading aloud")
        XCTAssertFalse(controlOutsideMenu.exists, "a control shows under the reply being read")
        choose("Stop reading", on: reply)
        XCTAssertTrue(waitGone(bar), "Stop reading did not end the reading")

        try start(reply)
        stopInCapsule.tap()
        XCTAssertTrue(waitGone(bar), "the capsule's stop did not end the reading")
        XCTAssertTrue(menuItem("Read aloud", on: reply).exists, "the menu did not return to Read aloud")
    }

    /// Reading to the end hides the capsule, and the menu offers Read aloud
    /// again. Where the voices are still loading the read gives up after the
    /// bound instead, which resets the same way.
    func testReadingToTheEndResets() throws {
        launch("read-en")
        let reply = text("Here is the")
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        try start(reply)
        XCTAssertTrue(waitGone(bar, timeout: 180), "the reply did not finish")
        XCTAssertTrue(menuItem("Read aloud", on: reply).exists, "the menu stayed on Stop reading after the end")
    }

    /// Voices that take longer than the bound to load: the capsule gives way
    /// to a notice saying so, and the menu offers Read aloud again.
    func testSlowVoicesGiveUpWithANotice() throws {
        launch("read-en", arguments: ["-read-aloud-slow-voices"])
        let reply = text("Here is the")
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        try start(reply)
        XCTAssertTrue(notice.waitForExistence(timeout: 30), "no notice after the voices took too long")
        XCTAssertEqual(notice.label, "Voices are still loading. Try again in a moment.")
        XCTAssertFalse(bar.exists, "still showing Reading aloud after giving up")
        XCTAssertTrue(menuItem("Read aloud", on: reply).exists, "the menu stayed on Stop reading after giving up")
    }

    /// A menu opened while reading offers Stop reading. If the read gives up
    /// before the tap (slow voices), the tap must not start the reply again.
    func testStopReadingAfterTheReadGaveUpDoesNotRestart() throws {
        launch("read-en", arguments: ["-read-aloud-slow-voices"])
        let reply = text("Here is the")
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        try start(reply)
        let stop = menuItem("Stop reading", on: reply)
        XCTAssertTrue(stop.exists, "the menu does not offer Stop reading while reading")
        XCTAssertTrue(notice.waitForExistence(timeout: 30), "the read did not give up")
        XCTAssertTrue(stop.exists, "the menu closed before the stale entry could be tapped")
        stop.tap()
        XCTAssertFalse(bar.waitForExistence(timeout: 3), "Stop reading started the reply again")
    }

    /// In a chat, playing another post stops the first; only the post being
    /// read offers Stop reading.
    func testPlayingAnotherPostSwitches() throws {
        launch("chat-release")
        let last = text("Here is the"), previous = text("The last")
        XCTAssertTrue(last.waitForExistence(timeout: 15))
        XCTAssertTrue(previous.waitForExistence(timeout: 5))
        XCTAssertFalse(controlOutsideMenu.exists, "a control shows under the idle posts")

        try start(previous, at: .bottom)
        choose("Read aloud", on: last)
        XCTAssertTrue(bar.waitForExistence(timeout: 5), "the other post did not start")
        choose("Read aloud", on: previous, at: .bottom)
        XCTAssertTrue(bar.waitForExistence(timeout: 5))
        choose("Stop reading", on: previous, at: .bottom)
        XCTAssertTrue(waitGone(bar), "two posts were read at once, or stop missed")
    }

    /// Leaving the chat stops it, and coming back shows nothing playing. The
    /// app opens queued links two seconds apart: the long reply, links it
    /// ignores to wait (about 40 s, as a slow simulator can take 35 s to start
    /// reading), another Task that stays open about 10 s, then the long reply again.
    func testLeavingTheChatStops() throws {
        let waits = { (range: ClosedRange<Int>) in range.map { "https://example.invalid/wait\($0)" } }
        launch("read-long", then: waits(1...20) + [link("read-en")] + waits(21...25) + [link("read-long")])
        let reply = text("Step 1.")
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        try start(reply)
        XCTAssertTrue(text("Here is the").waitForExistence(timeout: 30), "the other Task did not open")
        XCTAssertFalse(bar.exists, "still reading after leaving the chat")
        XCTAssertTrue(text("Step 1.").waitForExistence(timeout: 15), "the long reply did not open again")
        XCTAssertFalse(bar.exists, "still reading after coming back")
    }

    // MARK: - Helpers

    private enum Line { case top, bottom }

    private var bar: XCUIElement { app.descendants(matching: .any)["read-aloud.bar"].firstMatch }
    private var status: XCUIElement { app.descendants(matching: .any)["read-aloud.status"].firstMatch }
    private var notice: XCUIElement { app.descendants(matching: .any)["read-aloud.notice"].firstMatch }
    /// A Read aloud or Stop reading control while no menu is open: the
    /// capsule's stop aside, there should be none.
    private var controlOutsideMenu: XCUIElement {
        app.buttons.matching(NSPredicate(format: "(label == 'Read aloud' OR label == 'Stop reading') AND identifier != 'read-aloud.stop'")).firstMatch
    }
    private var stopInCapsule: XCUIElement { app.descendants(matching: .any)["read-aloud.stop"].firstMatch }

    private func link(_ session: String) -> String { "https://nuphos.ai/teams/\(team)/agent/\(session)" }

    private func launch(_ session: String, then later: [String] = [], arguments: [String] = []) {
        app.launchEnvironment["NUPHOS_PREVIEW_RESPONSES"] = fixtures.appending(path: "read-aloud-responses.json").path
        app.launchArguments = arguments + ["-preview-home", "-preview-no-push", "-open-links", link(session)] + later
            + ["-AppleLanguages", "(en)", "-AppleLocale", "en_US", "-AppleInterfaceStyle", "Light"]
        app.launch()
    }

    /// Long-presses the reply's first or last line and returns the menu's entry.
    /// A press that first scrolls the reply into view can land before the
    /// scroll settles, so it is tried a second time.
    private func menuItem(_ title: String, on reply: XCUIElement, at line: Line = .top) -> XCUIElement {
        // Context menu entries show as buttons, selection menu entries as menu
        // items. The capsule's stop shares the label; it is not a menu entry.
        let kinds = "(elementType == \(XCUIElement.ElementType.button.rawValue) OR elementType == \(XCUIElement.ElementType.menuItem.rawValue)) AND identifier != 'read-aloud.stop'"
        let entry = app.descendants(matching: .any)
            .matching(NSPredicate(format: "\(kinds) AND label == %@", title)).firstMatch
        let any = app.descendants(matching: .any)
            .matching(NSPredicate(format: "\(kinds) AND (label == 'Read aloud' OR label == 'Stop reading')")).firstMatch
        // The selection menu opens on Copy, but Read aloud may be on a later page.
        let copy = app.menuItems["Copy"].firstMatch
        for _ in 1...2 {
            let point = line == .top
                ? reply.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0)).withOffset(CGVector(dx: 0, dy: 12))
                : reply.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 1)).withOffset(CGVector(dx: 0, dy: -12))
            point.press(forDuration: 1.2)
            if any.waitForExistence(timeout: 3) || copy.exists { break }
        }
        // The selection menu lists Read aloud after the system's entries, so it
        // can be on a later page of the menu; page on until it shows.
        let next = app.descendants(matching: .any)
            .matching(NSPredicate(format: "elementType == %d AND label == %@", XCUIElement.ElementType.button.rawValue, "Next Page")).firstMatch
        for _ in 1...3 where !entry.waitForExistence(timeout: 1) && next.exists {
            next.tap()
        }
        return entry
    }

    private func choose(_ title: String, on reply: XCUIElement, at line: Line = .top) {
        let item = menuItem(title, on: reply, at: line)
        XCTAssertTrue(item.exists, "the long-press menu does not offer \(title)")
        item.tap()
    }

    /// Chooses Read aloud and waits for the capsule; skips when the device has no voice for it.
    private func start(_ reply: XCUIElement, at line: Line = .top) throws {
        choose("Read aloud", on: reply, at: line)
        // The capsule shows at once; it gives way to a notice when no voice is found.
        if bar.waitForExistence(timeout: 5) {
            if notice.waitForExistence(timeout: 1) { throw XCTSkip("No voice to read with: \(notice.label)") }
            return
        }
        if notice.exists { throw XCTSkip("No voice to read with: \(notice.label)") }
        XCTFail("Read aloud neither started reading nor showed a notice")
    }

    private func text(_ fragment: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", fragment, fragment)).firstMatch
    }

    private func waitGone(_ element: XCUIElement, timeout: TimeInterval = 3) -> Bool {
        let expectation = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: element)
        return XCTWaiter().wait(for: [expectation], timeout: timeout) == .completed
    }
}
