import SwiftUI

/// A chat this Bot is in without its owner, for the owner to read (#5683), as `guest-chats` lists it.
struct BotGuestChat: Decodable, Identifiable {
    struct User: Decodable { let name: String }
    let sessionId: String
    let group: Bool
    let title: String?
    let user: User
    let botToBot: Bool
    let bots: [String]

    var id: String { sessionId }
    /// The Bots when they talk to each other, a group chat's name, else the teammate, as on Desktop.
    var label: String {
        if botToBot { return bots.joined(separator: " & ") }
        if group, let title, !title.isEmpty { return title }
        return user.name
    }
}

struct BotGuestChats: Decodable { let chats: [BotGuestChat] }

private struct GuestChatMessages: Decodable {
    struct Message: Decodable, Identifiable {
        struct Sender: Decodable {
            let type: String
            let id: String
            let name: String
        }
        let index: Int
        let sender: Sender?
        let sentAt: String?
        let text: String
        var id: Int { index }
    }
    let messages: [Message]
}

/// The newest five, the rest behind "Show more".
struct BotGuestChatsCard: View {
    let chats: [BotGuestChat]
    let open: (BotGuestChat) -> Void
    @State private var showsAll = false

    var body: some View {
        SummaryCard("Teammates’ chats") {
            ForEach(showsAll ? chats : Array(chats.prefix(5))) { chat in
                Button { open(chat) } label: {
                    HStack(spacing: 12) {
                        icon(chat).foregroundStyle(Theme.body)
                        Text(chat.label).font(.system(.subheadline, weight: .medium)).foregroundStyle(Theme.heading).lineLimit(1)
                        Spacer(minLength: 8)
                        if chat.group { Text(chat.user.name).font(.caption).foregroundStyle(Theme.body).lineLimit(1) }
                    }
                    .padding(.vertical, 3)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("bot-guest-chat")
            }
            if chats.count > 5 {
                Button(showsAll ? "Show less" : "Show more") { showsAll.toggle() }
            }
        }
    }

    @ViewBuilder private func icon(_ chat: BotGuestChat) -> some View {
        if chat.botToBot {
            Image("home-tab-bots").renderingMode(.template).resizable().scaledToFit().frame(width: 14, height: 14)
        } else {
            LucideIcon(chat.group ? "users" : "message-circle", size: 14)
        }
    }
}

/// One of those chats: who said what, when. There is nothing to write with.
struct BotGuestChatView: View {
    let chat: BotGuestChat
    let botId: String
    let teamId: String
    let token: String
    let close: () -> Void
    let openLink: (URL) -> Void
    @State private var messages: [GuestChatMessages.Message]?
    @State private var failed = false
    @State private var attempt = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    Text("Read-only").font(.caption).foregroundStyle(Theme.body).frame(maxWidth: .infinity)
                    if let messages {
                        if messages.isEmpty { Text("No messages yet").foregroundStyle(Theme.body) }
                        ForEach(messages) { row($0) }
                    } else if failed {
                        Text("Couldn't load this chat").foregroundStyle(Theme.body)
                        Button("Retry") { attempt += 1 }
                    } else {
                        ProgressView().frame(maxWidth: .infinity)
                    }
                }
                .padding(Theme.Space.large)
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .background(Theme.canvas)
            .navigationTitle(chat.label)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(action: close) { LucideIcon("x") }.accessibilityLabel("Close")
                }
            }
            // Other Bots talk on their own, so read again while it is open, as Desktop does.
            .task(id: attempt) {
                failed = false
                while !Task.isCancelled {
                    await load()
                    do { try await Task.sleep(for: .seconds(20)) } catch { return }
                }
            }
        }
    }

    private func load() async {
        do {
            let result: GuestChatMessages = try await WorkspaceAPI.request(
                "agent/conversations/\(botId)/guest-chats/\(chat.sessionId)",
                query: [URLQueryItem(name: "teamId", value: teamId)], token: token)
            messages = result.messages
        } catch {
            if !Task.isCancelled { failed = true }
        }
    }

    /// The Bot whose details these are sits on the right, as the owner's side of the chat.
    private func row(_ message: GuestChatMessages.Message) -> some View {
        let mine = message.sender?.id == botId
        return VStack(alignment: mine ? .trailing : .leading, spacing: 2) {
            HStack(spacing: 6) {
                if let name = message.sender?.name { Text(name).fontWeight(.medium) } else { Text("Unknown") }
                if let sent = message.sentAt.flatMap(NuphosAPI.parseDate) {
                    Text(sent, format: .dateTime.hour().minute())
                }
            }
            .font(.caption)
            .foregroundStyle(Theme.body)
            AssistantMarkdown(text: message.text, theme: mine ? AssistantMarkdown.sentBubbleTheme : AssistantMarkdown.bubbleTheme,
                              keepsLineBreaks: true, onLink: openLink)
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(mine ? Theme.sentBubble : Theme.sunken, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .padding(mine ? .leading : .trailing, 40)
    }
}
