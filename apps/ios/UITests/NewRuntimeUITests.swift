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

    private func computers(_ responses: String = "new-runtime-responses", language: [String] = []) -> XCUIApplication {
        let fixture = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures/\(responses).json")
        let app = XCUIApplication()
        // `-page runtimes` opens the Runtimes page itself, which is what these check; the
        // home toolbar's own way in is #3433's.
        app.launchArguments = ["-preview-home", "-preview-no-push", "-page", "runtimes"] + language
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

    /// New runtime is in the computer's menu, so the menu is opened first. A tap the open
    /// menu misses leaves it up, so New runtime is tapped until the menu is gone.
    private func addRuntime(_ app: XCUIApplication, _ device: String) {
        reveal(app, "actions-device:\(device)").tap()
        let add = app.buttons["new-runtime-device:\(device)"]
        XCTAssertTrue(add.waitForExistence(timeout: 5), "\(device) offers no New runtime")
        for _ in 0..<3 where add.exists {
            add.tap()
            _ = add.waitForNonExistence(timeout: 3)
        }
    }

    func testTheComputersYouManageOfferANewRuntime() {
        let app = computers()
        // Robin's Mac is shared with `use` access, and its section is on screen beside
        // this one, so its having no menu, where New runtime is, is a real absence.
        XCTAssertFalse(app.buttons["actions-device:teammate-mac"].exists, "Use access offers New runtime")
        addRuntime(app, "mac-mini")
        XCTAssertTrue(app.buttons["provider-claude-code"].waitForExistence(timeout: 15), "A computer you manage has no New runtime")
    }

    /// Desktop's LOCAL_AGENT_PROVIDERS and newAgentAction: every provider, in that order,
    /// and a signed-out one offered its sign-in.
    func testTheListOffersDesktopsProvidersAndSignsInASignedOutOne() {
        let app = computers()
        addRuntime(app, "macbook")

        let order = ["claude-code", "codex", "grok", "antigravity", "opencode", "dsh", "hermes", "pi", "cursor", "codebuddy", "minimax"]
        for provider in order {
            XCTAssertTrue(app.buttons["provider-\(provider)"].waitForExistence(timeout: 15),
                          "\(provider) is missing from the New runtime list")
        }
        let offered = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'provider-'"))
        XCTAssertEqual((0..<offered.count).map { offered.element(boundBy: $0).identifier },
                       order.map { "provider-\($0)" }, "The providers are not in Desktop's order")

        // This computer's Codex is signed out, so that one signs in rather than doubling.
        XCTAssertTrue(text(app, "Sign in to Codex").exists, "A signed-out Codex is not offered its sign-in")
        XCTAssertTrue(text(app, "Claude Code").exists, "Claude Code is not offered as a new runtime")
        XCTAssertTrue(text(app, "DeepSeek Harness · Preview").exists, "DeepSeek Harness is not marked a preview")
        XCTAssertTrue(text(app, "Pi · Preview").exists, "Pi is not marked a preview")
        XCTAssertTrue(text(app, "Cursor · Preview").exists, "Cursor is not marked a preview")
    }

    func testANewRuntimeIsNamedThenTakenToItsSignIn() {
        let app = computers()
        addRuntime(app, "mac-mini")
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
        XCTAssertTrue(text(app, "Sign in to OpenCode").waitForExistence(timeout: 60),
                      "The new runtime did not reach its sign-in")
        XCTAssertTrue(button(app, "Cancel").exists, "Leaving the sign-in is the only way to undo the runtime")
    }

    /// Each Antigravity has an account of its own, so the list offers it where it is missing,
    /// to add another where one is signed in, and to sign in again where it is signed out.
    /// Each list is captured, in Simplified Chinese, before any assertion.
    func testAntigravityIsOfferedOnEveryComputer() {
        let app = computers("new-runtime-antigravity-responses",
                            language: ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"])
        var listed: [String: Bool] = [:]

        for (state, device) in [("no-antigravity", "macbook"), ("signed-in", "studio-signed-in"),
                                ("signed-out", "studio-signed-out")] {
            addRuntime(app, device)
            XCTAssertTrue(app.buttons["provider-codex"].waitForExistence(timeout: 15), "The \(state) list did not open")
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "new-runtime-antigravity-\(state)"
            shot.lifetime = .keepAlways
            add(shot)
            listed[state] = app.buttons["provider-antigravity"].exists
            app.navigationBars.buttons.firstMatch.tap()
            XCTAssertTrue(app.buttons["actions-device:\(device)"].waitForExistence(timeout: 15))
        }
        XCTAssertEqual(listed["no-antigravity"], true, "A computer without Antigravity is not offered it")
        XCTAssertEqual(listed["signed-in"], true, "A computer with a signed-in Antigravity is not offered another")
        XCTAssertEqual(listed["signed-out"], true, "A signed-out Antigravity is not offered its sign-in")
    }

    /// A new Antigravity is named like any other runtime, then taken to its sign-in.
    func testANewAntigravityIsNamedThenSignedIn() {
        let app = computers("new-runtime-antigravity-responses")
        addRuntime(app, "macbook")
        let antigravity = app.buttons["provider-antigravity"]
        XCTAssertTrue(antigravity.waitForExistence(timeout: 15), "Antigravity is missing from the list")
        antigravity.tap()

        let name = app.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 15), "A new Antigravity has no name field")
        XCTAssertEqual(name.value as? String, "Antigravity", "A new Antigravity does not start with its provider's name")
        button(app, "Continue").tap()

        XCTAssertTrue(text(app, "Sign in to Antigravity").waitForExistence(timeout: 60),
                      "Antigravity did not reach its sign-in")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "new-runtime-antigravity-install-sign-in"
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Google ends Antigravity's sign-in on a page that shows a code (#5735), so the sheet asks
    /// for that code, not for an address the browser never shows.
    func testAntigravitySignInAsksForTheCodeGoogleShows() {
        let app = computers("new-runtime-antigravity-responses")
        addRuntime(app, "macbook")
        let antigravity = app.buttons["provider-antigravity"]
        XCTAssertTrue(antigravity.waitForExistence(timeout: 15), "Antigravity is missing from the list")
        antigravity.tap()
        XCTAssertTrue(app.textFields.firstMatch.waitForExistence(timeout: 15), "A new Antigravity has no name field")
        button(app, "Continue").tap()
        let start = app.buttons["Sign In"]
        XCTAssertTrue(start.waitForExistence(timeout: 60), "Antigravity did not reach its sign-in")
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
        XCTAssertTrue(text(app, "Fill in the field above, then tap Continue.").waitForExistence(timeout: 5), "Continue does nothing")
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
}
