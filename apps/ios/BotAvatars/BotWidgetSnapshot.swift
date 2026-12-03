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

        var id: String { "\(teamId)/\(sessionId)" }
    }

    /// The signed-in account; another account starts a fresh file.
    var account: String
    /// Every team the app has listed since sign-in, each replaced when it is listed again.
    var bots: [Bot]
    var updatedAt: Date

    static let kinds = ["ai.nuphos.widget.bot", "ai.nuphos.widget.bots"]
    static let perTeam = 20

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

    // MARK: - Storage

    private static var url: URL? {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.ai.nuphos.ios")?
            .appending(path: "widgets/snapshot.json")
    }

    /// A turn that the file still says is running an hour later is no longer news.
    static func load(now: Date = .now) -> BotWidgetSnapshot? {
        guard let url, let data = try? Data(contentsOf: url),
              var snapshot = try? JSONDecoder.snapshot.decode(BotWidgetSnapshot.self, from: data) else { return nil }
        if now.timeIntervalSince(snapshot.updatedAt) > 3600 {
            for index in snapshot.bots.indices where snapshot.bots[index].state == .running {
                snapshot.bots[index].state = .read
            }
        }
        return snapshot
    }

    /// The app listed `team`: its Bots replace the ones stored for it.
    static func write(account: String, team: String, bots: [Bot]) {
        let stored = load().flatMap { $0.account == account ? $0 : nil }
        let others = stored?.bots.filter { $0.teamId != team } ?? []
        let mine = Array(bots.sorted { $0.lastActiveAt > $1.lastActiveAt }.prefix(perTeam))
        guard stored == nil || stored?.bots != others + mine else { return }
        BotWidgetSnapshot(account: account, bots: others + mine, updatedAt: .now).save()
    }

    /// A push about a Bot or its chat: its newest post, unread, unless a question still waits.
    static func received(sessionId: String, text: String) {
        guard var snapshot = load(),
              let index = snapshot.bots.firstIndex(where: { $0.sessionId == sessionId || $0.botId == sessionId }) else { return }
        snapshot.bots[index].lastMessage = plain(text)
        snapshot.bots[index].lastActiveAt = .now
        if snapshot.bots[index].state != .waiting { snapshot.bots[index].state = .unread }
        snapshot.updatedAt = .now
        snapshot.save()
    }

    /// Signing out leaves nothing behind for the widget.
    static func clear() {
        guard let url else { return }
        try? FileManager.default.removeItem(at: url)
        reload()
    }

    /// Markdown reduced to its first paragraph of plain text.
    static func plain(_ markdown: String) -> String {
        let paragraph = markdown.components(separatedBy: "\n\n").first { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty } ?? ""
        let text = (try? AttributedString(markdown: paragraph, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            .map { String($0.characters) } ?? paragraph
        return String(text.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces).prefix(280))
    }

    private func save() {
        guard let url = Self.url, let data = try? JSONEncoder.snapshot.encode(self) else { return }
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
