package ai.nuphos.android.ui.chat

import ai.nuphos.android.data.AgentChatApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** One strip for both queues, in the order and with the ids iOS gives them (ConversationView.swift:419-420). */
class QueuedStripItemsTest {
    private val server = listOf(AgentChatApi.QueuedMessage("m1", true, "from the server"), AgentChatApi.QueuedMessage("m2", true, "second"))

    @Test fun localMessagesComeFirstUnderIosIds() {
        val items = queuedStripItems(listOf("held here", "and this"), server)
        assertEquals(listOf("local.0", "local.1", "m1", "m2"), items.map { it.id })
        assertEquals(listOf("held here", "and this", "from the server", "second"), items.map { it.text })
    }

    @Test fun onlyServerMessagesCanBeSentIntoTheTurn() {
        val items = queuedStripItems(listOf("held here"), server)
        assertTrue(items[0].local); assertEquals(0, items[0].localIndex)
        assertFalse(items[1].local); assertNull(items[1].localIndex)
    }

    @Test fun aMessageBeingSteeredShowsProgress() {
        val items = queuedStripItems(emptyList(), server, steering = setOf("m2"))
        assertEquals(listOf(false, true), items.map { it.steering })
    }

    @Test fun aLocalMessageAlreadyOnItsWayCannotBeTakenBack() {
        val items = queuedStripItems(listOf("going", "waiting"), server, lockedLocal = { it == 0 })
        assertEquals(listOf(true, false, false, false), items.map { it.locked })
    }

    @Test fun aServerIdThatLooksLocalStillHasNoIndex() {
        assertNull(QueuedStripItem("local.x", "odd").localIndex)
    }

    @Test fun nothingQueuedShowsNoRows() {
        assertTrue(queuedStripItems(emptyList(), emptyList()).isEmpty())
    }

    @Test fun theStripKeepsTheIosNumbers() {
        assertEquals(16f, QueuedStripMetrics.horizontal.value); assertEquals(6f, QueuedStripMetrics.bottom.value)
        assertEquals(6f, QueuedStripMetrics.spacing.value); assertEquals(4f, QueuedStripMetrics.headerInset.value)
        assertEquals(136f, QueuedStripMetrics.listMaxHeight.value); assertEquals(12f, QueuedStripMetrics.rowRadius.value)
        assertEquals(12f, QueuedStripMetrics.rowStart.value); assertEquals(4f, QueuedStripMetrics.rowEnd.value)
        assertEquals(4f, QueuedStripMetrics.rowVertical.value); assertEquals(8f, QueuedStripMetrics.rowSpacing.value)
        assertEquals(28f, QueuedStripMetrics.button.value); assertEquals(16f, QueuedStripMetrics.glyph.value)
        assertEquals(0.35f, QueuedStripMetrics.disabledAlpha)
    }
}
