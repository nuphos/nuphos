import XCTest

/// A long press on a word in a reply's Markdown table selects that word, not
/// one in the paragraph below the table (#3318). The table is wider than the
/// screen, so it scrolls on its own.
final class MarkdownTableSelectionUITests: XCTestCase {
    private let reply = "Type your email and password there."

    func testLongPressInATableCellSelectsTheCellWord() throws {
        continueAfterFailure = false
        let rows = (1...6).map { "| Cellword | eu-west-\($0) | ops | A note long enough to push this table past the screen edge |" }
        let table = (["| Name | Region | Owner | Notes |", "|---|---|---|---|"] + rows).joined(separator: "\\n")
        let app = try launch(with: "\(table)\\n\\nParagraph below the table.")

        let window = app.windows.firstMatch.frame
        // The composer is a text view (a vertical text field on iOS 27) or a text field.
        let field = app.textViews.firstMatch
        let hasField = field.waitForExistence(timeout: 30) || app.textFields.firstMatch.exists
        shot(app, "opened")
        XCTAssertTrue(hasField, "No composer")
        let composer = field.exists ? field : app.textFields.firstMatch
        sleep(2)
        shot(app, "reply")
        // A label is only as tall as its text, while the wrapped notes make
        // each row taller, so press the fifth row's label itself.
        let cell = cells("Cellword", in: app).element(boundBy: 4)
        XCTAssertTrue(cell.waitForExistence(timeout: 5), "No table cell")
        cell.press(forDuration: 1)
        let copy = app.menuItems["Copy"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5), "The long press selected nothing")
        shot(app, "selection")
        copy.tap()

        composer.tap()
        composer.press(forDuration: 1)
        let paste = app.menuItems["Paste"].firstMatch
        XCTAssertTrue(paste.waitForExistence(timeout: 5))
        paste.tap()
        XCTAssertEqual(composer.value as? String, "Cellword", "The press on \(cell.frame) in \(window) copied the wrong word")
        shot(app, "pasted")
    }

    /// The table has no title bar, so the selection's menu holds its actions.
    func testSelectionMenuCopiesAndExpandsTheTable() throws {
        continueAfterFailure = false
        let app = try launch(with: "| Name | Region |\\n|---|---|\\n| Cellword | eu-west-1 |\\n\\nParagraph below the table.")
        let cell = cells("Name", in: app).firstMatch
        XCTAssertTrue(cell.waitForExistence(timeout: 30), "No table cell")
        sleep(2)

        choose("Copy Table", from: cell, in: app)
        let field = app.textViews.firstMatch
        let composer = field.exists ? field : app.textFields.firstMatch
        composer.tap()
        composer.press(forDuration: 1)
        let paste = app.menuItems["Paste"].firstMatch
        XCTAssertTrue(paste.waitForExistence(timeout: 5))
        paste.tap()
        XCTAssertTrue((composer.value as? String ?? "").contains("eu-west-1"), "Copy Table copied no table")
        app.collectionViews["chat.transcript"].swipeDown()
        choose("Expand", from: cell, in: app)
        sleep(2)
        shot(app, "expanded")
        XCTAssertFalse(composer.isHittable, "Expand opened nothing")
    }

    /// The sheet Expand opens reads row by row, sorts from its headers, and
    /// still selects a cell's text (#8726).
    func testExpandedTableReadsRowByRowAndSorts() throws {
        continueAfterFailure = false
        let app = try launch(with: "| Name | Region |\\n|---|---|\\n| Search | eu-west-1 |\\n| Billing | us-east-2 |\\n\\nParagraph below the table.")
        let cell = cells("Name", in: app).firstMatch
        XCTAssertTrue(cell.waitForExistence(timeout: 30), "No table cell")
        sleep(2)
        choose("Expand", from: cell, in: app)

        let texts = ["Name", "Region", "Search", "eu-west-1", "Billing", "us-east-2"]
        let sheet = app.collectionViews.matching(NSPredicate(format: "identifier != %@", "chat.transcript")).firstMatch
        XCTAssertTrue(sheet.waitForExistence(timeout: 10), "Expand opened no table")
        let read = sheet.descendants(matching: .any).matching(NSPredicate(format: "label IN %@", texts))
        _ = read.firstMatch.waitForExistence(timeout: 5)
        shot(app, "sheet")
        XCTAssertEqual(read.allElementsBoundByIndex.map(\.label), texts)
        // Each element is the whole cell, not only its text: neighbours touch.
        let frames = read.allElementsBoundByIndex.map(\.frame)
        for index in frames.indices {
            XCTAssertFalse(frames[index].isEmpty, "\(texts[index]) has no size")
            if index % 2 == 0 { XCTAssertEqual(frames[index].maxX, frames[index + 1].minX, accuracy: 1) }
            if index + 2 < frames.count { XCTAssertEqual(frames[index].maxY, frames[index + 2].minY, accuracy: 1) }
        }

        read.matching(NSPredicate(format: "label == %@", "Name")).firstMatch.tap()
        sleep(1)
        shot(app, "sorted")
        XCTAssertEqual(read.allElementsBoundByIndex.map(\.label), ["Name", "Region", "Billing", "us-east-2", "Search", "eu-west-1"])
        XCTAssertEqual(read.allElementsBoundByIndex.map { $0.value as? String ?? "" }, ["Sorted ascending", "", "", "", "", ""])

        // The column is wider than its text, which starts at the leading edge.
        read.matching(NSPredicate(format: "label == %@", "Billing")).firstMatch
            .coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5)).withOffset(CGVector(dx: 36, dy: 0))
            .press(forDuration: 1)
        XCTAssertTrue(app.menuItems["Copy"].firstMatch.waitForExistence(timeout: 5), "The long press selected nothing")
        shot(app, "sheet selection")
    }

    /// Assistive technologies find each cell by its text (#8606).
    func testEveryTableCellIsFoundByItsText() throws {
        let app = try launch(with: "Paragraph above the table.\\n\\n| Name | Region |\\n|---|---|\\n| Cellword | eu-west-1 |\\n\\nParagraph below the table.")
        XCTAssertTrue(app.collectionViews["chat.transcript"].scrollViews.firstMatch.waitForExistence(timeout: 30), "No table")
        for text in ["Name", "Region", "Cellword", "eu-west-1"] {
            _ = cells(text, in: app).firstMatch.waitForExistence(timeout: 5)
            XCTAssertEqual(cells(text, in: app).count, 1, "Elements labelled “\(text)” in the table")
        }
        shot(app, "cells")
    }

    /// A cell without text still has its place in the reply's table, also
    /// after the table scrolls (#8726).
    func testBlankTableCellsHaveTheirPlace() throws {
        continueAfterFailure = false
        let columns = 4
        let app = try launch(with: "| Component | | Command that restarts it | Notes for the next person on call |\\n|:---|:---:|---:|---|\\n| | Jo Patel | | |\\n| Search | | `npm test` | |\\n\\nParagraph below the table.")
        XCTAssertTrue(cells("Search", in: app).firstMatch.waitForExistence(timeout: 30), "No table cell")
        sleep(2)
        shot(app, "blank cells")
        let table = app.collectionViews["chat.transcript"].scrollViews.firstMatch
        func read() -> [(label: String, frame: CGRect)] {
            table.staticTexts.allElementsBoundByIndex.map { ($0.label, $0.frame) }
        }

        let shown = read()
        XCTAssertEqual(shown.map(\.label), ["Component", "", "Command that restarts it", "Notes for the next person on call",
                                            "", "Jo Patel", "", "", "Search", "", "npm test", ""])
        // First that the frames can be trusted: every text has one.
        for cell in shown where !cell.label.isEmpty { XCTAssertFalse(cell.frame.isEmpty, "\(shown)") }
        for (index, blank) in shown.enumerated() where blank.label.isEmpty {
            XCTAssertFalse(blank.frame.isEmpty, "Row \(index / columns), column \(index % columns) has no size: \(shown)")
            for (other, text) in shown.enumerated() where !text.label.isEmpty {
                XCTAssertFalse(blank.frame.intersects(text.frame), "\(index) covers \(other): \(shown)")
                if other / columns == index / columns {
                    XCTAssertTrue(blank.frame.minY <= text.frame.minY && blank.frame.maxY >= text.frame.maxY, "\(index), \(other): \(shown)")
                }
                if other % columns == index % columns {
                    XCTAssertTrue(blank.frame.minX <= text.frame.minX && blank.frame.maxX >= text.frame.maxX, "\(index), \(other): \(shown)")
                }
            }
        }

        table.swipeLeft()
        sleep(2)
        shot(app, "blank cells scrolled")
        let scrolled = read()
        XCTAssertEqual(scrolled.count, shown.count)
        let moved = scrolled[0].frame.minX - shown[0].frame.minX
        XCTAssertLessThan(moved, -1, "The table did not scroll, so this covers nothing")
        for (after, before) in zip(scrolled, shown) {
            XCTAssertEqual(after.frame.minX, before.frame.minX + moved, accuracy: 1, "\(before.label)")
        }
    }

    /// Picks `title` from the menu a long press on `cell` opens.
    private func choose(_ title: String, from cell: XCUIElement, in app: XCUIApplication) {
        cell.press(forDuration: 1)
        XCTAssertTrue(app.menuItems["Copy"].firstMatch.waitForExistence(timeout: 5), "The long press selected nothing")
        // The later pages list their items as buttons.
        let item = app.buttons[title].firstMatch
        // A narrow screen puts the later items on the menu's next page.
        let next = app.buttons["Next Page"].firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 3), "No next page")
        next.tap()
        XCTAssertTrue(item.waitForExistence(timeout: 3), "No \(title) in the menu: \(app.debugDescription)")
        shot(app, title)
        item.tap()
    }

    /// The elements in the reply's table whose label is `text`.
    private func cells(_ text: String, in app: XCUIApplication) -> XCUIElementQuery {
        app.collectionViews["chat.transcript"].scrollViews.firstMatch
            .descendants(matching: .any).matching(NSPredicate(format: "label == %@", text))
    }

    /// Opens the dock Task with its last reply replaced by `markdown`.
    private func launch(with markdown: String) throws -> XCUIApplication {
        let fixtures = URL(filePath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appending(path: "tests/fixtures")
        let live = FileManager.default.temporaryDirectory.appending(path: "markdown-table-\(UUID().uuidString).json")
        let text = try String(contentsOf: fixtures.appending(path: "dock-responses.json"), encoding: .utf8)
        let replaced = text.replacingOccurrences(
            of: "I opened the sign-up page in the Nuphos browser on your Mac. \(reply)\"", with: "\(markdown)\"")
        XCTAssertNotEqual(replaced, text, "The fixture's reply moved")
        try replaced.write(to: live, atomically: true, encoding: .utf8)
        addTeardownBlock { try? FileManager.default.removeItem(at: live) }

        let app = XCUIApplication()
        app.launchArguments = ["-preview-home", "-preview-no-push", "-open-links",
                               "https://nuphos.ai/teams/64b5f1c2e4b0a1d2c3e4f5a6/agent/dock-a"]
        app.launchEnvironment = ["NUPHOS_PREVIEW_RESPONSES": live.path]
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
