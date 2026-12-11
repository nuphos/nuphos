package ai.nuphos.android.session

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.ui.chats.PinShelfMetrics
import ai.nuphos.android.ui.chats.PinStatus
import ai.nuphos.android.ui.chats.breakablePinLabel
import ai.nuphos.android.ui.chats.pinBubbleReach
import ai.nuphos.android.ui.chats.pinStatus
import ai.nuphos.android.ui.chats.shouldShowPinBubble
import org.junit.Assert.*
import org.junit.Test

class PinStatusTest {
    private val bot = AgentConversation("bot", avatar = "07-ada", agentRuntime = "codex", unread = JsonValue.Bool(true))
    @Test fun directTaskQuestionWinsOverRunningBotAndUnreadReply() {
        val running = bot.copy(runtimeState = JsonValue.parse("""{"state":"active","phase":"working"}"""))
        val task = AgentConversation("task", parentSessionId = "bot", inputRequests = listOf(InputRequest("question")))
        assertEquals(PinStatus.Waiting, pinStatus(running, listOf(running, task)))
        assertEquals(PinStatus.Running, pinStatus(running, listOf(running)))
        assertEquals(PinStatus.Unread, pinStatus(bot, listOf(bot)))
    }

    @Test fun onboardingPreferenceAndOtherBotsQuestionsDoNotAskForInputHere() {
        val onboarding = bot.copy(botOnboarding = "active", inputRequests = listOf(InputRequest("pref", category = "preference")))
        val other = AgentConversation("other", avatar = "05-rembrandt", parentSessionId = "bot", inputRequests = listOf(InputRequest("other")))
        assertEquals(PinStatus.Unread, pinStatus(onboarding, listOf(onboarding, other)))
        assertNull(pinStatus(bot.copy(unread = JsonValue.Bool(false)), listOf(other)))
    }

    @Test fun disconnectedNativeRuntimeDoesNotShowAnOldActiveRunAsRunning() {
        val disconnected = bot.copy(runtimeState = JsonValue.parse("""{"state":"active","phase":"resume_disconnected"}"""),
            activeRun = JsonValue.obj("streamId" to JsonValue.Str("old")))
        assertEquals(PinStatus.Unread, pinStatus(disconnected, listOf(disconnected)))
        val backend = disconnected.copy(agentRuntime = "nuphos")
        assertEquals(PinStatus.Running, pinStatus(backend, listOf(backend)))
    }

    @Test fun pinBubbleReachMatchesIosPitchSharingRules() {
        // [bubble, idle, bubble, idle]
        val faces = listOf(true, false, true, false)
        assertEquals(PinShelfMetrics.BUBBLE_EDGE, pinBubbleReach(faces, 0, -1), 0.01f)
        // Shares the middle idle neighbor half-and-half with index 2.
        assertEquals(PinShelfMetrics.PITCH / 2f + PinShelfMetrics.BUBBLE_EDGE, pinBubbleReach(faces, 0, 1), 0.01f)
        assertEquals(PinShelfMetrics.PITCH / 2f + PinShelfMetrics.BUBBLE_EDGE, pinBubbleReach(faces, 2, -1), 0.01f)
        // Index 3 is idle with nothing beyond it, so index 2 borrows its full pitch.
        assertEquals(PinShelfMetrics.PITCH, pinBubbleReach(faces, 2, 1), 0.01f)
        // Adjacent bubbles keep only the 6dp edge.
        val adjacent = listOf(true, true)
        assertEquals(PinShelfMetrics.BUBBLE_EDGE, pinBubbleReach(adjacent, 0, 1), 0.01f)
        assertEquals(PinShelfMetrics.BUBBLE_EDGE, pinBubbleReach(adjacent, 1, -1), 0.01f)
    }

    @Test fun shouldShowPinBubbleRespectsTypingStateAndMineFlag() {
        val reply = bot.copy(lastMessage = JsonValue.parse("""{"text":"Ready to ship","mine":false}"""))
        val own = bot.copy(lastMessage = JsonValue.parse("""{"text":"My own note","mine":true}"""))
        val attachment = bot.copy(lastMessage = JsonValue.parse("""{"text":"","mine":false}"""))
        val noMessage = bot.copy(lastMessage = null)

        assertEquals(false, reply.lastPost?.mine)
        assertEquals(true, own.lastPost?.mine)
        assertNull(bot.copy(lastMessage = JsonValue.parse("""{"text":"No mine field"}""")).lastPost?.mine)

        assertTrue(shouldShowPinBubble(reply, PinStatus.Unread, typing = false))
        assertTrue(shouldShowPinBubble(reply, PinStatus.Waiting, typing = false))
        assertTrue(shouldShowPinBubble(attachment, PinStatus.Unread, typing = false))
        assertFalse(shouldShowPinBubble(own, PinStatus.Unread, typing = false))
        assertFalse(shouldShowPinBubble(own, PinStatus.Waiting, typing = false))
        assertFalse(shouldShowPinBubble(noMessage, PinStatus.Unread, typing = false))
        assertFalse(shouldShowPinBubble(reply, PinStatus.Running, typing = false))
        assertFalse(shouldShowPinBubble(reply, null, typing = false))
        // Typing always displays the bubble with typing dots.
        assertTrue(shouldShowPinBubble(own, null, typing = true))
        assertTrue(shouldShowPinBubble(noMessage, PinStatus.Running, typing = true))
    }

    @Test fun breakablePinLabelInsertsBreakOpportunityAfterSeparatorsOnly() {
        assertEquals("release-\u200Bplanning", breakablePinLabel("release-planning"))
        assertEquals("ops/\u200Bbot_\u200Bv2", breakablePinLabel("ops/bot_v2"))
        assertEquals("Platform Ops", breakablePinLabel("Platform Ops"))
        assertEquals("foo - bar", breakablePinLabel("foo - bar"))
        assertEquals("trailing-", breakablePinLabel("trailing-"))
    }
}
