import Foundation
#if canImport(WidgetKit)
import WidgetKit
#endif

/// What the Bot widgets show (#5803). The app writes it to the App Group, a push
/// patches the one Bot it is about, and the widget only reads it: the widget never
/// calls the API and never holds a token. No file means signed out.
struct BotWidgetSnapshot: Codable, Equatable {
    /// Most important first: a question waits on the viewer, then a turn runs, then a reply is unread.
    enum State: String, Codable, Comparable {
        case waiting, running, unread, read

        private var rank: Int { [.waiting, .running, .unread, .read].firstIndex(of: self) ?? 3 }
        static func < (lhs: State, rhs: State) -> Bool { lhs.rank < rhs.rank }
    }

    struct Bot: Codable, Equatable, Hashable, Identifiable {
        let teamId: String
        /// The Bots row a tap opens: the Bot's 1:1 chat, or the Bot when it has no chat yet.
        let sessionId: String
        /// The Bot itself, which a push may name instead of its chat.
        let botId: String
        let name: String
        let avatar: String?
        let avatarBackground: String?
        let runtime: String?
        var lastActiveAt: Date
        /// Plain text, first paragraph, at most 280 characters.
        var lastMessage: String?
        var state: State
        /// What the Bot dispatched itself, which a push may name instead of the Bot.
        var threadIds: [String]?

        var id: String { "\(teamId)/\(sessionId)" }
    }

    /// The selected team's Bots, as its Bots page lists them.
    var bots: [Bot]

    static let kinds = ["ai.nuphos.widget.bot", "ai.nuphos.widget.bots"]

    /// Small, Automatic: the Bot that has waited on the viewer longest, else the newest
    /// unread reply. Nil is All caught up; a turn alone waits on nobody.
    var automaticBot: Bot? {
        if let waiting = bots.filter({ $0.state == .waiting }).min(by: { $0.lastActiveAt < $1.lastActiveAt }) { return waiting }
        return bots.filter { $0.state == .unread }.max { $0.lastActiveAt < $1.lastActiveAt }
    }

    /// Medium, Automatic: by state, then newest first.
    var ranked: [Bot] {
        bots.sorted { ($0.state, $1.lastActiveAt) < ($1.state, $0.lastActiveAt) }
    }

    /// All caught up: the most recently active Bots.
    var recent: [Bot] { bots.sorted { $0.lastActiveAt > $1.lastActiveAt } }

    /// Medium: the picked Bots in the order picked, then Automatic fills the rest of three.
    func columns(picked: [String]) -> [Bot] {
        let mine = picked.compactMap { id in bots.first { $0.id == id } }
        return Array((mine + ranked.filter { !mine.contains($0) }).prefix(3))
    }

    // MARK: - Storage

    private static var url: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.ai.nuphos.ios")?
            .appending(path: "widgets/snapshot.json")
    }

    static func load() -> BotWidgetSnapshot? { url.flatMap(load) }

    /// The app listed the selected team's Bots.
    static func write(bots: [Bot]) {
        coordinate(.forMerging) { url in
            guard load(url) != BotWidgetSnapshot(bots: bots) else { return }
            BotWidgetSnapshot(bots: bots).save(url)
        }
    }

    /// A push about a Bot or its chat: its newest post, unread, unless a question still waits on it.
    /// A push about a thread it dispatched only turns the Bot unread, as the app does not show a thread's post on the Bot.
    static func received(sessionId: String, text: String) {
        coordinate(.forMerging) { url in
            guard let snapshot = load(url)?.patched(sessionId: sessionId, text: text) else { return }
            snapshot.save(url)
        }
    }

    /// The snapshot after a push about `sessionId`, or nil when it names no Bot here.
    func patched(sessionId: String, text: String) -> BotWidgetSnapshot? {
        let own = bots.firstIndex { $0.sessionId == sessionId || $0.botId == sessionId }
        guard let index = own ?? bots.firstIndex(where: { $0.threadIds?.contains(sessionId) == true }) else { return nil }
        var snapshot = self
        if own != nil { snapshot.bots[index].lastMessage = Self.plain(text) }
        if snapshot.bots[index].state != .waiting {
            snapshot.bots[index].state = .unread
            if own != nil { snapshot.bots[index].lastActiveAt = .now }
        }
        return snapshot
    }

    /// Signing out leaves nothing behind for the widget.
    static func clear() {
        coordinate(.forDeleting) { try? FileManager.default.removeItem(at: $0) }
        reload()
    }

    /// Markdown reduced to its first paragraph of plain text.
    static func plain(_ markdown: String) -> String {
        let paragraph = markdown.components(separatedBy: "\n\n").first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
        let text = (try? AttributedString(markdown: paragraph, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            .map { String($0.characters) } ?? paragraph
        return String(text.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces).prefix(280))
    }

    /// The app and the notification extension both change the file: one at a time.
    private static func coordinate(_ options: NSFileCoordinator.WritingOptions, _ change: (URL) -> Void) {
        guard let url else { return }
        var error: NSError?
        NSFileCoordinator().coordinate(writingItemAt: url, options: options, error: &error, byAccessor: change)
    }

    private static func load(_ url: URL) -> BotWidgetSnapshot? {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder.snapshot.decode(BotWidgetSnapshot.self, from: $0) }
    }

    private func save(_ url: URL) {
        guard let data = try? JSONEncoder.snapshot.encode(self) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
        Self.reload()
    }

    private static func reload() {
        #if canImport(WidgetKit)
        for kind in kinds { WidgetCenter.shared.reloadTimelines(ofKind: kind) }
        #endif
    }
}

private extension JSONEncoder {
    static var snapshot: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        return encoder
    }
}

private extension JSONDecoder {
    static var snapshot: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return decoder
    }
}
