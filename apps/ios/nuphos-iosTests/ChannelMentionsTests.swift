import Foundation
import Testing
@testable import nuphos_ios

struct ChannelMentionsTests {
    private func mention(title: String = "Launch", text: String = "@Ana can you check the date?", sender: String? = "Maya Chen") -> ChannelMention {
        ChannelMention(channelId: "launch", title: title, sender: sender.map { .init(name: $0) }, text: text)
    }

    @Test func listsMentionsButNotInvites() throws {
        let json = """
        {"mentions":[
          {"channelId":"launch","kind":"channel","title":"Launch","messageId":"m1","at":"2026-12-28T07:00:00.000Z","invited":false,
           "sender":{"type":"user","id":"maya","name":"Maya Chen"},"text":"@Ana can you check the date?"},
          {"channelId":"design","kind":"channel","title":"Design","messageId":"invite:1","at":"2026-12-28T06:00:00.000Z","invited":true,
           "sender":{"type":"user","id":"maya","name":"Maya Chen"},"text":""},
          {"channelId":"task","title":"Pricing","messageId":"m2","at":"2026-12-28T05:00:00.000Z","sender":null,"text":"@Ana look"}
        ]}
        """
        let listing = try JSONDecoder().decode(ChannelMentions.Listing.self, from: Data(json.utf8))
        #expect(listing.shown.map(\.channelId) == ["launch", "task"])
        #expect(listing.shown.map(\.messageId) == ["m1", "m2"])
        #expect(listing.shown.map(\.senderName) == ["Maya Chen", "Someone"])
        #expect(listing.shown.map(\.place) == ["Launch", "Pricing"])
        #expect(listing.shown.allSatisfy { $0.sentAt != nil })
    }

    @Test func aPlaceIsNamedOnlyWhenItSaysMoreThanTheSender() {
        #expect(mention(title: "").place == nil)
        #expect(mention(title: "Maya Chen").place == nil)
    }

    @Test func anExcerptStartsNearTheViewersName() throws {
        let short = MentionExcerpt("Morning @Ana,\n\nplease look", viewerName: "Ana")
        #expect(short.text == "Morning @Ana, please look")
        #expect(short.mention.map { String(short.text[$0]) } == "@Ana")

        let long = MentionExcerpt("The rollout finished an hour ago and all the checks are green, so @Ana can you announce it?", viewerName: "Ana")
        #expect(long.text == "…are green, so @Ana can you announce it?")
        #expect(long.mention.map { String(long.text[$0]) } == "@Ana")

        // No spaces to start at, and no emoji cut in half.
        let unspaced = MentionExcerpt(String(repeating: "👩‍💻", count: 50) + "@Ana", viewerName: "Ana")
        #expect(unspaced.text == "…" + String(repeating: "👩‍💻", count: 20) + "@Ana")
        #expect(MentionExcerpt("Everyone, look", viewerName: "Ana").mention == nil)
        #expect(MentionExcerpt("@ all", viewerName: "").mention == nil)
    }

    @Test func anExcerptIsNoLongerThanItsRowShows() throws {
        let line = "Launch " + String(repeating: "x", count: 5_000)
        let excerpt = MentionExcerpt(line, around: try #require(line.range(of: "launch", options: .caseInsensitive)))
        #expect(excerpt.text.count == 306)
        #expect(excerpt.mention.map { String(excerpt.text[$0]) } == "Launch")
    }

    @Test func anExcerptFindsTheViewersWholeNameInAnyCase() {
        func found(_ message: String) -> String? {
            let excerpt = MentionExcerpt(message, viewerName: "Ana")
            return excerpt.mention.map { String(excerpt.text[$0.lowerBound...]) }
        }
        #expect(found("Ask @Anabel first") == nil)
        #expect(found("Ask @Anabel, then @Ana") == "@Ana")
        #expect(found("Hi @ANA, look") == "@ANA, look")
    }

    @Test func anEncryptedTeamsWordsAreNeverShownSealed() {
        let sealed = mention(title: "e2e1.1.c2VhbGVk", text: "e2e1.1.c2VhbGVk")
        #expect(sealed.place == nil)
        #expect(sealed.preview.isEmpty)
    }

    @Test func itsLinkOpensTheConversationInTheApp() {
        let team = "0123456789abcdef01234567"
        #expect(AppLink(mention().link(team: team)) == .session(teamId: team, sessionId: "launch"))
    }
}
