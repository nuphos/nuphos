import Foundation

@main
enum DirectChatChecks {
    static func main() throws {
        let channel = UUID().uuidString.lowercased()
        let face: [String: Any] = ["id": "sample", "name": "測試", "agent": ["avatar": "drawn"]]
        let sample: [String: Any] = ["sessionId": channel, "teamId": "team", "kind": "channel", "isOwner": true,
                                      "readOnly": false, "faces": [face], "agentSessionIds": ["sample"]]
        func decode(_ delta: [String: Any] = [:]) throws -> DirectChat {
            let raw = try JSONSerialization.data(withJSONObject: sample.merging(delta) { _, new in new })
            return try JSONDecoder().decode(DirectChat.self, from: raw)
        }
        func message(_ kind: String, _ sender: String, _ body: String) -> [String: Any] {
            ["id": UUID().uuidString, "metadata": ["sender": ["type": kind, "id": sender]],
             "parts": [["type": "text", "text": body], ["type": "reasoning", "text": "skip"],
                       ["type": "request_user_decision", "text": "skip"]]]
        }
        let row = try decode()
        let live = DirectSelection(row: row, team: "team", account: "self", access: .send)!
        let read = DirectSelection(row: row, team: "team", account: "self", access: .read)!
        let reserve = try decode(["readOnly": true])
        let readOnly = DirectSelection(row: reserve, team: "team", account: "self", access: .send)!
        precondition(readOnly.access == .read && read.selection != live.selection)
        let detail = try decode(["messages": [message("user", "self", "天氣如何？"),
                                              message("agent", "sample", "今天有雨。"),
                                              message("agent", "other", "skip"), message("user", "other", "skip"),
                                              message("system", "notice", "skip")]])
        let shown = try live.transcript(detail, binding: live.selection)
        precondition(shown.map(\.text) == ["天氣如何？", "今天有雨。"] && shown.map(\.mine) == [true, false])
        let projection = try JSONEncoder().encode(shown)
        precondition(!String(decoding: projection, as: UTF8.self).contains("skip"))
        let draft = UUID()
        func request(_ dest: DirectSelection, _ now: DirectChat, _ binding: UUID,
                     _ confirmed: Bool = true, _ text: String = "明天呢？") -> DirectSelection.Body? {
            try? dest.post(now, binding: binding, draft: draft, confirmed: confirmed, text: text)
        }
        let body = request(live, detail, live.selection)!
        let fields = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as! [String: String]
        precondition(fields == ["text": "明天呢？", "id": draft.uuidString.lowercased()])
        precondition(request(live, detail, live.selection) == body)
        precondition(request(live, detail, live.selection, false) == nil)
        precondition(request(live, detail, live.selection, true, "  ") == nil)
        precondition(request(live, detail, live.selection, true, String(repeating: "界", count: 401)) == nil)
        precondition(request(live, detail, read.selection) == nil)
        precondition(request(read, detail, read.selection) == nil)
        precondition(request(live, reserve, live.selection) == nil)
        let unknown = try decode(["readOnly": NSNull()])
        precondition(request(live, unknown, live.selection) == nil)
        let renamed: [String: Any] = ["id": "sample", "name": "另一個名稱", "agent": ["avatar": "drawn"]]
        let renamedChat = try decode(["faces": [renamed]])
        precondition(request(live, renamedChat, live.selection) == nil)
        for change: [String: Any] in [["kind": "task"], ["group": true], ["isOwner": false],
                                      ["archivedAt": "2026"], ["teamId": "wrong"], ["sessionId": "../other"],
                                      ["agentSessionIds": ["sample", "another"]], ["faces": [face, face]],
                                      ["faces": [["id": "someone", "name": "測試"]]], ["faces": []]] {
            let bad = try decode(change)
            precondition(DirectSelection(row: bad, team: "team", account: "self", access: .send) == nil)
            precondition(request(live, bad, live.selection) == nil)
            precondition((try? live.transcript(bad, binding: live.selection)) == nil)
        }
        let switched = try decode(["sessionId": UUID().uuidString])
        precondition(request(live, switched, live.selection) == nil)
        precondition((try? JSONDecoder().decode(LiveQuery.self, from: JSONEncoder().encode(body))) == nil)
        print("PASS private chat only, channel selection, sender and part filtering, read-only, stale binding, explicit send, unchanged retry ID and fixture separation. No I/O.")
    }
}
