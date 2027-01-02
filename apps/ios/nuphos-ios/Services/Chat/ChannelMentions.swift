import Foundation
import Observation

/// A chat or shared Bot or Task where someone @mentioned the viewer, as `GET /agent/channels/mentions` lists it.
nonisolated struct ChannelMention: Decodable, Equatable, Identifiable {
    struct Sender: Decodable, Equatable {
        let name: String
        /// `agent` for a Bot or a Task.
        var type: String?
        var id: String?
    }

    let channelId: String
    var kind: String?
    let title: String
    /// The message that mentions the viewer: a tap opens the conversation there.
    var messageId: String?
    /// When it was sent, ISO 8601.
    var at: String?
    /// Someone added the viewer there: announced with a notification, never listed.
    var invited: Bool?
    let sender: Sender?
    let text: String

    /// The server keeps one per conversation.
    var id: String { channelId }

    var senderName: String {
        sender.map(\.name).flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "Someone")
    }

    /// The conversation's name; nil when it has none, or it is a Bot's own chat, named after the Bot.
    var place: String? {
        let place = Self.readable(title)
        return place.isEmpty || place == sender?.name ? nil : place
    }

    var sentAt: Date? { at.flatMap(NuphosAPI.parseDate) }

    var preview: String { Self.readable(text) }

    /// An encrypted team's words arrive sealed; they are left out rather than shown sealed.
    private static func readable(_ words: String) -> String { TeamEnvelope.isEnvelope(words) ? "" : words }

    func link(team: String) -> URL {
        URL(string: "https://nuphos.ai/teams/\(team)/agent/\(channelId)")!
    }
}

/// What a row shows of a message that mentions the viewer, or that a search found: a long one starts
/// near the viewer's name, or the words found.
nonisolated struct MentionExcerpt: Equatable {
    /// A name this far in may fall outside the row's two lines.
    private static let near = 40
    /// What is kept before the name.
    private static let lead = 20
    /// More than two lines hold.
    private static let longest = 300

    let text: String
    /// The viewer's name in `text`, as the message mentions it, or the words found.
    let mention: Range<String.Index>?

    init(_ message: String, viewerName: String) {
        let line = message.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        self.init(line, around: Self.mention(of: viewerName, in: line))
    }

    init(_ line: String, around found: Range<String.Index>?) {
        guard let found else {
            (text, mention) = (line, nil)
            return
        }
        var start = line.startIndex
        if line.distance(from: start, to: found.lowerBound) > Self.near {
            start = line.index(found.lowerBound, offsetBy: -Self.lead)
            // From a word's start, where the language has spaces.
            if let space = line[start..<line.index(before: found.lowerBound)].firstIndex(of: " ") { start = line.index(after: space) }
        }
        let before = (start > line.startIndex ? "…" : "") + line[start..<found.lowerBound]
        let shown = before + line[found]
        text = shown + line[found.upperBound...].prefix(Self.longest)
        mention = text.index(text.startIndex, offsetBy: before.count)..<text.index(text.startIndex, offsetBy: shown.count)
    }

    /// Found in any case, as on Desktop. "@Jordan" is not the mention in "@Jordana".
    private static func mention(of name: String, in words: String) -> Range<String.Index>? {
        guard !name.isEmpty else { return nil }
        var rest = words.startIndex..<words.endIndex
        while let found = words.range(of: "@\(name)", options: .caseInsensitive, range: rest) {
            guard let next = words[found.upperBound...].first, next.isLetter || next.isNumber || next == "_" else { return found }
            rest = found.upperBound..<words.endIndex
        }
        return nil
    }
}

/// The Inbox's Mentions, as on Desktop. The server drops one once the viewer posts there or, in a
/// chat, reads it.
@Observable
final class ChannelMentions {
    let teamId: String
    private(set) var list: [ChannelMention] = []
    /// A first read has ended, even if it failed: until then an empty list may not be the whole answer.
    private(set) var tried = false
    private let token: String

    init(token: String, teamId: String) {
        self.token = token
        self.teamId = teamId
    }

    struct Listing: Decodable {
        let mentions: [ChannelMention]
        var shown: [ChannelMention] { mentions.filter { $0.invited != true } }
    }

    func refresh() async {
        defer { if !Task.isCancelled { tried = true } }
        // Kept as they were after a failed read; a backend without the route lists none.
        guard let listing: Listing = try? await WorkspaceAPI.request(
            "agent/channels/mentions", query: [URLQueryItem(name: "teamId", value: teamId)], token: token) else { return }
        list = listing.shown
    }
}
