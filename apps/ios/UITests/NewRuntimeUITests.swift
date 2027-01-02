import XCTest

/// Adding a runtime to a computer, under Desktop's rules: offered on a running computer
/// the viewer manages, the same providers in the same order, a signed-out runtime signed
/// in rather than doubled, and a new one taken straight to its sign-in. Which computers
/// qualify is settled in `NewRuntimeTests`; these check the screens. Offline fixture.
final class NewRuntimeUITests: XCTestCase {
    /// A button by its accessibility label, where it has no identifier of its own.
    private func button(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func text(_ app: XCUIApplication, _ label: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    private func computers(_ responses: String = "new-runtime-responses", arguments: [String] = []) -> XCUIApplication {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(responses).json")
        let app = XCUIApplication()
        // `-page runtimes` opens the Runtimes page itself, which is what these check; the
        // home toolbar's own way in is #3433's.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"] + arguments
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": fixture.path]
        app.launch()
        // A freshly installed app asks about notifications, and that alert takes every tap.
        let deny = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Don’t Allow"].firstMatch
        if deny.waitForExistence(timeout: 10) { deny.tap() }
        XCTAssertTrue(app.buttons["actions-device:macbook"].waitForExistence(timeout: 60),
                      "The Runtimes page did not load")
        return app
    }

    /// The list draws a computer's rows as they come into view, so a computer further
    /// down is scrolled to rather than waited for.
    private func reveal(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        let element = app.buttons[identifier]

        for _ in 0..<5 where !element.exists { app.swipeUp() }

        return element
    }

    /// New runtime is in the computer's menu, so the menu is opened first.
    private func addRuntime(_ app: XCUIApplication, _ device: String, holding: TimeInterval = 0) {
        reveal(app, "actions-device:\(device)").tap()
        let add = app.buttons["new-runtime-device:\(device)"]
        XCTAssertTrue(add.waitForExistence(timeout: 5), "\(device) offers no New runtime")
        if holding > 0 { add.press(forDuration: holding) } else { add.tap() }
    }

    /// The page reads its computers again every 5 seconds. A press held for longer meets that
    /// reading every time, where a tap only does now and then.
    func testTheOpenMenuTakesAPressWhileTheComputersAreReadAgain() {
        let app = computers()
        addRuntime(app, "macbook", holding: 7)
        XCTAssertTrue(app.buttons["provider-claude-code"].waitForExistence(timeout: 15), "The menu dropped the press")
    }

    /// Desktop's LOCAL_AGENT_PROVIDERS and agentsToSignIn: every provider, in that order,
    /// and a signed-out one offered its sign-in.
    func testTheListOffersDesktopsProvidersAndSignsInASignedOutOne() {
        let app = computers()
        addRuntime(app, "macbook")

        let order = ["claude-code", "codex", "grok", "antigravity", "opencode", "dsh", "hermes", "pi", "cursor", "codebuddy", "minimax", "copilot", "omp"]
        XCTAssertTrue(app.buttons["provider-claude-code"].waitForExistence(timeout: 15),
                      "claude-code is missing from the New runtime list")

        // This computer's Codex is signed out, so that one signs in rather than doubling.
        XCTAssertTrue(text(app, "Sign in to Codex").exists, "A signed-out Codex is not offered its sign-in")
        XCTAssertTrue(text(app, "Claude Code").exists, "Claude Code is not offered as a new runtime")
        XCTAssertTrue(text(app, "DeepSeek Harness · Preview").exists, "DeepSeek Harness is not marked a preview")
        XCTAssertTrue(text(app, "Pi · Preview").exists, "Pi is not marked a preview")
        XCTAssertTrue(text(app, "Cursor · Preview").exists, "Cursor is not marked a preview")

        // The list only builds the rows on screen, so the later ones are collected while it
        // scrolls down, in the order they appear.
        var offered: [String] = []
        for _ in 0..<6 {
            let rows = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'provider-'"))
            for id in (0..<rows.count).map({ rows.element(boundBy: $0).identifier }) where !offered.contains(id) {
                offered.append(id)
            }
            if offered.contains("provider-omp") { break }
            app.swipeUp()
        }
        XCTAssertEqual(offered, order.map { "provider-\($0)" }, "The providers are not in Desktop's order")

        // Oh My Pi is last, below the fold: scrolled into view and kept as a screenshot.
        let omp = app.buttons["provider-omp"]
        for _ in 0..<5 where !omp.isHittable { app.swipeUp() }
        XCTAssertTrue(omp.isHittable, "Oh My Pi cannot be reached in the New runtime list")
        XCTAssertTrue(text(app, "Oh My Pi · Preview").exists, "Oh My Pi is not marked a preview")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "new-runtime-omp-row"
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testTheComputersYouManageOfferANewRuntimeNamedThenTakenToItsSignIn() {
        let app = computers()
        // Robin's Mac is shared with you, so it offers New runtime too (#7535).
        XCTAssertTrue(app.buttons["actions-device:teammate-mac"].exists, "A computer shared with you offers no New runtime")
        addRuntime(app, "mac-mini")
        XCTAssertTrue(app.buttons["provider-claude-code"].waitForExistence(timeout: 15), "A computer you manage has no New runtime")
        let opencode = app.buttons["provider-opencode"]
        XCTAssertTrue(opencode.waitForExistence(timeout: 15), "OpenCode is missing from the New runtime list")
        opencode.tap()

        // A name field carrying the provider's name is the settings step, so there is
        // nothing left for the step's title to prove, and the title is being shortened.
        let name = app.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 15), "The new runtime has no name field")
        XCTAssertEqual(name.value as? String, "OpenCode", "A new runtime does not start with its provider's name")

        button(app, "Continue").tap()
        // Step three is the same sign-in a listed runtime uses.
        XCTAssertTrue(text(app, "Sign in to OpenCode on Mac mini").waitForExistence(timeout: 60),
                      "The new runtime did not reach its sign-in")
        XCTAssertTrue(button(app, "Cancel").exists, "Leaving the sign-in is the only way to undo the runtime")
    }

    /// Google ends Antigravity's sign-in on a page that shows a code (#5735), so the sheet asks
    /// for that code, not for an address the browser never shows.
    func testAntigravitySignInAsksForTheCodeGoogleShows() {
        let app = computers("new-runtime-antigravity-responses")
        addRuntime(app, "macbook")
        let antigravity = app.buttons["provider-antigravity"]
        XCTAssertTrue(antigravity.waitForExistence(timeout: 15), "Antigravity is missing from the list")
        antigravity.tap()
        // A new Antigravity is named like any other runtime, then taken to its sign-in.
        let name = app.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 15), "A new Antigravity has no name field")
        XCTAssertEqual(name.value as? String, "Antigravity", "A new Antigravity does not start with its provider's name")
        button(app, "Continue").tap()
        let start = app.buttons["Sign In"]
        XCTAssertTrue(start.waitForExistence(timeout: 60), "Antigravity did not reach its sign-in")
        // Short enough to fit beside Continue; the page itself names the computer.
        XCTAssertTrue(app.navigationBars["Antigravity"].exists, "The title is not the provider's name")
        XCTAssertTrue(text(app, "Sign in to Antigravity on MacBook Pro").exists, "Antigravity did not reach its sign-in")
        start.tap()

        XCTAssertTrue(text(app, "Authorization Code").waitForExistence(timeout: 20), "The sheet does not ask for the code")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "new-runtime-antigravity-code"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertFalse(text(app, "Redirect Address").exists, "The sheet asks for an address Google never shows")

        // Continue is never greyed out: with nothing pasted yet it says what is missing.
        let next = app.buttons["Continue"]
        XCTAssertTrue(next.isEnabled, "Continue is greyed out")
        next.tap()
        let message = text(app, "Fill in the field above, then tap Continue.")
        XCTAssertTrue(message.waitForExistence(timeout: 5), "Continue does nothing")
        // Tapped again with the keyboard up, the same message must not stay behind it.
        app.textFields.firstMatch.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "The code field did not bring up the keyboard")
        next.tap()
        let visible = expectation(for: NSPredicate(format: "isHittable == true"), evaluatedWith: message)
        XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 5), .completed, "The keyboard covers the message")
        let empty = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        empty.name = "new-runtime-antigravity-continue-empty"
        empty.lifetime = .keepAlways
        add(empty)
    }

    /// A computer that cannot add Antigravity says why and what to do, on the name step itself.
    func testAComputerThatCannotAddAntigravitySaysWhy() {
        let app = computers("new-runtime-antigravity-responses")
        addRuntime(app, "old-mac")
        let antigravity = app.buttons["provider-antigravity"]
        XCTAssertTrue(antigravity.waitForExistence(timeout: 15), "Antigravity is missing from the list")
        antigravity.tap()
        XCTAssertTrue(app.textFields.firstMatch.waitForExistence(timeout: 15), "A new Antigravity has no name field")
        let next = button(app, "Continue")
        next.tap()

        let reason = "Nuphos on this computer is too old to add Antigravity. Update it there, then try again."
        XCTAssertTrue(text(app, reason).waitForExistence(timeout: 30), "The list does not say why Antigravity was not added")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "new-runtime-antigravity-too-old"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(next.isEnabled, "Antigravity cannot be tried again")
    }

    /// The reason is the name step's last row, which the keyboard covers on a small iPhone.
    func testTheReasonIsShownWithTheKeyboardUpEachTime() {
        refusedTwice(textSize: "UICTContentSizeCategoryL") { $0.navigationBars.buttons["Continue"].firstMatch.tap() }
    }

    /// The largest text pushes that row off the screen, with or without the keyboard.
    func testTheReasonIsShownInTheLargestTextEachTime() {
        refusedTwice(textSize: "UICTContentSizeCategoryAccessibilityXXXL") { $0.typeText("\n") }
    }

    /// Asks twice for a runtime the computer refuses for the same reason, from the name field each time.
    private func refusedTwice(textSize: String, submit: (XCUIApplication) -> Void) {
        let app = computers("new-runtime-antigravity-responses", arguments: ["-UIPreferredContentSizeCategoryName", textSize])
        addRuntime(app, "old-mac")
        XCTAssertTrue(app.buttons["provider-claude-code"].waitForExistence(timeout: 15), "The New runtime list did not open")
        reveal(app, "provider-antigravity").tap()
        let name = app.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 15), "A new Antigravity has no name field")
        let message = text(app, "Nuphos on this computer is too old to add Antigravity. Update it there, then try again.")

        for attempt in 1...2 {
            // Scrolling to the reason can leave the field behind the title bar, where it still counts as hittable.
            for _ in 0..<8 {
                let area = room(app)
                if !name.exists || name.frame.minY < area.lowerBound { app.swipeDown(velocity: .slow) }
                else if name.frame.maxY > area.upperBound { app.swipeUp(velocity: .slow) }
                else { break }
            }
            name.tap()
            XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "The name field did not bring up the keyboard")
            submit(app)
            let deadline = Date(timeIntervalSinceNow: 15)
            while !isInView(message, app), Date() < deadline { Thread.sleep(forTimeInterval: 0.5) }
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "new-runtime-refused-\(attempt)"
            shot.lifetime = .keepAlways
            add(shot)
            XCTAssertTrue(isInView(message, app), "The reason is out of view on attempt \(attempt): \(message.exists ? message.frame : .zero) in \(room(app))")
        }
    }

    /// The whole row, as a sliver of it is hittable too. Its own padding, 11 points, may touch the edge.
    private func isInView(_ row: XCUIElement, _ app: XCUIApplication) -> Bool {
        guard row.exists else { return false }
        let area = room(app), frame = row.frame
        return frame.minY >= area.lowerBound - 8 && frame.maxY <= area.upperBound + 8
    }

    /// What the sheet shows between its title bar and the keyboard. The keyboard's frame leaves out its suggestions, 45 points.
    private func room(_ app: XCUIApplication) -> ClosedRange<CGFloat> {
        let top = app.navigationBars["New runtime"].firstMatch.frame.maxY
        let window = app.frame.maxY, keyboard = app.keyboards.firstMatch
        let bottom = keyboard.exists && keyboard.frame.minY < window ? keyboard.frame.minY - 45 : window
        return top...max(top, bottom)
    }
}
