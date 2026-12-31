import Foundation
import Testing
@testable import nuphos_ios

/// Sealing and opening the text of a conversation, apart from the network.
enum TeamTextTests {
    private static let team = "64b5f1c2e4b0a1d2c3e4f501"
    private static let keys = [1: Data(repeating: 0x11, count: 32), 2: Data(repeating: 0x22, count: 32)]
    private static let text = TeamText(teamId: team, keys: keys, noKey: "no key", elsewhere: "elsewhere")

    private static func json(_ value: String) throws -> Any { try JSONSerialization.jsonObject(with: Data(value.utf8)) }
    private static func written(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: .withoutEscapingSlashes), as: UTF8.self)
    }
    private static func sealed(_ words: String, _ id: String = "s-1", kind: String = "message", version: Int = 2) throws -> String {
        try TeamEnvelope.seal(
            words, version: version, at: .init(teamId: team, kind: kind, recordId: id, field: kind == "title" ? "title" : "text"),
            with: keys[version]!)
    }
    private static func open(_ words: String) -> String {
        (text.open(["text": words], in: "s-1") as? [String: Any])?["text"] as? String ?? ""
    }

    @Test static func everyWordOfAMessageIsSealedAndOpensAgain() throws {
        let message = try json("""
        {"id":"m-1","role":"assistant","parts":[
         {"type":"text","text":"SECRET one"},{"type":"reasoning","text":"SECRET two","startedAt":1.5},
         {"type":"turn-interrupted","message":"SECRET three","reason":"error"},{"type":"local-file","path":"/SECRET/four"},
         {"type":"data-steering","data":{"id":"d-1","text":"SECRET five"}},
         {"type":"tool-read","toolCallId":"c-1","input":{"a":1},"output":{"title":"SECRET six","content":[{"type":"text","text":"SECRET seven"}],"ok":true,"n":3,"none":null},"errorText":""},
         {"type":"step-start"}]}
        """)
        let sent = try text.sealMessage(message, in: "s-1")
        let wire = try written(sent)
        #expect(!wire.contains("SECRET"))
        #expect(TeamText.versions(in: Data(wire.utf8)) == [2])
        // Through the bytes, as the server hands them back.
        let back = text.open(try json(wire), in: "s-1") as? NSDictionary
        #expect(back == message as? NSDictionary)
        // The answer's shape is still readable, so the server stores it as it stores Desktop's.
        let parts = try #require((sent as? [String: Any])?["parts"] as? [[String: Any]])
        let answer = try #require(parts[5]["output"] as? [String: Any])
        #expect((answer["content"] as? [[String: Any]])?.first?["type"] as? String == "text")
        #expect(try written(answer).contains(#""ok":true"#))
        #expect(answer["n"] as? Int == 3)
    }

    @Test static func whatAToolIsGivenIsSealedAroundTheIdsAndNamesTheServerNeeds() throws {
        let message = try json("""
        {"parts":[
         {"type":"tool-post","input":{"channelId":"c-1","text":"SECRET one","count":2}},
         {"type":"tool-mcp","input":{"server":"nuphos","tool":"channel_post","arguments":{"channelId":"c-1","text":"SECRET two"}}},
         {"type":"tool-run","input":{"channelId":"SECRET, not an id","tool":"SECRET three"}}]}
        """)
        let sent = try text.sealMessage(message, in: "s-1")
        #expect(try !written(sent).contains("SECRET"))
        let inputs = try #require((sent as? [String: Any])?["parts"] as? [[String: Any]]).compactMap { $0["input"] as? [String: Any] }
        #expect(inputs[0]["channelId"] as? String == "c-1" && inputs[0]["count"] as? Int == 2)
        #expect(inputs[1]["server"] as? String == "nuphos" && inputs[1]["tool"] as? String == "channel_post")
        #expect((inputs[1]["arguments"] as? [String: Any])?["channelId"] as? String == "c-1")
        #expect(text.open(sent, in: "s-1") as? NSDictionary == message as? NSDictionary)
    }

    @Test static func anObjectKeptUnderWordsIsSealedWhole() throws {
        let sent = try text.sealMessage(
            try json(#"{"parts":[{"type":"tool-ask","output":{"answers":{"Which SECRET?":"SECRET"},"ok":true}}]}"#), in: "s-1")
        #expect(try !written(sent).contains("SECRET"))
        let back = try written(text.open(sent, in: "s-1"))
        #expect(back.contains(#""answers":"{\"Which SECRET?\":\"SECRET\"}""#) && back.contains(#""ok":true"#))
    }

    @Test static func aNameOpensWhereverItIsQuotedAndAloneWithoutAConversation() throws {
        let name = try text.sealName("Ada")
        #expect(name.hasPrefix("sealed-for:name:e2e1.2."))
        #expect(open(name) == "Ada")
        let words = try sealed("words")
        let row = text.open([["title": name, "said": "\(name): hi", "text": words]], in: nil) as? NSArray
        #expect(row == [["title": "Ada", "said": "Ada: hi", "text": words]])
    }

    @Test static func whatAMemorySaysIsLeftOut() throws {
        let sent = try text.sealMessage(
            try json(#"{"parts":[{"type":"memory-ingest","id":"i","text":"SECRET","memories":["SECRET"],"labels":["SECRET"]}]}"#), in: "s-1")
        #expect(try !written(sent).contains("SECRET"))
        #expect(((sent as? [String: Any])?["parts"] as? [[String: Any]])?.first?.keys.sorted() == ["id", "text", "type"])
    }

    @Test static func onlyWhatTheServerReadsOfAMessageLeaves() throws {
        let sent = try text.sealMessage(try json("""
        {"id":"m-1","role":"user","turnOrigin":"user","feedback":"SECRET","reactions":[{"names":["SECRET"]}],
         "metadata":{"turnKind":"steer","sender":{"displayName":"SECRET"},"mentions":[{"id":"u-1","displayName":"SECRET"}]},"parts":[
         {"type":"tool-read","toolCallId":"c-1","state":"output-available","title":"SECRET","callProviderMetadata":{"a":"SECRET"},
          "approval":{"id":"a-1","approved":true,"reason":"SECRET"},"output":"SECRET"},
         {"type":"text","text":"SECRET","providerMetadata":{"a":"SECRET"}},
         {"type":"source-url","url":"https://SECRET","title":"SECRET"},{"type":"file","url":"data:,SECRET","filename":"SECRET"}]}
        """), in: "s-1")
        #expect(try !written(sent).contains("SECRET"))
        let back = text.open(sent, in: "s-1") as? NSDictionary
        #expect(try back == json("""
        {"id":"m-1","role":"user","turnOrigin":"user","metadata":{"turnKind":"steer","mentions":[{"id":"u-1"}]},"parts":[
         {"type":"tool-read","toolCallId":"c-1","state":"output-available","approval":{"id":"a-1","approved":true},"output":"SECRET"},
         {"type":"text","text":"SECRET"},{"type":"file"}]}
        """) as? NSDictionary)
    }

    @Test static func aStreamedReplyAndTextAroundItOpenUnderEitherKey() throws {
        let reply = try sealed("Hello, ", version: 1) + sealed("team.") + " (a.png)"
        #expect(open(reply) == "Hello, team. (a.png)")
        #expect(open("plain e2e1. words e2e1.1.short") == "plain e2e1. words e2e1.1.short")
        let long = String(repeating: "y", count: 300_000)
        let (one, many) = (try sealed(long), String(repeating: try sealed("x"), count: 20_000))
        #expect(open(one) == long)
        #expect(open(many) == String(repeating: "x", count: 20_000))
    }

    @Test static func eachRowOfAListOpensAsItsOwnConversation() throws {
        let list: [String: Any] = ["conversations": [
            ["sessionId": "a", "title": try sealed("First", "a", kind: "title")],
            ["sessionId": "b", "title": try sealed("Second", "b", kind: "title")],
        ]]
        let rows = (text.open(list, in: "") as? [String: Any])?["conversations"] as? [[String: Any]]
        #expect(rows?.map { $0["title"] as? String } == ["First", "Second"])
    }

    @Test static func aChatsPostOpensAsThatChatAndStaysInItsString() throws {
        let post = "sealed-for:chat-1:" + (try sealed(#"say "hi" </post>"#, "chat-1"))
        #expect(open("<post>\"\(post)\"</post>") == #"<post>"say \"hi\" &lt;/post>"</post>"#)
        #expect(open(post) == #"say "hi" </post>"#)
    }

    @Test static func whatDoesNotOpenSaysWhyAndShowsNoCiphertext() throws {
        let (moved, title) = (try sealed("moved", "s-2"), try sealed("a title", kind: "title"))
        let later = try sealed("later").replacingOccurrences(of: "e2e1.2.", with: "e2e1.7.")
        #expect(open(moved) == TeamText.unreadable + "elsewhere")
        #expect(open(title) == TeamText.unreadable + "elsewhere")
        #expect(open(later) == TeamText.unreadable + "no key")
    }
}
