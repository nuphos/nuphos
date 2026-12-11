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

    @Test fun postsAheadOfTheNewestTheReaderHadAreCounted() {
        val now = listOf(post("p5", "atlas", agent = true), post("p4", "clark")) + read
        assertEquals(listOf("post.p5", "post.p4"), arrivedBelow(now, "post.p3", viewerId = "me"))
    }

    @Test fun yourOwnPostsAndLinesThatAreNotPostsAreNot() {
        val now = listOf(post("p6", "me"), ChannelItem.Record("record.1", "Diana answered"), post("p4", "clark")) + read
        assertEquals(listOf("post.p4"), arrivedBelow(now, "post.p3", viewerId = "me"))
    }

    @Test fun aFirstReadOlderPostsOrANewestThatIsGoneCountNothing() {
        assertEquals(emptyList<String>(), arrivedBelow(read, null, viewerId = "me"))
        assertEquals(emptyList<String>(), arrivedBelow(read + post("p0", "clark"), "post.p3", viewerId = "me"))
        assertEquals(emptyList<String>(), arrivedBelow(listOf(post("p4", "clark")) + read, "post.sending", viewerId = "me"))
    }

    @Test fun theCountKeepsToTwoDigits() {
        assertEquals("1", jumpCount(1))
        assertEquals("99", jumpCount(99))
        assertEquals("99+", jumpCount(100))
    }
}
