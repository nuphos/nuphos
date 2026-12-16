import XCTest

/// A reply with a `mermaid` fence renders an inline diagram card that opens a
/// zoomable fullscreen viewer; an invalid fence silently stays a code block.
final class MermaidUITests: XCTestCase {
    func testMermaidDiagramRendersInlineAndOpensFullscreen() throws {
        try verifyFlow(dark: false)
    }

    func testMermaidDiagramRendersInDarkMode() throws {
        try verifyFlow(dark: true)
    }

    private func verifyFlow(dark: Bool) throws {
        XCUIDevice.shared.appearance = dark ? .dark : .light
        defer { XCUIDevice.shared.appearance = .light }
        let mode = dark ? "dark" : "light"
        let app = try launch(dark: dark)

        let block = app.descendants(matching: .any)["mermaid-block"].firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 30), "The Mermaid card never showed")
        let expand = app.buttons["mermaid-expand"].firstMatch
        XCTAssertTrue(expand.waitForExistence(timeout: 15), "The Mermaid expand button never showed")
        let copy = app.buttons["mermaid-copy"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 10), "The Mermaid copy button never showed")
        XCTAssertGreaterThanOrEqual(block.frame.height, 80, "The Mermaid card collapsed below min height")
        XCTAssertLessThanOrEqual(block.frame.height, 440, "The Mermaid card exceeded max height")

        // The broken fence must fall back to a code block, leaving exactly one diagram card.
        let fallback = app.descendants(matching: .any)["mermaid-fallback"].firstMatch
        XCTAssertTrue(fallback.waitForExistence(timeout: 15), "Invalid Mermaid fence did not fall back to code")
        XCTAssertEqual(
            app.descendants(matching: .any).matching(identifier: "mermaid-block").count,
            1,
            "Invalid Mermaid fence must not stay rendered as a diagram card"
        )
        shot("mermaid-inline-\(mode)")

        expand.tap()
        let close = app.buttons["mermaid-fullscreen-close"].firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 15), "The fullscreen viewer never opened")
        let fullWeb = app.webViews["mermaid-fullscreen-webview"].firstMatch
        XCTAssertTrue(fullWeb.waitForExistence(timeout: 15), "The fullscreen diagram never loaded")
        shot("mermaid-fullscreen-\(mode)")

        close.tap()
        XCTAssertTrue(expand.waitForExistence(timeout: 10), "Did not return to conversation after closing")
    }

    private func launch(dark: Bool) throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        let live = fixtures.appending(path: "mermaid-live.json")
        let reply = "Type your email and password there."
        let diagram = "flowchart LR\\n  A[Order] --> B{Paid?}\\n  B -->|Yes| C[Pack]\\n  B -->|No| D[Remind]\\n  C --> E[Ship]"
        let broken = "flowchart LR\\n  A --> --> B[[[invalid"
        let text = try String(contentsOf: fixtures.appending(path: "dock-responses.json"), encoding: .utf8)
            .replacingOccurrences(
                of: "\(reply)\"",
                with: "Order flow:\\n\\n```mermaid\\n\(diagram)\\n```\\n\\nFallback check:\\n\\n```mermaid\\n\(broken)\\n```\""
            )
        try Data(text.utf8).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = [
            "-preview-home", "-preview-no-push", "-open-links",
            "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/dock-a",
        ]
        app.launchArguments += ["-AppleInterfaceStyle", dark ? "Dark" : "Light"]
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
