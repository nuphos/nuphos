import XCTest

/// A reply with a `nuphos-visualize` page shows it inline, in a web view as tall as its content,
/// and a button on it that asks to send a prompt only fills the composer: nothing is sent.
final class VisualizeUITests: XCTestCase {
    private static let prompt = "Break this down by region"

    func testButtonOnAVisualizationFillsTheComposer() throws {
        let app = try launch()

        let block = app.webViews["visualize-block"].exists ? app.webViews["visualize-block"] : app.webViews.firstMatch
        XCTAssertTrue(block.waitForExistence(timeout: 30), "The page never showed")
        let button = block.buttons["Go"]
        XCTAssertTrue(button.waitForExistence(timeout: 15), "The page's button did not render")
        XCTAssertGreaterThan(block.frame.height, 100, "The page did not size to its content")
        shot("visualize-before-tap")

        button.tap()
        let filled = app.descendants(matching: .any).matching(NSPredicate(format: "value == %@ OR label == %@", Self.prompt, Self.prompt)).firstMatch
        XCTAssertTrue(filled.waitForExistence(timeout: 10), "The composer did not take the prompt")
        shot("visualize-composer-filled")
    }

    /// Opens the dock-a Task, whose reply holds one page with a single button.
    private func launch() throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        let live = fixtures.appending(path: "visualize-live.json")
        let reply = "Type your email and password there."
        let page = "<button style=\\\"display:block;width:100%;height:120px\\\" data-nuphos-send=\\\"\(Self.prompt)\\\">Go</button>"
        let text = try String(contentsOf: fixtures.appending(path: "dock-responses.json"), encoding: .utf8)
            .replacingOccurrences(of: "\(reply)\"", with: "Here is the chart.\\n\\n```nuphos-visualize\\n\(page)\\n```\\n\\nDone.\"")
        try Data(text.utf8).write(to: live, options: .atomic)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-open-links",
                               "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/dock-a"]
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
