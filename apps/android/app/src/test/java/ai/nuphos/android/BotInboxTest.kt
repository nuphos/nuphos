package ai.nuphos.android

import ai.nuphos.android.session.AgentStore.TaskState
import ai.nuphos.android.ui.chats.BotInboxCount
import ai.nuphos.android.ui.chats.inboxOutline
import ai.nuphos.android.ui.chats.optionLetter
import ai.nuphos.android.ui.chats.share
import ai.nuphos.android.ui.theme.NuphosMotion
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import org.junit.Assert.assertEquals
import org.junit.Test

class BotInboxTest {
    @Test fun countsEachQuestionAndEachRunningTask() {
        val count = BotInboxCount.of(questions = 2, tasks = listOf(TaskState.Running, TaskState.Running, TaskState.Idle))
        assertEquals(BotInboxCount(questions = 2, running = 2), count)
        assertEquals(4, count.total)
    }

    @Test fun aWaitingTaskIsCountedByItsQuestionOnly() {
        assertEquals(1, BotInboxCount.of(questions = 1, tasks = listOf(TaskState.Waiting)).total)
    }

    @Test fun nothingPendingIsZero() {
        assertEquals(BotInboxCount.None, BotInboxCount.of(questions = 0, tasks = listOf(TaskState.Idle)))
    }

    @Test fun theLabelStopsAtNinetyNine() {
        assertEquals("99", BotInboxCount(questions = 90, running = 9).label)
        assertEquals("99+", BotInboxCount(questions = 90, running = 10).label)
    }

    @Test fun thePanelStartsAsTheCapsuleAndEndsAsItself() {
        val pill = Rect(100f, 0f, 300f, 44f)
        val panel = Size(400f, 600f)
        assertEquals(RoundRect(pill, CornerRadius(22f)), inboxOutline(pill, panel, grown = 0f, corner = 24f))
        assertEquals(RoundRect(Rect(0f, 0f, 400f, 600f), CornerRadius(24f)), inboxOutline(pill, panel, grown = 1f, corner = 24f))
        assertEquals(RoundRect(Rect(50f, 0f, 350f, 322f), CornerRadius(23f)), inboxOutline(pill, panel, grown = 0.5f, corner = 24f))
    }

    @Test fun aPartMovesOnlyWithinItsShareOfTheGrowth() {
        assertEquals(0f, share(0.1f, from = 0.2f, to = 0.9f), 0f)
        assertEquals(0.5f, share(0.55f, from = 0.2f, to = 0.9f), 1e-6f)
        assertEquals(1f, share(0.95f, from = 0.2f, to = 0.9f), 0f)
    }

    @Test fun aSlowerSpringIsSofter() {
        // One period of the undamped spring is the time asked for: 2π / √stiffness.
        assertEquals(0.38, 2 * Math.PI / Math.sqrt(NuphosMotion.stiffness(NuphosMotion.GROW).toDouble()), 1e-4)
        assert(NuphosMotion.stiffness(NuphosMotion.GROW) < NuphosMotion.stiffness(NuphosMotion.CONTENT))
    }

    @Test fun optionsAreLetteredThenNumbered() {
        assertEquals(listOf("A", "B", "Z", "27"), listOf(0, 1, 25, 26).map(::optionLetter))
    }
}
