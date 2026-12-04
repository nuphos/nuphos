import Foundation
import Intents

/// The Bots the system share sheet suggests (#5732). A post in a Bot's 1:1 chat tells
/// iOS the viewer messages that Bot, and the share extension opens on the Bot it is handed.
enum BotShareSuggestions {
    /// The outgoing message iOS learns from: to the Bot, in a conversation that is the Bot.
    static func intent(botId: String, name: String, image: Data?) -> INSendMessageIntent {
        let bot = INPerson(
            personHandle: INPersonHandle(value: botId, type: .unknown), nameComponents: nil, displayName: name,
            image: image.map { INImage(imageData: $0) }, contactIdentifier: nil, customIdentifier: botId)
        return INSendMessageIntent(
            recipients: [bot], outgoingMessageType: .outgoingMessageText, content: nil, speakableGroupName: nil,
            conversationIdentifier: botId, serviceName: nil, sender: nil, attachments: nil)
    }

    /// Only for the sign-in the share extension would post with: a post that lands after a
    /// sign-out or an account switch, which revoke it before `forgetAll`, suggests nothing.
    static func donate(botId: String, name: String, provider: String?, token: String) {
        guard (try? SharedShareSession.read())?.token == token else { return }
        #if canImport(UIKit)
        let image = BotAvatars.notificationPNG(
            avatar: BotFaces.shared.face(for: botId), provider: provider, background: BotFaces.shared.background(for: botId))
        #else
        let image: Data? = nil
        #endif
        let interaction = INInteraction(intent: intent(botId: botId, name: name, image: image), response: nil)
        interaction.direction = .outgoing
        // Grouped by Bot, so a listing that no longer has it can forget it (#5840).
        interaction.groupIdentifier = botId
        remember(botId)
        interaction.donate(completion: nil)
    }

    /// The app group the app and its share extension, which both post, keep the suggested Bots in.
    nonisolated(unsafe) static var defaults = UserDefaults(suiteName: "group.ai.nuphos.ios") ?? .standard
    /// Removes the suggestions of these Bots. A seam for the tests.
    nonisolated(unsafe) static var delete: ([String]) -> Void = { ids in
        for id in ids { INInteraction.delete(with: id, completion: nil) }
    }
    private static let suggestedKey = "botShareSuggestions.suggested"

    /// The Bots this device suggests: iOS cannot list what was donated, so they are kept here.
    static var suggested: Set<String> { Set(defaults.stringArray(forKey: suggestedKey) ?? []) }

    static func remember(_ botId: String) {
        defaults.set(suggested.union([botId]).sorted(), forKey: suggestedKey)
    }

    /// Keeps only the suggestions of `botIds`, the selected workspace's Bots as just listed:
    /// a Bot that was deleted or archived, or one from another workspace, stops being suggested (#5840).
    static func reconcile(keeping botIds: Set<String>) {
        let gone = suggested.subtracting(botIds)
        guard !gone.isEmpty else { return }
        delete(gone.sorted())
        defaults.set(suggested.intersection(botIds).sorted(), forKey: suggestedKey)
    }

    /// On sign-out, so the next account on this device is not offered the last one's Bots.
    static func forgetAll() {
        defaults.removeObject(forKey: suggestedKey)
        INInteraction.deleteAll(completion: nil)
    }

    /// The Bot a share opens on. A suggestion opens its own Bot, or none when that Bot is no
    /// longer listed, so the viewer picks rather than the share going to another Bot (#5840).
    /// Without a suggestion it stays on `current`, or opens the first of `bots`.
    static func destination(
        for suggestion: String?, current: String?, bots: [AgentConversation], chats: [AgentConversation]
    ) -> String? {
        if suggestion != nil {
            let id = botId(for: suggestion, bots: bots, chats: chats)
            return bots.contains { $0.isBot && $0.sessionId == id } ? id : current
        }
        return current ?? bots.first?.sessionId
    }

    /// The Bot a suggestion is for: a Bot by its own id, as posting donates it, or a
    /// Bot's 1:1 chat, as a notification from it does. Nil for anything else.
    static func botId(for conversation: String?, bots: [AgentConversation], chats: [AgentConversation]) -> String? {
        guard let conversation else { return nil }
        if bots.contains(where: { $0.isBot && $0.sessionId == conversation }) { return conversation }
        return chats.first { $0.sessionId == conversation }?.botId
    }
}
