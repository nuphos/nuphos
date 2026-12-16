package ai.nuphos.android.model

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.RuntimeObservation

/**
 * Pure rules for a 1:1 Bot chat's fallback working row (reusing the existing "Thinking…" line).
 * Shown only when the Bot's main Task or a descendant sub-Task is actively running
 * and the chat renders no other live progress indicator.
 */
object BotChatFallback {
    /** Direct and nested Tasks dispatched under [botId], excluding Bots and channels. */
    fun descendants(botId: String, conversations: List<AgentConversation>): List<AgentConversation> {
        val ids = mutableSetOf<String>()
        var grew = true
        while (grew) {
            grew = false
            for (row in conversations) {
                if (row.isBot || row.isChannel || row.sessionId in ids) continue
                val parent = row.parentSessionId
                if (parent == botId || (parent != null && parent in ids)) {
                    ids.add(row.sessionId)
                    grew = true
                }
            }
        }
        return conversations.filter { it.sessionId in ids }
    }

    /** True when the latest post at the bottom already renders a running Task card. */
    fun hasBottomRunningTaskCard(posts: List<ChannelPost>, entities: Map<EntityRef, ResolvedEntity>): Boolean {
        val latest = posts.lastOrNull() ?: return false
        return latest.refs.any { ref ->
            if (ref.kind != EntityRef.Kind.thread) return@any false
            val entity = entities[ref] ?: return@any false
            entity.accessible && !entity.bot && entity.status == "running"
        }
    }

    /** Whether the 1:1 Bot chat should display its fallback working indicator. */
    fun shouldShow(
        botId: String?,
        channelId: String,
        botRow: AgentConversation?,
        botRuntime: JsonValue?,
        botPresenceState: String?,
        descendants: List<AgentConversation>,
        runtimeOf: (AgentConversation) -> JsonValue?,
        taskStateOf: (AgentConversation) -> AgentStore.TaskState,
        hasLiveTyping: Boolean,
        hasBottomRunningTaskCard: Boolean,
        isWaking: Boolean,
    ): Boolean {
        if (botId == null || hasLiveTyping || hasBottomRunningTaskCard || isWaking) return false
        if (botRuntime != null && RuntimeObservation.typingIn(botRuntime, channelId) && !RuntimeObservation.holdsRequest(botRuntime)) {
            return false
        }
        val mainRunning = when {
            botRuntime != null ->
                RuntimeObservation.turnActive(botRuntime) &&
                    !RuntimeObservation.holdsRequest(botRuntime) &&
                    !RuntimeObservation.hasChannelTargets(botRuntime) &&
                    botRow?.isWaiting != true
            botRow != null ->
                !botRow.isWaiting &&
                    ((botRow.activeRun != null && botRow.activeRun != JsonValue.Null) || botPresenceState == "busy")
            else -> botPresenceState == "busy"
        }
        if (mainRunning) return true
        return descendants.any { child ->
            !child.isWaiting &&
                !RuntimeObservation.holdsRequest(runtimeOf(child)) &&
                taskStateOf(child) == AgentStore.TaskState.Running
        }
    }
}
