import MarkdownView
import Testing
import UIKit
@testable import nuphos_ios

/// The sheet Expand opens hands VoiceOver each cell with its text, and its
/// headers still sort (#8726).
@MainActor
struct TableSheetAccessibilityTests {
    @Test func cellsReadTheirTextUnderAHeaderRow() async throws {
        let sheet = try await Sheet("""
        | Component | Owner | Command |
        |---|---|---|
        | Sync service | [Jo Patel](https://example.com/jo) | `npm test` |
        | Search | **Sam Rivera** | |
        """)
        defer { sheet.close() }
        #expect(sheet.labels == [
            ["Component", "Owner", "Command"],
            ["Sync service", "Jo Patel", "npm test"],
            ["Search", "Sam Rivera", ""],
        ])
        for (row, cells) in sheet.rows.enumerated() {
            for cell in cells {
                #expect(cell.isAccessibilityElement)
                #expect(cell.accessibilityTraits.contains(.header) == (row == 0))
                #expect(cell.accessibilityTraits.contains(.button) == (row == 0))
                // Also where it has no text. `MarkdownTableSelectionUITests`
                // covers the frame an accessibility client is given.
                #expect(cell.bounds.width > 0 && cell.bounds.height > 0)
            }
        }
    }

    @Test func eachLinkIsAnActionThatOpensIt() async throws {
        var opened: [String] = []
        let sheet = try await Sheet("""
        | Component | [Guides](https://example.com/guides) |
        |---|---|
        | Search | Read [the **setup** guide](https://example.com/setup) or [the FAQ](https://example.com/faq) |
        | Billing | None |
        """) { link in
            switch link {
            case let .url(url): opened.append(url.absoluteString)
            case let .string(string): opened.append(string)
            }
        }
        defer { sheet.close() }
        #expect(sheet.actionNames == [[[], []], [[], ["the setup guide", "the FAQ"]], [[], []]])
        for action in sheet.rows[1][1].accessibilityCustomActions ?? [] {
            #expect(action.actionHandler?(action) == true)
        }
        #expect(opened == ["https://example.com/setup", "https://example.com/faq"])
    }

    /// Tapping a header moves the rows, keeps every cell's text with it, and
    /// says the direction on that header alone.
    @Test func sortedRowsReadInTheirNewOrder() async throws {
        let sheet = try await Sheet("| Component | Owner |\n|---|---|\n| Search | Sam |\n| Billing | Alex |\n| Sync | Jo |")
        defer { sheet.close() }
        let source: [[String?]] = [["Component", "Owner"], ["Search", "Sam"], ["Billing", "Alex"], ["Sync", "Jo"]]
        let ascending = [source[0], source[2], source[1], source[3]]
        let descending = [source[0], source[3], source[1], source[2]]
        let unsorted: [[String?]] = Array(repeating: [nil, nil], count: 4)
        #expect(sheet.labels == source)
        #expect(sheet.values == unsorted)
        let steps: [(order: [[String?]], value: String?)] = [
            (ascending, "Sorted ascending"), (descending, "Sorted descending"), (source, nil),
        ]
        for (order, value) in steps {
            let values: [[String?]] = [[value, nil]] + unsorted.dropFirst()
            sheet.tapHeader(0)
            await poll { sheet.labels == order && sheet.values == values }
            #expect(sheet.labels == order)
            #expect(sheet.values == values)
        }
    }

    /// A long table reuses its cells as it scrolls: none keeps the text or
    /// the links of the row it showed before.
    @Test func reusedCellsReadTheRowTheyShow() async throws {
        let count = 80
        let rows = (1 ... count).map { $0.isMultiple(of: 2) ? "| Item \($0) | [Guide \($0)](https://example.com/\($0)) |" : "| Item \($0) | None |" }
        let sheet = try await Sheet((["| Component | Guide |", "|---|---|"] + rows).joined(separator: "\n"))
        defer { sheet.close() }
        var seen = Set(sheet.table.visibleCells.map(ObjectIdentifier.init))
        var reused = false
        for row in stride(from: 5, through: count, by: 5) {
            sheet.table.scrollToItem(at: IndexPath(item: 0, section: row), at: .centeredVertically, animated: false)
            sheet.table.layoutIfNeeded()
            for path in sheet.table.indexPathsForVisibleItems where path.section > 0 {
                let cell = try #require(sheet.table.cellForItem(at: path))
                reused = reused || seen.contains(ObjectIdentifier(cell))
                let guide = path.section.isMultiple(of: 2) ? "Guide \(path.section)" : nil
                #expect(cell.accessibilityLabel == (path.item == 0 ? "Item \(path.section)" : guide ?? "None"))
                #expect((cell.accessibilityCustomActions ?? []).map(\.name) == (path.item == 1 ? [guide].compactMap(\.self) : []))
            }
            seen.formUnion(sheet.table.visibleCells.map(ObjectIdentifier.init))
        }
        #expect(reused, "No cell was reused, so this covers nothing")
    }
}

/// The sheet a reply's table opens through its own Expand action.
@MainActor
private struct Sheet {
    let table: UICollectionView
    private let window: UIWindow

    init(_ markdown: String, onLink: @escaping (LinkPayload) -> Void = { _ in }) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        let root = UIViewController()
        window.rootViewController = root
        window.isHidden = false
        let reply = MarkdownTextView()
        reply.frame = CGRect(x: 0, y: 0, width: 390, height: 600)
        root.view.addSubview(reply)
        reply.linkHandler = { link, _, _ in onLink(link) }
        let theme = AssistantMarkdown.theme
        reply.setContentImmediately(MarkdownContent(markdown: markdown, theme: theme), theme: theme)
        reply.layoutIfNeeded()

        let cells = find(UIScrollView.self, in: reply)?.accessibilityElements as? [UIView]
        let expand = try #require(cells?.first?.accessibilityCustomActions?.first { $0.name == "Expand" }, "The table offers no Expand")
        _ = expand.actionHandler?(expand)
        var shown: UICollectionView?
        await poll {
            guard let sheet = root.presentedViewController, !sheet.isBeingPresented else { return false }
            shown = find(UICollectionView.self, in: sheet.view)
            return shown?.visibleCells.isEmpty == false
        }
        table = try #require(shown, "Expand opened no table")
    }

    /// The cells on screen, row by row.
    var rows: [[UICollectionViewCell]] {
        table.layoutIfNeeded()
        return (0 ..< table.numberOfSections).map { row in
            (0 ..< table.numberOfItems(inSection: row)).compactMap { table.cellForItem(at: IndexPath(item: $0, section: row)) }
        }
    }

    var labels: [[String?]] { rows.map { $0.map(\.accessibilityLabel) } }
    var values: [[String?]] { rows.map { $0.map(\.accessibilityValue) } }
    var actionNames: [[[String]]] { rows.map { $0.map { ($0.accessibilityCustomActions ?? []).map(\.name) } } }

    func tapHeader(_ column: Int) {
        table.delegate?.collectionView?(table, didSelectItemAt: IndexPath(item: column, section: 0))
    }

    func close() {
        window.rootViewController?.dismiss(animated: false)
        window.isHidden = true
    }
}

@MainActor
private func poll(_ done: () -> Bool) async {
    let deadline = ContinuousClock.now + .seconds(10)
    while !done(), ContinuousClock.now < deadline {
        try? await Task.sleep(for: .milliseconds(50))
    }
}

@MainActor
private func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
    if let match = view as? T { return match }
    return view.subviews.lazy.compactMap { find(type, in: $0) }.first
}
