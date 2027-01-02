import Foundation

/// Finds words in the whole history of one chat, as Desktop's ⌘F does. Its messages are read back from
/// the newest and matched here: the server cannot read an encrypted chat. Nothing read outlives it.
@Observable
final class ChannelSearch: Identifiable {
    nonisolated struct Hit: Identifiable, Sendable {
        let id: String
        let name: String
        let sentAt: Date?
        let excerpt: MentionExcerpt
    }

    private nonisolated struct Line: Sendable {
        let id: String
        let name: String
        let sentAt: Date?
        /// As it reads first, then as written, which has its links' addresses.
        var words: [String]
    }

    /// Newest first.
    private(set) var hits: [Hit] = []
    /// `hits` are from the whole history.
    private(set) var complete = false
    private(set) var failed = false
    /// Some messages did not decrypt here, so they were not searched.
    private(set) var unreadable = false
    /// The index the next page ends before: past any chat's end at first, 0 once all is read.
    private(set) var next = Int(Int32.max)
    /// Everything read, oldest first.
    private var posts: [ChannelPost] = []
    /// What people and Bots said, newest first.
    private var lines: [Line] = []

    private let token: String
    private let teamId: String
    private let channelId: String

    init(token: String, teamId: String, channelId: String) {
        self.token = token
        self.teamId = teamId
        self.channelId = channelId
    }

    /// Reads on to the chat's first message, or until it fails or is cancelled; called again, it goes on from there.
    func read() async {
        failed = false
        while next > 0 {
            do {
                let page = try await NuphosAPI.messagesBefore(next, token: token, teamId: teamId, sessionId: channelId)
                let read = page.messages.compactMap(ChannelPost.init)
                let sealed = Set(read.filter { $0.text.contains(TeamText.unreadable) }.map(\.id))
                let said = read.reversed().filter { !$0.isRecord && !$0.text.isEmpty && !sealed.contains($0.id) }
                let more = await Self.plain(said.map { Line(id: $0.id, name: $0.name, sentAt: $0.sentAt, words: [$0.text]) })
                try Task.checkCancellation()
                posts = read + posts
                lines += more
                unreadable = unreadable || !sealed.isEmpty
                next = page.firstIndex
            } catch {
                if !Task.isCancelled { failed = true }
                return
            }
        }
    }

    func match(_ query: String) async {
        let whole = next == 0
        let found = await Self.hits(of: query, in: lines)
        guard !Task.isCancelled else { return }
        hits = found
        complete = whole
    }

    /// The posts read from a little before `id` on, for the chat to show it among.
    func posts(around id: String) -> [ChannelPost] {
        guard let found = posts.firstIndex(where: { $0.id == id }) else { return [] }
        return Array(posts[max(0, found - 50)...])
    }

    @concurrent private static func plain(_ lines: [Line]) async -> [Line] {
        lines.map { line in
            var line = line
            line.words = ([String(ReasoningText.attributed(line.words[0]).characters)] + line.words)
                .map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
            return line
        }
    }

    @concurrent private static func hits(of query: String, in lines: [Line]) async -> [Hit] {
        guard !query.isEmpty else { return [] }
        return lines.compactMap { line in
            for words in line.words where !Task.isCancelled {
                guard let found = words.range(of: query, options: .caseInsensitive) else { continue }
                return Hit(id: line.id, name: line.name, sentAt: line.sentAt, excerpt: MentionExcerpt(words, around: found))
            }
            return nil
        }
    }
}
