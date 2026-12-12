import Foundation
import Observation

/// One emoji on a message and everyone who reacted with it, in the order the
/// server keeps them (#5471). A reaction is only shown: it is not a message,
/// wakes no agent and approves nothing, and it is not the 👍/👎 rating.
struct MessageReaction: Codable, Equatable, Hashable, Sendable {
    struct Reactor: Codable, Equatable, Hashable, Sendable {
        /// `user` or `agent`.
        let type: String
        let id: String
        let name: String

        init(type: String, id: String, name: String) {
            self.type = type
            self.id = id
            self.name = name
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            type = try c.decode(String.self, forKey: .type)
            id = try c.decode(String.self, forKey: .id)
            name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        }

        func isSame(as other: Reactor) -> Bool { type == other.type && id == other.id }
    }

    let emoji: String
    var by: [Reactor]

    /// Keep valid reactors in server order. A broken group never hides its neighbors.
    static func read(_ group: JSONValue) -> MessageReaction? {
        guard let emoji = group["emoji"]?.stringValue, !emoji.isEmpty,
              let people = group["by"]?.arrayValue else { return nil }
        let reactors = people.compactMap { person -> Reactor? in
            guard let type = person["type"]?.stringValue, type == "user" || type == "agent",
                  let id = person["id"]?.stringValue, !id.isEmpty else { return nil }
            return Reactor(type: type, id: id, name: person["name"]?.stringValue ?? "")
        }
        return reactors.isEmpty ? nil : MessageReaction(emoji: emoji, by: reactors)
    }

    /// Whether `viewer` is among those who reacted with this emoji.
    func includes(_ viewer: Reactor?) -> Bool {
        guard let viewer else { return false }
        return by.contains { $0.isSame(as: viewer) }
    }

    /// "You and Mei Tan reacted with 👀": the viewer is named "You".
    func label(viewer: Reactor?) -> String {
        let names = by.map { viewer.map($0.isSame) == true ? String(localized: "You") : $0.name }
        let list = names.formatted(.list(type: .and))
        return String(localized: "\(list) reacted with \(emoji)")
    }

    /// The reactions with the viewer's own added or removed, in the order the server keeps them.
    static func with(_ reactions: [MessageReaction], emoji: String, viewer: Reactor, add: Bool) -> [MessageReaction] {
        var next = reactions.compactMap { group -> MessageReaction? in
            guard group.emoji == emoji else { return group }
            var changed = group
            changed.by = group.by.filter { !$0.isSame(as: viewer) } + (add ? [viewer] : [])
            return changed.by.isEmpty ? nil : changed
        }
        if add, !next.contains(where: { $0.emoji == emoji }) { next.append(MessageReaction(emoji: emoji, by: [viewer])) }
        return next
    }
}

/// The reactions a conversation or chat shows: the server's, or the viewer's
/// own change while the server catches up. A change shows at once and is taken
/// back, with a word over the chat, if saving it fails — as Desktop's reactionStore.
@Observable
final class MessageReactions {
    /// Adds (`true`) or removes the viewer's emoji on a message.
    typealias Save = (_ messageId: String, _ emoji: String, _ add: Bool) async throws -> Void

    /// Who reacts here; nil where the viewer may only look (the backend agrees).
    var viewer: MessageReaction.Reactor?
    /// Set when a change could not be saved; the view clears it.
    var failure: String?

    private struct Pending: Equatable {
        /// The server's reactions the change was made over.
        let base: [MessageReaction]
        let value: [MessageReaction]
    }
    private var pending: [String: Pending] = [:]
    private var inFlight: [String: Int] = [:]
    private let save: Save

    init(save: @escaping Save) {
        self.save = save
    }

    /// `PUT` or `DELETE …/messages/:messageId/reactions/:emoji` in a conversation or chat.
    convenience init(token: String, teamId: String, sessionId: String) {
        self.init { messageId, emoji, add in
            try await AgentChatAPI.react(token: token, teamId: teamId, sessionId: sessionId,
                                         messageId: messageId, emoji: emoji, add: add)
        }
    }

    func shown(_ messageId: String, server: [MessageReaction]) -> [MessageReaction] {
        guard let mine = pending[messageId] else { return server }
        // A new copy of the message from the server already holds the change,
        // unless it was read before the change was saved.
        if mine.base != server, inFlight[messageId, default: 0] == 0 { return server }
        return mine.value
    }

    /// Adds or takes back the viewer's emoji: shown at once, saved, and taken back if saving fails.
    func set(_ emoji: String, on messageId: String, server: [MessageReaction], add: Bool) async {
        guard let viewer else { return }
        let before = pending[messageId]
        let current = shown(messageId, server: server)
        pending[messageId] = Pending(base: server, value: MessageReaction.with(current, emoji: emoji, viewer: viewer, add: add))
        inFlight[messageId, default: 0] += 1
        do {
            try await save(messageId, emoji, add)
        } catch {
            pending[messageId] = before
            failure = String(localized: "Could not save reaction")
        }
        let left = inFlight[messageId, default: 1] - 1
        inFlight[messageId] = left > 0 ? left : nil
    }

    /// The tap on a chip: takes the viewer's reaction back, or adds theirs to it.
    func toggle(_ group: MessageReaction, on messageId: String, server: [MessageReaction]) async {
        await set(group.emoji, on: messageId, server: server, add: !group.includes(viewer))
    }

    /// An emoji picked for a message. Picking one the viewer already gave keeps it: the chip takes it back.
    func pick(_ emoji: String, on messageId: String, server: [MessageReaction]) async {
        RecentReactions.remember(emoji)
        if shown(messageId, server: server).first(where: { $0.emoji == emoji })?.includes(viewer) == true { return }
        await set(emoji, on: messageId, server: server, add: true)
    }
}

/// The emoji the viewer reacted with lately, newest first, on this device.
enum RecentReactions {
    static let key = "nuphos.recentReactions"
    static let max = 8
    static let defaults = ["👍", "❤️", "😂", "🎉", "👀", "✅"]

    static func list(_ store: UserDefaults = .standard) -> [String] {
        guard let saved = store.stringArray(forKey: key) else { return defaults }
        return Array(saved.prefix(max))
    }

    static func remember(_ emoji: String, in store: UserDefaults = .standard) {
        let next = [emoji] + list(store).filter { $0 != emoji }
        store.set(Array(next.prefix(max)), forKey: key)
    }
}

extension Character {
    /// Whether this is an emoji someone picked, not a digit, `#` or `*`, which are emoji only with a selector.
    var isPickedEmoji: Bool {
        guard let first = unicodeScalars.first else { return false }
        return first.properties.isEmojiPresentation || (first.properties.isEmoji && unicodeScalars.count > 1)
    }
}
