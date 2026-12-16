import Foundation

/// Pure rules for a 1:1 Bot chat's fallback working row (reusing the existing "Thinking…" line).
/// Shown only when the Bot's main Task or a descendant sub-Task is actively running
/// and the chat renders no other live progress indicator.
enum BotChatFallback {
    /// Direct and nested Tasks dispatched under `botId`, excluding Bots and channels.
    static func descendants(of botId: String, in conversations: [AgentConversation]) -> [AgentConversation] {
        var ids: Set<String> = []
        var grew = true
        while grew {
            grew = false
            for row in conversations where !row.isBot && !row.isChannel && !ids.contains(row.sessionId) {
                if row.parentSessionId == botId || row.parentSessionId.map(ids.contains) == true {
                    ids.insert(row.sessionId)
                    grew = true
                }
            }
        }
        return conversations.filter { ids.contains($0.sessionId) }
    }

    /// True when the latest post at the bottom already renders a running Task card.
    static func hasBottomRunningTaskCard(posts: [ChannelPost], entities: [EntityRef: ResolvedEntity]) -> Bool {
        guard let latest = posts.last else { return false }
        return latest.refs.contains { ref in
            guard ref.kind == .thread, let entity = entities[ref] else { return false }
            return entity.accessible && entity.bot != true && entity.status == "running"
        }
    }

    /// Whether the 1:1 Bot chat should display its fallback working indicator.
    static func shouldShow(
        botId: String?,
        channelId: String,
        botRow: AgentConversation?,
        botObservation: RuntimeObservation?,
        botPresenceState: String?,
        descendants: [AgentConversation],
        observationOf: (AgentConversation) -> RuntimeObservation?,
        indicatorOf: (AgentConversation) -> ConversationIndicator,
        hasLiveTyping: Bool,
        hasBottomRunningTaskCard: Bool,
        isWaking: Bool
    ) -> Bool {
        guard botId != nil, !hasLiveTyping, !hasBottomRunningTaskCard, !isWaking else { return false }
        if let obs = botObservation, obs.typing(in: channelId), !obs.holdsRequest { return false }
        let mainRunning: Bool = if let obs = botObservation {
            obs.turnActive && !obs.holdsRequest && !obs.hasChannelTargets && botRow?.isWaiting != true
        } else if let botRow {
            !botRow.isWaiting && (botRow.activeRun != nil || (!botRow.isNativeRuntime && botPresenceState == "busy"))
        } else {
            botPresenceState == "busy"
        }
        if mainRunning { return true }
        return descendants.contains { child in
            guard !child.isWaiting else { return false }
            if observationOf(child)?.holdsRequest == true { return false }
            let indicator = indicatorOf(child)
            return indicator == .turn || indicator == .background
        }
    }
}
