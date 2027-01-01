import SwiftUI

/// A compact Task row with a trailing state indicator.
struct ConversationRow<Accessory: View>: View {
    let conversation: AgentConversation
    /// Threads a folded parent hides; the row shows the most pressing of their states.
    var hidden: [AgentConversation] = []
    var depth = 0
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The thread count and disclosure control.
    @ViewBuilder var accessory: Accessory
    @Environment(AgentStore.self) private var store
    private var observations: RuntimeObservations { store.observations }
    private var team: String { conversation.teamId ?? store.selectedTeam?.id ?? "" }
    private var observation: RuntimeObservation? { observations.value(team: team, session: conversation.sessionId) }
    private var indicator: ConversationIndicator { indicator(for: conversation) }
    private var shownIndicator: ConversationIndicator {
        ([conversation] + hidden).map(indicator(for:)).max { $0.urgency < $1.urgency } ?? .none
    }

    private func indicator(for row: AgentConversation) -> ConversationIndicator { store.indicator(for: row, team: team) }

    var body: some View {
        HStack(spacing: 10) {
            RuntimeMark(runtime: conversation.agentRuntime, size: ListRowMetrics.taskMark)
                .frame(width: ListRowMetrics.taskMark, height: ListRowMetrics.taskMark)
                .opacity(conversation.owner?.deactivated == true ? 0.5 : 1)
            title
            state
                .fixedSize()
            accessory.fixedSize()
        }
        .padding(.leading, ListRowMetrics.taskInset + CGFloat(depth) * ThreadTree.indent)
        .padding(.vertical, 2)
        .frame(minHeight: ListRowMetrics.taskHeight)
        .contentShape(Rectangle())
    }

    private var title: some View {
        Text(conversation.displayTitle)
            .font(.callout.weight(.medium))
            .foregroundStyle(Theme.heading)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityValue(meta)
    }

    @ViewBuilder private var state: some View {
        switch shownIndicator {
        case .waiting:
            Image("lucide-circle-help")
                .resizable()
                .frame(width: 15, height: 15)
                .foregroundStyle(Theme.heading)
                .accessibilityLabel("Needs your input")
        case .turn:
            ProgressView()
                .controlSize(.mini)
                .tint(Theme.heading)
                .accessibilityLabel("Running")
        case .background:
            Image("lucide-circle-dashed")
                .resizable()
                .frame(width: 13, height: 13)
                .foregroundStyle(Theme.muted)
                .accessibilityLabel("Background task running")
        case .unread:
            Circle().fill(Theme.unread)
                .frame(width: 7, height: 7)
                .accessibilityLabel("Unread reply")
        case .none:
            if conversation.isNativeRuntime, observation?.unavailable != false {
                LucideIcon("circle-alert")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .accessibilityLabel("Runtime status unavailable")
            } else if observation?.paused == true {
                LucideIcon("circle-alert")
                    .font(.footnote)
                    .foregroundStyle(Theme.muted)
                    .accessibilityLabel(observation?.status ?? String(localized: "Automatic continuation paused"))
            }
        }
    }

    private var meta: String {
        var parts: [String] = []
        if indicator == .waiting {
            parts.append(String(localized: "Needs your input"))
        } else if [.turn, .background].contains(indicator) || observation?.paused == true {
            parts.append(observation?.status ?? String(localized: "Working…"))
        }
        if let origin = conversation.activitySource?.origin, origin != "nuphos", origin != "unknown" {
            parts.append(origin.capitalized)
        }
        parts.append(RuntimeInstance.Provider.detail(conversation.agentRuntime, instance: conversation.runtimeLabel))
        return parts.joined(separator: " · ")
    }
}

extension ConversationRow where Accessory == EmptyView {
    init(conversation: AgentConversation, hidden: [AgentConversation] = []) {
        self.init(conversation: conversation, hidden: hidden) { EmptyView() }
    }
}

/// Bot rows reserve a leading state gutter. At accessibility sizes the
/// name gets the full text width and the time moves below it alongside the avatar.
struct ListRow<Gutter: View, Avatar: View, Detail: View, Accessory: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize

    let title: String
    let time: Date
    var depth = 0
    /// A spinner in place of the chevron while the row's chat is made.
    var busy = false
    @ViewBuilder var gutter: Gutter
    @ViewBuilder var avatar: Avatar
    @ViewBuilder var detail: Detail
    @ViewBuilder var accessory: Accessory

    var body: some View {
        HStack(spacing: 0) {
            // Held open when empty, so a state never moves the row.
            Color.clear.frame(width: ListRowMetrics.gutter).overlay { gutter }
            Group {
                if typeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 4) {
                        name
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 8) {
                                portrait
                                timestamp
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                portrait
                                timestamp
                            }
                        }
                        summary
                    }
                } else {
                    HStack(spacing: 13) {
                        // The text determines the height of a compact row.
                        Color.clear.frame(width: ListRowMetrics.avatar).overlay { portrait }
                        VStack(alignment: .leading, spacing: 1.5) {
                            HStack(alignment: .firstTextBaseline, spacing: 0) {
                                name
                                Spacer(minLength: 8)
                                timestamp
                            }
                            summary
                        }
                    }
                }
            }
            .padding(.leading, CGFloat(depth) * ThreadTree.indent)
        }
        .padding(.top, 12)
        .padding(.bottom, 14.5)
        .contentShape(Rectangle())
    }

    private var portrait: some View {
        avatar.frame(width: ListRowMetrics.avatar, height: ListRowMetrics.avatar)
    }

    private var summary: some View {
        HStack(spacing: 8) {
            detail
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            // Drawn at its size, but never taller than the line it ends.
            accessory.frame(maxHeight: 18)
        }
    }

    private var name: some View {
        Text(title)
            .font(.headline)
            .foregroundStyle(Theme.heading)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            .fixedSize(horizontal: false, vertical: typeSize.isAccessibilitySize)
    }

    private var timestamp: some View {
        HStack(alignment: .firstTextBaseline, spacing: 11.2) {
            Text(HistoryTime.stamp(time))
                .font(.footnote.monospacedDigit())
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            if busy {
                ProgressView().controlSize(.mini)
                    .font(.footnote.weight(.semibold))
                    .accessibilityHidden(true)
            }
        }
        .foregroundStyle(Theme.stamp)
        .fixedSize(horizontal: false, vertical: typeSize.isAccessibilitySize)
    }
}

enum ListRowMetrics {
    static let taskInset: CGFloat = 16
    static let taskMark: CGFloat = 18
    static let taskHeight: CGFloat = 56
    static let avatar: CGFloat = 45
    /// The state's column, before the avatar.
    static let gutter: CGFloat = 26
    static let dotSize: CGFloat = 10.7

    /// A state in the gutter: unread, waiting, or a background task. Always plain
    /// ink; a Bot list carries no red, and the label names the state.
    static func dot() -> some View {
        Circle().fill(Theme.unread).frame(width: dotSize, height: dotSize)
    }
}

/// Which agent answers in a conversation, as the desktop sidebar's
/// `RuntimeChatIcon` shows it: the provider's mark for a runtime, a message
/// glyph for the built-in agent. An unknown provider leaves the space empty.
struct RuntimeMark: View {
    let runtime: String?
    var size: CGFloat = 14

    var body: some View {
        Group {
            if runtime == "nuphos" {
                LucideIcon("message-circle").font(.system(size: size))
                    .frame(width: size, height: size)
            } else {
                BrandLogo(name: RuntimeInstance.Provider.logo(runtime), size: size)
            }
        }
        .foregroundStyle(Theme.muted)
        .accessibilityHidden(true)
    }
}

/// Avatar for a conversation owner, which is a lighter record than
/// `NuphosUser`.
struct OwnerAvatar: View {
    let owner: AgentConversation.Owner?
    var size: CGFloat = 28

    var body: some View {
        AvatarView(
            user: NuphosUser(
                id: owner?.id ?? "",
                email: owner?.email ?? "",
                name: owner?.name ?? "",
                username: "",
                avatarURL: owner?.avatarURL ?? ""
            ),
            size: size
        )
    }
}

#Preview {
    List {
        ConversationRow(conversation: AgentConversation(
            sessionId: "1", title: "Check the staging cluster", messageCount: 14,
            createdAt: .now.addingTimeInterval(-86400 * 3), lastActiveAt: .now.addingTimeInterval(-3600 * 5),
            owner: .init(id: "u", name: "Bruce Wayne", email: "bruce@example.com", avatarURL: nil, deactivated: nil),
            tokenUsage: .init(costUsd: 0.42)
        ))
        ConversationRow(conversation: AgentConversation(
            sessionId: "2", title: "", firstMessage: "why is the api pod restarting", messageCount: 0,
            createdAt: .now, lastActiveAt: .now
        ))
    }
    .listStyle(.plain)
}
