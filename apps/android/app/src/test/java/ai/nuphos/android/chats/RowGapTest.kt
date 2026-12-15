package ai.nuphos.android.chats

import ai.nuphos.android.model.ChannelItem
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.Reactor
import ai.nuphos.android.ui.chats.AroundPost
import ai.nuphos.android.ui.chats.MEETING_GAP
import ai.nuphos.android.ui.chats.bubblesMeet
import ai.nuphos.android.ui.chats.rowGap
import androidx.compose.ui.unit.dp
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RowGapTest {
    private val gap = 16.dp
    private val inRun = 6.dp
    private fun post(id: String, from: String, minute: Int, text: String = "Post $id", downloads: List<String> = emptyList(),
                     reactions: List<MessageReaction> = emptyList()) =
        ChannelPost(id, from, false, from, text = text, downloads = downloads, reactions = reactions,
            sentAt = Instant.parse("2026-11-03T09:%02d:00Z".format(minute)))

    // Built the way the transcript builds them, oldest first, then read newest first as it lays them out.
    private fun rows(vararg posts: ChannelPost) = ChannelPost.items(posts.toList(), emptyList(), emptyList()).asReversed()

    @Test fun bubblesInOneSendersRunMeetTwoApartAndANewSenderGetsTheChatsGap() {
        val rows = rows(post("p1", "diana", 0), post("p2", "diana", 1), post("p3", "clark", 2))
        // rows: p3, p2, p1. The space under a row is the space to the newer row below it.
        assertEquals(gap, rowGap(rows[1], rows[0], gap, inRun))
        assertEquals(MEETING_GAP, rowGap(rows[2], rows[1], gap, inRun))
        assertEquals(2.dp, MEETING_GAP)
        assertTrue(bubblesMeet(rows[2], rows[1]))
        assertFalse(bubblesMeet(rows[1], rows[0]))
    }

    @Test fun aRunEndsAfterFiveMinutesWithoutATime() {
        val rows = rows(post("p1", "diana", 0), post("p2", "diana", 5), post("p3", "diana", 11))
        // rows: p3, p2, p1, then the first post's own time. Five minutes on keeps the run; six starts the next.
        assertEquals(List(3) { ChannelItem.Post::class }, rows.take(3).map { it::class })
        assertEquals(listOf(true, false, true), rows.take(3).map { (it as ChannelItem.Post).first }.reversed())
        assertEquals(MEETING_GAP, rowGap(rows[2], rows[1], gap, inRun))
        assertEquals(gap, rowGap(rows[1], rows[0], gap, inRun))
    }

    @Test fun aLongerPauseStartsANewRunWithItsTimeAndTheChatsGap() {
        val rows = rows(post("p1", "diana", 0), post("p2", "diana", 40))
        // rows: p2, its time, p1, then the first post's own time.
        assertEquals(listOf(ChannelItem.Post::class, ChannelItem.Time::class, ChannelItem.Post::class), rows.take(3).map { it::class })
        assertEquals(gap, rowGap(rows[2], rows[1], gap, inRun))
    }

    @Test fun filesOrReactionsBetweenTwoBubblesKeepTheRunsGap() {
        val reacted = listOf(MessageReaction("👍", listOf(Reactor("user", "clark", "Clark"))))
        val files = rows(post("p1", "diana", 0, downloads = listOf("notes.md")), post("p2", "diana", 1))
        assertEquals(inRun, rowGap(files[1], files[0], gap, inRun))
        val reactions = rows(post("p1", "diana", 0, reactions = reacted), post("p2", "diana", 1))
        assertEquals(inRun, rowGap(reactions[1], reactions[0], gap, inRun))
        // Nor do the cards of the objects a post names (#6602).
        val named = rows(post("p1", "diana", 0).copy(refs = listOf(EntityRef(EntityRef.Kind.todo, "t1"))), post("p2", "diana", 1))
        assertEquals(inRun, rowGap(named[1], named[0], gap, inRun))
        // A reaction the viewer just gave counts before the server has it, and so do files still on their way.
        val plain = rows(post("p1", "diana", 0), post("p2", "diana", 1))
        assertEquals(inRun, rowGap(plain[1], plain[0], gap, inRun, AroundPost(reactions = { reacted })))
        assertEquals(inRun, rowGap(plain[1], plain[0], gap, inRun, AroundPost(sendingFiles = { it.id == "p2" })))
        // A post with only files has no bubble to meet.
        val bare = rows(post("p1", "diana", 0), post("p2", "diana", 1, text = "", downloads = listOf("notes.md")))
        assertEquals(inRun, rowGap(bare[1], bare[0], gap, inRun))
    }

    @Test fun theWakeLineOverTheNewerPostKeepsTheRunsGap() {
        val plain = rows(post("p1", "diana", 0), post("p2", "diana", 1))
        // The line sits over its own post's bubble, so only a line on the newer post comes between the two.
        val overNewer = AroundPost(wakeLine = { it.id == "p2" })
        assertFalse(bubblesMeet(plain[1], plain[0], overNewer))
        assertEquals(inRun, rowGap(plain[1], plain[0], gap, inRun, overNewer))
        val overOlder = AroundPost(wakeLine = { it.id == "p1" })
        assertTrue(bubblesMeet(plain[1], plain[0], overOlder))
        assertEquals(MEETING_GAP, rowGap(plain[1], plain[0], gap, inRun, overOlder))
    }

    @Test fun theNewestRowAndAnsweredInInboxKeepTheirOwnSpace() {
        val rows = rows(post("p1", "diana", 0))
        assertEquals(gap, rowGap(rows[0], null, gap, inRun))
        assertEquals(gap - 8.dp, rowGap(rows[0], ChannelItem.AnsweredInInbox(post("p1", "diana", 0)), gap, inRun))
    }
}
