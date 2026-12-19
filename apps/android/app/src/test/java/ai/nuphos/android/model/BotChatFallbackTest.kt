package ai.nuphos.android.model

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.session.AgentStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class BotChatFallbackTest {
    @Test fun collectsDirectAndNestedSubTasksOnly() {
        val rows = listOf(
            conversation("bot", avatar = "02-leonardo"),
            conversation("chat", parent = "bot", kind = "channel"),
            conversation("kid", parent = "bot"),
            conversation("grandkid", parent = "kid"),
            conversation("sub-bot", parent = "bot", avatar = "01-pair"),
            conversation("other", parent = "other-bot"),
        )
        val ids = BotChatFallback.descendants("bot", rows).map { it.sessionId }.toSet()
        assertEquals(setOf("kid", "grandkid"), ids)
    }

    @Test fun detectsBottomRunningTaskCard() {
        val ref = EntityRef(EntityRef.Kind.thread, "kid-1")
        val running = ResolvedEntity(ref, accessible = true, title = "Draft checklist", status = "running", bot = false)
        val done = ResolvedEntity(ref, accessible = true, title = "Draft checklist", status = "idle", bot = false)
        val postWithCard = ChannelPost(
            id = "p1", senderId = "bot", isAgent = true, name = "Orbit",
            text = "On it", sentAt = Instant.now(), refs = listOf(ref),
        )
        val plainPost = ChannelPost(
            id = "p2", senderId = "u1", isAgent = false, name = "Alex",
            text = "Any update?", sentAt = Instant.now(),
        )
        assertTrue(BotChatFallback.hasBottomRunningTaskCard(listOf(postWithCard), mapOf(ref to running)))
        assertFalse(BotChatFallback.hasBottomRunningTaskCard(listOf(postWithCard), mapOf(ref to done)))
        // A newer post after the card means the running Task card is no longer at the bottom.
        assertFalse(BotChatFallback.hasBottomRunningTaskCard(listOf(postWithCard, plainPost), mapOf(ref to running)))
    }

    @Test fun fallbackTriggersAndSuppressesCorrectly() {
        val bot = conversation("bot", avatar = "02-leonardo")
        val kid = conversation("kid", parent = "bot")
        val waitingKid = conversation("kid-wait", parent = "bot", waiting = true)
        val idle = json("""{"schemaVersion":2,"state":"idle","phase":"idle"}""")
        val activeUnscoped = json("""{"schemaVersion":2,"state":"active","phase":"working","channelIds":[]}""")
        val activeOtherChannel = json("""{"schemaVersion":2,"state":"active","phase":"working","channelIds":["other-chat"]}""")
        val activeHere = json("""{"schemaVersion":2,"state":"active","phase":"working","channelIds":["chat-1"]}""")
        val heldOnRequest = json("""{"schemaVersion":2,"state":"active","phase":"working","channelIds":[],"requests":[{"waitId":"w1","kind":"agent-permission"}]}""")

        // Group chat (botId == null): never shows fallback.
        assertFalse(BotChatFallback.shouldShow(
            botId = null, channelId = "chat-1", botRow = bot, botRuntime = activeUnscoped, botPresenceState = "busy",
            descendants = listOf(kid), runtimeOf = { activeUnscoped }, taskStateOf = { AgentStore.TaskState.Running },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Main Task running without channelIds: shows fallback.
        assertTrue(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = activeUnscoped, botPresenceState = null,
            descendants = emptyList(), runtimeOf = { null }, taskStateOf = { AgentStore.TaskState.Idle },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Main Task answering a different group channel: suppressed in this 1:1 chat.
        assertFalse(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = activeOtherChannel, botPresenceState = null,
            descendants = emptyList(), runtimeOf = { null }, taskStateOf = { AgentStore.TaskState.Idle },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Main Task typing in this channel: suppressed (live working row handles it).
        assertFalse(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = activeHere, botPresenceState = null,
            descendants = emptyList(), runtimeOf = { null }, taskStateOf = { AgentStore.TaskState.Idle },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Main Task held on a pending request: suppressed.
        assertFalse(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = heldOnRequest, botPresenceState = null,
            descendants = emptyList(), runtimeOf = { null }, taskStateOf = { AgentStore.TaskState.Idle },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Main Task idle, child Task running, no bottom running card: shows fallback.
        assertTrue(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = idle, botPresenceState = null,
            descendants = listOf(kid), runtimeOf = { activeUnscoped }, taskStateOf = { AgentStore.TaskState.Running },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Same running child Task, but bottom running Task card is already visible: suppressed.
        assertFalse(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = idle, botPresenceState = null,
            descendants = listOf(kid), runtimeOf = { activeUnscoped }, taskStateOf = { AgentStore.TaskState.Running },
            hasLiveTyping = false, hasBottomRunningTaskCard = true, isWaking = false,
        ))

        // Child Task waiting on user input only: suppressed.
        assertFalse(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = idle, botPresenceState = null,
            descendants = listOf(waitingKid), runtimeOf = { activeUnscoped }, taskStateOf = { AgentStore.TaskState.Waiting },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = false,
        ))

        // Waking computer already shows "Starting computer…": suppressed.
        assertFalse(BotChatFallback.shouldShow(
            botId = "bot", channelId = "chat-1", botRow = bot, botRuntime = null, botPresenceState = "busy",
            descendants = emptyList(), runtimeOf = { null }, taskStateOf = { AgentStore.TaskState.Idle },
            hasLiveTyping = false, hasBottomRunningTaskCard = false, isWaking = true,
        ))

        // ChannelPost.items appends fallback typing item when typing is empty and yields to live typing.
        val agent = ChannelAgent(sessionId = "bot", title = "Orbit", ownerId = "u1")
        val fallbackItems = ChannelPost.items(emptyList(), emptyList(), emptyList(), fallback = agent)
        assertEquals(ChannelItem.Typing(listOf(agent), fallback = true), fallbackItems.lastOrNull())
        val liveItems = ChannelPost.items(emptyList(), emptyList(), listOf(agent), fallback = agent)
        assertEquals(ChannelItem.Typing(listOf(agent), fallback = false), liveItems.lastOrNull())
    }

    private fun json(raw: String): JsonValue = JsonValue.parse(raw)!!

    private fun conversation(
        id: String,
        parent: String? = null,
        avatar: String? = null,
        kind: String? = null,
        waiting: Boolean = false,
    ): AgentConversation = AgentConversation(
        sessionId = id,
        title = id,
        parentSessionId = parent,
        avatar = avatar,
        kind = kind,
        inputRequests = if (waiting) listOf(InputRequest(id = "q1", category = "choice", question = "Pick?", askedAt = "2026-11-08T09:00:00Z")) else null,
    )
}
