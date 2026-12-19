import Foundation
import Testing
@testable import nuphos_ios

enum TeamBoardsTests {
    @Test static func pinnedBoardsSortByPinnedAtAscending() {
        let boards = [
            TeamBoardSummary(id: "b3", title: "Release Tracker", pinnedAt: "2026-12-10T12:00:00Z"),
            TeamBoardSummary(id: "b1", title: "Incident Status", pinnedAt: "2026-12-08T08:00:00Z"),
            TeamBoardSummary(id: "b2", title: "Unpinned Board", pinnedAt: nil),
            TeamBoardSummary(id: "b4", title: "Sprint 2", pinnedAt: "2026-12-08T08:00:00Z"),
        ]
        let pinned = TeamBoardOrder.pinned(boards)
        #expect(pinned.map(\.id) == ["b1", "b4", "b3"])
    }

    @Test static func sharedOrderPlacesPositionsBeforeUnplacedAndFoldersBeforeBoards() {
        let folders = [
            TeamBoardFolder(id: "f2", name: "Operations", position: nil),
            TeamBoardFolder(id: "f1", name: "Engineering", position: 2048),
        ]
        let boards = [
            TeamBoardSummary(id: "b-pos", title: "Zeta", position: 1024),
            TeamBoardSummary(id: "b-unplaced-10", title: "Sprint 10", position: nil),
            TeamBoardSummary(id: "b-unplaced-2", title: "Sprint 2", position: nil),
            TeamBoardSummary(id: "b-orphan", title: "Orphaned", folderId: "missing-folder", position: nil),
            TeamBoardSummary(id: "b-in-eng-2", title: "Roadmap", folderId: "f1", position: 200),
            TeamBoardSummary(id: "b-in-eng-1", title: "Alerts", folderId: "f1", position: 100),
        ]

        let entries = TeamBoardOrder.topLevel(boards: boards, folders: folders)
        #expect(entries.map(\.id) == [
            "board:b-pos",
            "folder:f1",
            "folder:f2",
            "board:b-orphan",
            "board:b-unplaced-2",
            "board:b-unplaced-10",
        ])

        guard case .folder(_, let engBoards) = entries[1] else {
            Issue.record("Expected Engineering folder at index 1")
            return
        }
        #expect(engBoards.map(\.id) == ["b-in-eng-1", "b-in-eng-2"])
    }

    @Test static func sandboxInjectsStrictCspFirstAndStripsResourceHints() {
        for page in [
            "<p>MARK</p>",
            "<!doctype html><p>MARK</p>",
            "<html><head><title>t</title></head><body>MARK</body></html>",
            "<link rel=\"preconnect\" href=\"https://evil.example\"><link rel='dns-prefetch' href='//evil.example'><p>MARK</p>",
        ] {
            let doc = TeamBoardSandbox.document(page, boardId: "board-1", nonce: "nonce-123", dark: true)
            #expect(doc.hasPrefix("<!doctype html><html><head>"), Comment(rawValue: page))
            #expect(doc.contains("Content-Security-Policy"), Comment(rawValue: page))
            #expect(doc.contains("connect-src 'none'"), Comment(rawValue: page))
            #expect(doc.contains("frame-src 'none'"), Comment(rawValue: page))
            #expect(doc.contains("form-action 'none'"), Comment(rawValue: page))
            #expect(doc.contains("base-uri 'none'"), Comment(rawValue: page))
            #expect(!doc.contains("cdn.jsdelivr.net"), Comment(rawValue: page))
            #expect(!doc.contains("evil.example"), Comment(rawValue: page))
            #expect(doc.range(of: "Content-Security-Policy")!.lowerBound < doc.range(of: "MARK")!.lowerBound, Comment(rawValue: page))
        }

        let withViewport = TeamBoardSandbox.document("<meta name=\"viewport\" content=\"width=device-width\"><p>x</p>", boardId: "b", nonce: "n", dark: false)
        #expect(withViewport.components(separatedBy: "viewport").count == 2)
    }

    @Test static func navigationPolicyAllowsOnlyAboutLoadAndInPageAnchors() {
        #expect(TeamBoardSandbox.allowNavigation(kind: .other, isMainFrame: true, url: URL(string: "about:blank")))
        #expect(TeamBoardSandbox.allowNavigation(kind: .linkActivated, isMainFrame: true, url: URL(string: "about:blank#details")))

        #expect(!TeamBoardSandbox.allowNavigation(kind: .other, isMainFrame: false, url: URL(string: "about:blank")))
        #expect(!TeamBoardSandbox.allowNavigation(kind: .linkActivated, isMainFrame: true, url: URL(string: "https://example.com")))
        #expect(!TeamBoardSandbox.allowNavigation(kind: .linkActivated, isMainFrame: true, url: URL(string: "http://example.com")))
        #expect(!TeamBoardSandbox.allowNavigation(kind: .other, isMainFrame: true, url: URL(string: "https://example.com")))
        #expect(!TeamBoardSandbox.allowNavigation(kind: .other, isMainFrame: true, url: URL(string: "file:///etc/passwd")))
        #expect(!TeamBoardSandbox.allowNavigation(kind: .linkActivated, isMainFrame: true, url: URL(string: "javascript:alert(1)")))
        #expect(!TeamBoardSandbox.allowNavigation(kind: .blocked, isMainFrame: true, url: URL(string: "about:blank")))
    }

    @Test static func parseRequestChecksNonceOpAndIntegerId() {
        let valid: [String: Any] = ["nonce": "n1", "id": 3, "op": "list", "args": []]
        #expect(TeamBoardSandbox.parseRequest(valid, expectedNonce: "n1") == .init(id: 3, op: .list, args: []))
        #expect(TeamBoardSandbox.parseRequest(valid, expectedNonce: "wrong") == nil)
        #expect(TeamBoardSandbox.parseRequest(["nonce": "n1", "id": true, "op": "list", "args": []], expectedNonce: "n1") == nil)
        #expect(TeamBoardSandbox.parseRequest(["nonce": "n1", "id": 1, "op": "exec", "args": []], expectedNonce: "n1") == nil)
        #expect(TeamBoardSandbox.parseRequest(["nonce": "n1", "id": 0, "op": "list", "args": []], expectedNonce: "n1") == nil)
    }

    private final class FakeItemsClient: TeamBoardItemsClient {
        var items: [TeamBoardItem]
        var nextId = 1
        var writeCalls = 0

        init(items: [TeamBoardItem] = []) { self.items = items }

        func list(teamId: String, boardId: String) async throws -> [TeamBoardItem] { items }

        func create(teamId: String, boardId: String, data: JSONValue) async throws -> TeamBoardItem {
            let item = TeamBoardItem(id: "item-\(nextId)", version: 1, data: data)
            nextId += 1
            items.append(item)
            return item
        }

        func update(teamId: String, boardId: String, itemId: String, version: Int, data: JSONValue) async throws -> TeamBoardItem {
            writeCalls += 1
            let updated = TeamBoardItem(id: itemId, version: version + 1, data: data)
            if let idx = items.firstIndex(where: { $0.id == itemId }) { items[idx] = updated }
            return updated
        }

        func delete(teamId: String, boardId: String, itemId: String, version: Int) async throws {
            writeCalls += 1
            items.removeAll { $0.id == itemId }
        }
    }

    @Test static func itemIdsThatCanLeaveTheirRouteAreRejectedBeforeAnyRequest() async {
        let client = FakeItemsClient()
        let host = TeamBoardHost(teamId: "t1", boardId: "b1", client: client)
        let probe = ["../members", "..", "a/b", "a\\b", "x?y=1", "x#y", "%2e%2e", "%2E%2E%2Fmembers", "a%2fb", "a b", ""]
        for (idx, id) in probe.enumerated() {
            let updated = await host.handle(.init(id: 10 + idx, op: .update, args: [.string(id), .number(1), .object([:])]))
            let removed = await host.handle(.init(id: 50 + idx, op: .remove, args: [.string(id), .number(1)]))
            #expect(updated.objectValue?["ok"]?.boolValue == false)
            #expect(removed.objectValue?["ok"]?.boolValue == false)
        }
        #expect(client.writeCalls == 0)
        let ok = await host.handle(.init(id: 99, op: .update, args: [.string("64f0c1_a-9"), .number(1), .object([:])]))
        #expect(ok.objectValue?["ok"]?.boolValue == true)
    }

    @Test static func requestPathsCannotLeaveTheirRoute() {
        for bad in ["teams/t/boards/b/items/../../members", "teams/t/%2e%2e/x", "teams/t/%2E%2E", "a/./b", "a\\b", "a/b?x", "a/b#x", "a%2Fb", "a%5cb"] {
            #expect(!AgentChatAPI.isSafeRequestPath(bad), "\(bad)")
        }
        for good in ["teams/t1/boards/b1/items/i-1", "agent/chat", "teams/t/emoji/😀", "a/b.c/d"] {
            #expect(AgentChatAPI.isSafeRequestPath(good), "\(good)")
        }
    }

    private final class Clock: @unchecked Sendable {
        var seconds: TimeInterval = 1_000
    }

    @Test static func hostValidatesInputsAndRateLimitsWrites() async {
        let clock = Clock()
        let client = FakeItemsClient(items: [
            TeamBoardItem(id: "i1", version: 1, data: .object(["title": .string("Ship iOS Boards")]))
        ])
        let host = TeamBoardHost(teamId: "t1", boardId: "b1", client: client, now: { clock.seconds })

        let listReply = await host.handle(.init(id: 1, op: .list, args: []))
        #expect(listReply["ok"] == .bool(true))
        #expect(listReply["value"]?.arrayValue?.count == 1)

        let missingReply = await host.handle(.init(id: 2, op: .get, args: [.string("nope")]))
        #expect(missingReply["ok"] == .bool(false))
        #expect(missingReply["error"]?["code"] == .string("not_found"))

        let badDataReply = await host.handle(.init(id: 3, op: .create, args: [.string("not-an-object")]))
        #expect(badDataReply["ok"] == .bool(false))
        #expect(badDataReply["error"]?["code"] == .string("invalid_request"))

        let badVersionReply = await host.handle(.init(id: 4, op: .update, args: [.string("i1"), .number(0), .object([:])]))
        #expect(badVersionReply["ok"] == .bool(false))
        #expect(badVersionReply["error"]?["code"] == .string("invalid_request"))

        for idx in 1...TeamBoardSandbox.writesPerMinute {
            let reply = await host.handle(.init(id: 100 + idx, op: .create, args: [.object(["n": .number(Double(idx))])]))
            #expect(reply["ok"] == .bool(true))
        }

        let limited = await host.handle(.init(id: 999, op: .create, args: [.object(["n": .number(61)])]))
        #expect(limited["ok"] == .bool(false))
        #expect(limited["error"]?["code"] == .string("rate_limited"))

        clock.seconds += 61
        let recovered = await host.handle(.init(id: 1000, op: .create, args: [.object(["n": .number(62)])]))
        #expect(recovered["ok"] == .bool(true))
    }
}
