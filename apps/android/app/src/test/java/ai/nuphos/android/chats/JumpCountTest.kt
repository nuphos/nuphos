package ai.nuphos.android.chats

import ai.nuphos.android.model.ChannelItem
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.ui.chats.arrivedBelow
import ai.nuphos.android.ui.chats.jumpCount
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Test

class JumpCountTest {
    private fun post(id: String, from: String, agent: Boolean = false) =
        ChannelItem.Post(ChannelPost(id, from, agent, from, text = "Post $id", sentAt = Instant.parse("2026-11-03T09:00:00Z")), first = true)

    // Newest first, as the transcript lays them out.
    private val read = listOf(post("p3", "diana"), ChannelItem.Time("time.p3", Instant.parse("2026-11-03T09:00:00Z")), post("p2", "clark"), post("p1", "diana"))

    private fun keys(vararg rows: ChannelItem) = rows.mapTo(mutableSetOf()) { it.key }

    @Test fun newPostsAheadOfTheBottomRowOnScreenAreCounted() {
        val p5 = post("p5", "atlas", agent = true); val p4 = post("p4", "clark")
        assertEquals(listOf("post.p5", "post.p4"), arrivedBelow(listOf(p5, p4) + read, keys(p5, p4), "post.p3", viewerId = "me"))
        assertEquals(listOf("post.p4"), arrivedBelow(listOf(p5, p4) + read, keys(p4), "post.p3", viewerId = "me"))
    }

    @Test fun yourOwnPostsAndLinesThatAreNotPostsAreNot() {
        val p6 = post("p6", "me"); val record = ChannelItem.Record("record.1", "Diana answered"); val p4 = post("p4", "clark")
        assertEquals(listOf("post.p4"), arrivedBelow(listOf(p6, record, p4) + read, keys(p6, record, p4), "post.p3", viewerId = "me"))
    }

    @Test fun postsThatLandBehindYourPostStillSendingAreCounted() {
        val sending = ChannelItem.Post(ChannelPost("local-1", "me", false, "me", text = "On its way", sentAt = null, sending = true), first = true)
        val p4 = post("p4", "clark")
        assertEquals(listOf("post.p4"), arrivedBelow(listOf(sending, p4) + read, keys(p4), "post.p3", viewerId = "me"))
    }

    @Test fun aFirstReadOlderPostsOrABottomRowThatIsGoneCountNothing() {
        val p0 = post("p0", "clark"); val p4 = post("p4", "clark")
        assertEquals(emptyList<String>(), arrivedBelow(read, emptySet(), "post.p1", viewerId = "me"))
        assertEquals(emptyList<String>(), arrivedBelow(read + p0, keys(p0), "post.p3", viewerId = "me"))
        assertEquals(emptyList<String>(), arrivedBelow(listOf(p4) + read, keys(p4), "post.gone", viewerId = "me"))
        assertEquals(emptyList<String>(), arrivedBelow(listOf(p4) + read, keys(p4), null, viewerId = "me"))
    }

    @Test fun theCountKeepsToTwoDigits() {
        assertEquals("1", jumpCount(1))
        assertEquals("99", jumpCount(99))
        assertEquals("99+", jumpCount(100))
    }
}
