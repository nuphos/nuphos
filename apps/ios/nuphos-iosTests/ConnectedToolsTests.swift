import Foundation
import Testing
@testable import nuphos_ios

struct ConnectedToolsTests {
    private let now = ISO8601DateFormatter().date(from: "2026-10-26T12:00:00Z")!

    private func tool(
        _ id: String, name: String? = "Claude Code", host: String? = nil, local: Bool = true,
        connectedAt: String? = "2026-10-20T10:00:00.000Z", lastUsedAt: String = "2026-10-26T09:00:00.000Z"
    ) -> ConnectedTool {
        ConnectedTool(id: id, name: name, host: host, local: local, connectedAt: connectedAt, lastUsedAt: lastUsedAt)
    }

    @Test func sortsTheMostRecentlyUsedFirst() {
        let rows = ConnectedTools.rows([
            tool("old", lastUsedAt: "2026-10-01T09:00:00.000Z"),
            tool("new", lastUsedAt: "2026-10-26T09:00:00.000Z"),
        ], now: now)
        #expect(rows.map(\.id) == ["new", "old"])
        #expect(rows[0].lastUsed == "3 hours ago")
    }

    @Test func saysWhereAToolIsAndNamesOneThatGaveNoName() {
        let rows = ConnectedTools.rows([
            tool("a", lastUsedAt: "2026-10-26T09:00:00.000Z"),
            tool("b", name: "  ", host: "example.com", local: false, lastUsedAt: "2026-10-25T09:00:00.000Z"),
            tool("c", name: nil, local: false, connectedAt: nil, lastUsedAt: "2026-10-24T09:00:00.000Z"),
        ], now: now)
        #expect(rows.map(\.place) == ["Runs on a computer", "example.com", nil])
        #expect(rows.map(\.name) == ["Claude Code", "Unnamed tool", "Unnamed tool"])
        #expect(ConnectedTools.activity(rows[2])[0] == "Connection date unknown")
        #expect(ConnectedTools.disconnectMessage(rows[2]).hasPrefix("Last used 2 days ago."))
    }

    @Test func addsTheYearOnlyForAnotherYear() {
        let rows = ConnectedTools.rows([
            tool("this", lastUsedAt: "2026-10-26T09:00:00.000Z"),
            tool("last", connectedAt: "2025-10-20T10:00:00.000Z", lastUsedAt: "2026-10-25T09:00:00.000Z"),
        ], now: now)
        #expect(rows[0].connected == "Oct 20")
        #expect(rows[1].connected == "Oct 20, 2025")
    }

    @Test func tellsApartToolsWithTheSameName() {
        // The same day: the time is added.
        let sameDay = ConnectedTools.rows([
            tool("a", connectedAt: "2026-10-20T10:00:00.000Z"),
            tool("b", connectedAt: "2026-10-20T11:30:00.000Z"),
        ], now: now)
        #expect(sameDay[0].connected != sameDay[1].connected)
        #expect(sameDay.allSatisfy { $0.connected?.contains(":") == true })
        #expect(sameDay[0].lastUsed == "3 hours ago")

        // Still the same: the exact time each was last used.
        let same = ConnectedTools.rows([
            tool("a", connectedAt: nil, lastUsedAt: "2026-10-26T09:00:00.000Z"),
            tool("b", connectedAt: nil, lastUsedAt: "2026-10-26T08:50:00.000Z"),
        ], now: now)
        #expect(same[0].lastUsed != same[1].lastUsed)

        // Another day needs neither.
        let days = ConnectedTools.rows([
            tool("a", connectedAt: "2026-10-20T10:00:00.000Z"),
            tool("b", connectedAt: "2026-10-22T10:00:00.000Z"),
        ], now: now)
        #expect(days.allSatisfy { $0.connected?.contains(":") == false })
    }

    @Test func decodesTheBackendList() throws {
        struct Envelope: Decodable { let connections: [ConnectedTool] }
        let json = """
        {"connections":[{"id":"1","name":null,"local":false,"host":null,"connectedAt":null,"lastUsedAt":"2026-10-26T09:00:00.000Z"}]}
        """
        let decoded = try JSONDecoder().decode(Envelope.self, from: Data(json.utf8))
        #expect(ConnectedTools.rows(decoded.connections, now: now)[0].name == "Unnamed tool")
    }
}
