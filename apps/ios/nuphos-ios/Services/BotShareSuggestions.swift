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
        interaction.donate(completion: nil)
    }

    /// On sign-out, so the next account on this device is not offered the last one's Bots.
    static func forgetAll() {
        INInteraction.deleteAll(completion: nil)
    }

    /// The Bot a suggestion is for: a Bot by its own id, as posting donates it, or a
    /// Bot's 1:1 chat, as a notification from it does. Nil for anything else.
    static func botId(for conversation: String?, bots: [AgentConversation], chats: [AgentConversation]) -> String? {
        guard let conversation else { return nil }
        if bots.contains(where: { $0.isBot && $0.sessionId == conversation }) { return conversation }
        return chats.first { $0.sessionId == conversation }?.botId
    }
}
