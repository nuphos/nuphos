import MarkdownView
import Testing
import UIKit
@testable import nuphos_ios

/// A reply's table hands VoiceOver its cells row by row, with their text as it
/// streams in (#8606).
@MainActor
enum TableCellAccessibilityTests {
    @Test static func cellsReadRowByRowWithAHeaderRow() {
        let view = reply("""
        Before.

        | Component | Owner | Command |
        |---|---|---|
        | Sync service | [Jo Patel](https://example.com/jo) | `npm test` |
        | Search | **Sam Rivera** | |
        """)
        let cells = tableCells(in: view)
        #expect(cells.map(\.accessibilityLabel) == [
            "Component", "Owner", "Command",
            "Sync service", "Jo Patel", "npm test",
            "Search", "Sam Rivera", "",
        ])
        #expect(cells.allSatisfy { $0.isAccessibilityElement })
        #expect(cells.map { $0.accessibilityTraits.contains(.header) } == [true, true, true] + Array(repeating: false, count: 6))
        #expect(cells.allSatisfy { $0.accessibilityTraits.contains(.staticText) })
    }

    @Test static func cellsFollowAStreamedReply() {
        let view = reply("| Component | Owner |\n|---|---|\n| Sync | Jo |")
        let first = tableCells(in: view)
        #expect(first.map(\.accessibilityLabel) == ["Component", "Owner", "Sync", "Jo"])

        show("| Component | Owner |\n|---|---|\n| Sync service | Jo Patel |\n| Search | Sam", in: view)
        let grown = tableCells(in: view)
        #expect(grown.map(\.accessibilityLabel) == ["Component", "Owner", "Sync service", "Jo Patel", "Search", "Sam"])
        #expect(zip(first, grown).allSatisfy { $0 === $1 }, "The table made new cells, so this no longer covers a kept one")

        // A third column moves the first body cell into the header row.
        show("| Component | Owner | Region |\n|---|---|---|\n| Sync service | Jo Patel | eu-west-1 |", in: view)
        let wider = tableCells(in: view)
        #expect(wider.map(\.accessibilityLabel) == ["Component", "Owner", "Region", "Sync service", "Jo Patel", "eu-west-1"])
        #expect(wider.map { $0.accessibilityTraits.contains(.header) } == [true, true, true, false, false, false])

        // Fewer rows leave no cell of the longer table behind.
        show("| Component | Owner |\n|---|---|\n| Search | Sam Rivera |", in: view)
        let shorter = tableCells(in: view)
        #expect(shorter.map(\.accessibilityLabel) == ["Component", "Owner", "Search", "Sam Rivera"])
        #expect(shorter.map { $0.accessibilityTraits.contains(.header) } == [true, true, false, false])
    }

    @Test static func everyCellOffersTheTableActions() {
        let cells = tableCells(in: reply("| Component | Owner |\n|---|---|\n| Sync service | Jo Patel |"))
        #expect(cells.count == 4)
        for cell in cells {
            #expect(cell.accessibilityCustomActions?.map(\.name) == ["Copy Table", "Expand"])
        }
    }

    private static func reply(_ markdown: String) -> MarkdownTextView {
        let view = MarkdownTextView()
        view.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        show(markdown, in: view)
        return view
    }

    private static func show(_ markdown: String, in view: MarkdownTextView) {
        let theme = AssistantMarkdown.theme
        view.setContentImmediately(MarkdownContent(markdown: markdown, theme: theme), theme: theme)
        view.layoutIfNeeded()
    }

    /// What VoiceOver steps through in the reply's table, in order.
    private static func tableCells(in view: MarkdownTextView) -> [UIView] {
        find(UIScrollView.self, in: view)?.accessibilityElements as? [UIView] ?? []
    }

    private static func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        if let match = view as? T { return match }
        return view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
}
