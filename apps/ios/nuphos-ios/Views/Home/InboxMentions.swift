import SwiftUI

/// The messages that @mention the viewer, above the Inbox's questions: the newest three, then the
/// rest in place. A tap opens the conversation at the message; the server drops a mention by itself.
struct InboxMentions: View {
    let mentions: [ChannelMention]
    let teamId: String
    let viewerName: String
    @State private var expanded = false

    private static let newest = 3
    private static let avatar: CGFloat = 36

    var body: some View {
        let shown = expanded ? mentions : Array(mentions.prefix(Self.newest))
        let more = mentions.count - shown.count
        Section {
            ForEach(shown) { mention in
                Button { open(mention) } label: { row(mention) }
                    .modifier(MentionCell(first: mention.id == shown.first?.id, last: more == 0 && mention.id == shown.last?.id,
                                          divider: 14 + Self.avatar + InboxPage.rowGap))
                    .accessibilityIdentifier("inbox.mention")
            }
            if more > 0 {
                Button { expanded = true } label: {
                    HStack(spacing: 4) {
                        Text("Show \(more) more").font(.system(size: 15))
                        LucideIcon("chevron-down").font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(Theme.body)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .contentShape(Rectangle())
                }
                .modifier(MentionCell(first: false, last: true, divider: 14))
                .accessibilityIdentifier("inbox.mentions.more")
            }
        } header: {
            InboxPage.sectionTitle(Text("Mentioned you") + Text(verbatim: " \(mentions.count)").foregroundStyle(Theme.faint))
        }
    }

    private func open(_ mention: ChannelMention) {
        if let message = mention.messageId, !message.isEmpty { ChannelPostJump.shared.pending[mention.channelId] = message }
        PushNotifications.shared.open(mention.link(team: teamId))
    }

    private func row(_ mention: ChannelMention) -> some View {
        InboxRowLayout {
            ChatIcon(faces: [ChatFace(id: mention.sender?.id ?? "", name: mention.senderName, avatarURL: nil,
                                      agent: mention.sender?.type == "agent" ? .init(avatar: nil, provider: nil) : nil)],
                     title: mention.senderName, size: Self.avatar)
        } lines: {
            HStack(spacing: 6) {
                Text(mention.senderName).inboxTitle(lines: 1).frame(maxWidth: .infinity, alignment: .leading)
                if let sentAt = mention.sentAt { Text(ChatTime.label(for: sentAt)).inboxDetail(lines: 1).layoutPriority(1) }
            }
            if let place = mention.place { Text("in \(place)").inboxDetail(lines: 1) }
            // Without its Markdown's marks, as on Desktop.
            let excerpt = MentionExcerpt(String(ReasoningText.attributed(mention.preview).characters), viewerName: viewerName)
            // A button centers the lines of its label.
            if !excerpt.text.isEmpty { Text(Self.emphasized(excerpt)).inboxDetail().multilineTextAlignment(.leading) }
        } trailing: {
            EmptyView()
        }
    }

    private static func emphasized(_ excerpt: MentionExcerpt) -> AttributedString {
        var text = AttributedString(excerpt.text)
        if let mention = excerpt.mention, let range = Range(mention, in: text) {
            text[range].foregroundColor = Theme.heading
        }
        return text
    }
}

/// A row of the mentions' card, laid out as the Inbox's other rows are.
private struct MentionCell: ViewModifier {
    let first: Bool
    let last: Bool
    let divider: CGFloat

    func body(content: Content) -> some View {
        content
            .buttonStyle(.borderless)
            .listRowInsets(EdgeInsets(top: 0, leading: InboxPage.margin + 14, bottom: 0, trailing: InboxPage.margin + 14))
            .listRowBackground(InboxRowBackground(first: first, last: last, selected: false, divider: divider))
            .listRowSeparator(.hidden)
            .selectionDisabled()
    }
}
