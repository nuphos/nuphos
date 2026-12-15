import Foundation

@main
enum ProjectionChecks {
    static func main() throws {
        let decoder = JSONDecoder(), encoder = JSONEncoder()
        let payload = #"{"kind":"channel","sessionId":"49552aa6-66a4-4317-aa89-5516c3df2fbb","teamId":"demo","isOwner":true,"faces":[{"name":"範例","id":"bot","agent":{"avatar":"29-amelia-earhart"}}],"messages":[{"id":"a","createdAt":"2026-12-13T15:00:00.000Z","metadata":{"sender":{"type":"agent","id":"bot"}},"parts":[{"type":"data-attachment","text":"HIDDEN"}]},{"id":"b","metadata":{"sender":{"type":"agent","id":"bot"}},"parts":[{"type":"text","text":"你好"},{"type":"data-decision","text":"HIDDEN"}]},{"id":"c","metadata":{"sender":{"type":"agent","id":"bot"}},"parts":[{"type":"new-type","text":"HIDDEN"}]},{"id":"d","metadata":{"sender":{"type":"agent","id":"bot"}},"parts":[{"type":"reasoning","text":"HIDDEN"}]}]}"#
        let chat = try decoder.decode(DirectChat.self, from: Data(payload.utf8))
        let selection = DirectSelection(row: chat, team: "demo", account: "person", access: .read)!
        let posts = try selection.transcript(chat, binding: selection.selection)
        precondition(posts.map(\.hint) == [.attachment, .inbox, .unsupported])
        precondition(posts[0].time != nil && posts[1].text == "你好")
        let wire = String(decoding: try encoder.encode(posts), as: UTF8.self)
        precondition(!wire.contains("HIDDEN"))
        precondition(LiveTarget.bundled.count == 29 && selection.target.avatar == "29-amelia-earhart")
        // Older companions and newer servers may still include tints. Never relay them.
        let tinted = payload.replacingOccurrences(of: #""avatar":"29-amelia-earhart""#,
            with: #""avatar":"29-amelia-earhart","avatarBackground":"peach""#)
        let tintedChat = try decoder.decode(DirectChat.self, from: Data(tinted.utf8))
        let target = DirectSelection(row: tintedChat, team: "demo", account: "person", access: .read)!.target
        var legacy = try JSONSerialization.jsonObject(with: encoder.encode(target)) as! [String:Any]
        precondition(Set(legacy.keys) == ["id", "name", "avatar", "writable"])
        legacy["backgroundRGB"] = 0xF8DCCB
        let old = try decoder.decode(LiveTarget.self, from: JSONSerialization.data(withJSONObject: legacy))
        precondition(old == target && target.avatar == "29-amelia-earhart")
        print("PASS desktop background omitted, portrait retained and old picker payload accepted")
        var row = try JSONSerialization.jsonObject(with: Data(payload.utf8)) as! [String:Any]
        func ref(_ id: String, _ kind: String) -> [String:Any] {
            ["id":id,"metadata":["sender":["type":"agent","id":"bot"]],
             "parts":[["type":"text","text":"已送出題卡"],["type":"entity-ref","kind":kind,"id":"PRIVATE_REQUEST"]]]
        }
        row["messages"] = [ref("one","decision"),ref("two","decision"),ref("three","thread")]
        let projected = try decoder.decode(DirectChat.self, from: JSONSerialization.data(withJSONObject: row))
        let received = try selection.transcript(projected, binding: selection.selection)
        precondition(received.count == 3 && received.map(\.hint) == [nil,nil,.unsupported])
        precondition(received.map(\.requestsChoices) == [true,true,nil])
        let data = try encoder.encode(received)
        precondition(!String(decoding:data,as:UTF8.self).contains("PRIVATE_REQUEST"))
        print("PASS two entity-ref decision posts trigger lookup, no phone-only labels and no request identifiers")
        let long = WristPost(id:"long", mine:false, text:String(repeating:"字", count:5000), hint:.attachment)
        precondition(long.fragments().compactMap(\.hint) == [.attachment] && long.fragments().last?.hint == .attachment)
        print("PASS attachment-only, question, unknown type, hidden reasoning, long message, 29 bundled avatars")
    }
}
