import MarkdownView
import Testing
import UIKit
@testable import nuphos_ios

/// A reply's table hands VoiceOver its cells row by row, with their text as it
/// streams in (#8606), and the place of a cell without text (#8726).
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

    /// A cell without text draws nothing, but VoiceOver still finds it in its
    /// own row and column, however the column is aligned.
    @Test static func blankCellsCoverTheirPlaceInTheTable() throws {
        let view = reply("""
        | Component | | Command | |
        |:---|:---:|---:|---|
        | | Jo Patel | | |
        | Search | | `npm test` | |
        """)
        let window = try show(view)
        defer { window.isHidden = true }
        expectOwnPlaces(tableCells(in: view), columns: 4, blanks: 7)
    }

    /// The place follows the table as it scrolls, as its columns grow with
    /// the reply, and as the reply's width changes.
    @Test static func blankCellsKeepTheirPlaceAsTheTableMoves() throws {
        let header = "| Component | Owner | Command | Region | Schedule |\n|---|---|---|---|---|\n"
        let view = reply(header + "| Sync service | | `npm test` | | Daily |")
        let window = try show(view)
        defer { window.isHidden = true }
        let cells = tableCells(in: view)
        expectOwnPlaces(cells, columns: 5, blanks: 2)

        let scroll = try #require(find(UIScrollView.self, in: view))
        let before = cells.map(place(of:))
        scroll.contentOffset.x = 60
        for (cell, frame) in zip(cells, before) {
            #expect(isClose(place(of: cell), frame.offsetBy(dx: -60, dy: 0)))
        }
        scroll.contentOffset.x = 0

        // The first blank cell gets text, and its longer row widens the columns.
        show(header + "| Sync service for every region | Jo Patel | `npm test` | | Daily |", in: view)
        expectOwnPlaces(tableCells(in: view), columns: 5, blanks: 1)
        #expect(tableCells(in: view)[8].accessibilityFrame.minX > before[8].minX, "No column grew, so this covers nothing")

        view.frame.size.width = 300
        view.layoutIfNeeded()
        expectOwnPlaces(tableCells(in: view), columns: 5, blanks: 1)
    }

    /// Every blank cell has a size, spans its row, lines up with its column
    /// and covers no text.
    private static func expectOwnPlaces(_ cells: [UIView], columns: Int, blanks: Int) {
        #expect(cells.filter { $0.accessibilityLabel == "" }.count == blanks)
        for (index, cell) in cells.enumerated() where cell.accessibilityLabel == "" {
            let place = cell.accessibilityFrame
            #expect(place.width > 0, "row \(index / columns), column \(index % columns)")
            #expect(place.height > 0, "row \(index / columns), column \(index % columns)")
            for (other, text) in cells.enumerated() where text.accessibilityLabel != "" {
                let frame = Self.place(of: text)
                #expect(!frame.isEmpty)
                #expect(!place.intersects(frame))
                if other / columns == index / columns {
                    #expect(place.minY <= frame.minY && place.maxY >= frame.maxY)
                }
                if other % columns == index % columns {
                    #expect(place.minX <= frame.minX && place.maxX >= frame.maxX)
                }
            }
        }
        // Side by side, blank cells share an edge and never overlap.
        for index in cells.indices.dropLast() where index % columns < columns - 1 {
            guard cells[index].accessibilityLabel == "", cells[index + 1].accessibilityLabel == "" else { continue }
            #expect(abs(cells[index].accessibilityFrame.maxX - cells[index + 1].accessibilityFrame.minX) < 0.5)
        }
    }

    /// The frame a blank cell reports, or where a cell's text is drawn. UIKit
    /// works out the latter's own frame only while an accessibility client is
    /// attached: `MarkdownTableSelectionUITests` covers it.
    private static func place(of cell: UIView) -> CGRect {
        guard cell.accessibilityLabel != "", let screen = cell.window?.screen else { return cell.accessibilityFrame }
        return cell.convert(cell.bounds, to: screen.coordinateSpace)
    }

    /// Equal but for rounding to pixels.
    private static func isClose(_ a: CGRect, _ b: CGRect) -> Bool {
        abs(a.minX - b.minX) < 0.5 && abs(a.minY - b.minY) < 0.5 && abs(a.maxX - b.maxX) < 0.5 && abs(a.maxY - b.maxY) < 0.5
    }

    /// Puts the reply on screen, where its cells have a place.
    private static func show(_ view: UIView) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.isHidden = false
        window.addSubview(view)
        window.layoutIfNeeded()
        return window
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
