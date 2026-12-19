import Foundation
import UIKit
import Testing
@testable import nuphos_ios

enum SessionMentionTests {
    @Test static func run() {
        startsAtALineStartOrAfterWhitespace()
        replacesTheQueryWithTheLink()
        matchesDeviceLabels()
        filtersListedSessions()
        offersTheChatsOwnAgents()
        picksTheChatsOwnAgentsByName()
        sendsPickedNamesAsLinks()
        showsKnownLinksByName()
        readsMentionsInTheLinkColor()
        print("Session mention passed")
    }

    private static func startsAtALineStartOrAfterWhitespace() {
        #expect(SessionMention.query(in: "@") == "")
        #expect(SessionMention.query(in: "see @dep") == "dep")
        #expect(SessionMention.query(in: "line\n@bo") == "bo")
        #expect(SessionMention.query(in: "mail me at a@b") == nil)
        #expect(SessionMention.query(in: "@deploy done") == nil)
        #expect(SessionMention.query(in: "no mention") == nil)
    }

    private static func replacesTheQueryWithTheLink() {
        let link = "https://nuphos.ai/teams/t1/agent/s1"
        #expect(SessionMention.insert(link, into: "compare with @dep") == "compare with https://nuphos.ai/teams/t1/agent/s1 ")
        #expect(SessionMention.insert("@Ann's Mac", into: "run on @ann") == "run on @Ann's Mac ")
    }

    private static func matchesDeviceLabels() {
        #expect(SessionMention.matches("Ann's MacBook Pro", "macbook"))
        #expect(SessionMention.matches("build-box", ""))
        #expect(!SessionMention.matches("build-box", "mac"))
    }

    /// An `@` filters the sessions listed before it: by title or first message, newest first, five at most.
    private static func filtersListedSessions() {
        let row = { (id: String, title: String, first: String) in
            try! JSONDecoder().decode(AgentConversation.self, from: Data(#"{"sessionId":"\#(id)","title":"\#(title)","firstMessage":"\#(first)"}"#.utf8))
        }
        let rows = [row("a", "Deploy agent", ""), row("b", "", "deploy the docs"), row("c", "Review", "")]
            + (1...6).map { row("x\($0)", "Deploy \($0)", "") }
        #expect(SessionMention.sessions(rows, matching: "DEPLOY").map(\.sessionId) == ["a", "b", "x1", "x2", "x3"])
        #expect(SessionMention.sessions(rows, matching: "review").map(\.sessionId) == ["c"])
        #expect(SessionMention.sessions(rows, matching: "").count == 5)
    }

    /// A chat's `@` offers its own agents first, another member's Bot too, then the viewer's other sessions once each (#6301).
    private static func offersTheChatsOwnAgents() {
        let mine = ["deploy", "notes"].map {
            try! JSONDecoder().decode(AgentConversation.self, from: Data(#"{"sessionId":"\#($0)","title":"\#($0.capitalized)"}"#.utf8))
        }
        let agents = [ChannelAgent(sessionId: "scribe", title: "Pan's Scribe", ownerId: "u2", provider: "codex"),
                      ChannelAgent(sessionId: "deploy", title: "Deploy", ownerId: "u1"),
                      ChannelAgent(sessionId: "one", title: "One", ownerId: "u1")]
        let offered = SessionMention.offered(agents, then: mine, excluding: "one") ?? []
        #expect(offered.map(\.sessionId) == ["scribe", "deploy", "notes"])
        #expect(SessionMention.sessions(offered, matching: "scr").map(\.sessionId) == ["scribe"])
        #expect(offered.first.map { [$0.displayTitle, $0.agentRuntime] } == ["Pan's Scribe", "codex"], "the row reads the agent itself")
        #expect(SessionMention.offered(agents, then: nil, excluding: nil) == nil)
    }

    /// A pick of the chat's own agent is sent as its `@Name`, any other Bot or Task as its link, as desktop (#6301).
    private static func picksTheChatsOwnAgentsByName() {
        let row = { (id: String) in
            try! JSONDecoder().decode(AgentConversation.self, from: Data(#"{"sessionId":"\#(id)","title":"\#(id.capitalized)"}"#.utf8))
        }
        let source = MentionSource(teamId: "t1", chatAgentIds: ["scribe"])
        #expect(SessionMention.link(for: row("scribe"), in: source) == nil)
        #expect(SessionMention.link(for: row("notes"), in: source) == URL(string: "https://nuphos.ai/teams/t1/agent/notes"))
    }

    private static func sendsPickedNamesAsLinks() {
        let link = URL(string: "https://nuphos.ai/teams/t1/agent/s1")!
        let wider = URL(string: "https://nuphos.ai/teams/t1/agent/s2")!
        #expect(SessionMention.expand("ask @Notes and @Notes v2 ", links: ["@Notes": link, "@Notes v2": wider])
            == "ask https://nuphos.ai/teams/t1/agent/s1 and https://nuphos.ai/teams/t1/agent/s2 ")
        #expect(SessionMention.expand("no picks", links: [:]) == "no picks")
    }

    private static func showsKnownLinksByName() {
        let team = "0123456789abcdef01234567"
        let link = "https://nuphos.ai/teams/\(team)/agent/bot-a"
        let titles = ["bot-a": "Sign-in [beta]"]
        #expect(SessionMention.named("Ask \(link) now", title: { titles[$0] })
            == "Ask [@Sign-in \\[beta\\]](\(link)) now")
        #expect(SessionMention.named("\(link)", title: { titles[$0] }) == "[@Sign-in \\[beta\\]](\(link))")
        // Unknown conversations and links already written as markdown keep their text.
        #expect(SessionMention.named("see https://nuphos.ai/teams/\(team)/agent/other", title: { titles[$0] })
            == "see https://nuphos.ai/teams/\(team)/agent/other")
        #expect(SessionMention.named("[here](\(link))", title: { titles[$0] }) == "[here](\(link))")
    }

    /// A mention reads in `Theme.link`: #2F4F7F in light, #7C9CCB in dark. An ordinary link keeps its color.
    private static func readsMentionsInTheLinkColor() {
        let mention = URL(string: "https://nuphos.ai/teams/0123456789abcdef01234567/agent/bot-box")!
        let other = URL(string: "https://example.com/notes")!
        let document = NSMutableAttributedString(string: "@Helper and notes")
        document.addAttribute(.link, value: mention, range: NSRange(location: 0, length: 7))
        document.addAttribute(.link, value: other, range: NSRange(location: 12, length: 5))
        let colored = AssistantMarkdown.mentionsColored(document)
        func hex(_ style: UIUserInterfaceStyle) -> UInt32 {
            var (r, g, b, a) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
            let color = colored.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor
            color?.resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a)
            return UInt32(r * 255 + 0.5) << 16 | UInt32(g * 255 + 0.5) << 8 | UInt32(b * 255 + 0.5)
        }
        #expect(hex(.light) == 0x2F4F7F)
        #expect(hex(.dark) == 0x7C9CCB)
        #expect(colored.attribute(.foregroundColor, at: 12, effectiveRange: nil) == nil)
    }
}
