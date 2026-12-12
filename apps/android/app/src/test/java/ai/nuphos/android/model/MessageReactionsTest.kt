package ai.nuphos.android.model

import ai.nuphos.android.data.JsonValue
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** #5471: reactions read from the server, the viewer's own shown at once, as on Desktop. */
class MessageReactionsTest {
    private val ann = Reactor("user", "u-ann", "Ann")
    private val bo = Reactor("user", "u-bo", "Bo")
    private val agent = Reactor("agent", "s-agent", "Helper")
    private val me = Reactor("user", "u-me", "Mia")

    private fun message(reactions: String) = ChatMessageSerializer.from(JsonValue.parse(
        """{"id":"m1","role":"assistant","parts":[{"type":"text","text":"Hi"}]$reactions}""")!!)

    @Test fun sharedReactionContract() {
        val source = javaClass.getResource("/message-reactions.json")!!.readText()
        val examples = JsonValue.parse(source)!!.arrayValue!!
        assertTrue(examples.isNotEmpty())
        for (example in examples) {
            val message = ChatMessageSerializer.from(example["message"]!!)
            assertEquals(message.id, "Hi", message.text)
            assertEquals(message.id, example["expected"], JsonValue.Arr(message.reactions.map { it.json }))
        }
    }

    @Test fun aMessageReadsItsReactionsInTheServersOrder() {
        val read = message(""","reactions":[
            {"emoji":"👍","by":[{"type":"user","id":"u-ann","name":"Ann"},{"type":"agent","id":"s-agent","name":"Helper"}]},
            {"emoji":"🎉","by":[{"type":"user","id":"u-bo","name":"Bo"}]},
            {"emoji":"👀","by":[]},
            {"by":[{"type":"user","id":"u-bo","name":"Bo"}]},
            {"emoji":"✅","by":[{"type":"robot","id":"x","name":"X"},{"type":"user","id":"","name":"Nobody"}]}
        ]""")
        assertEquals(listOf(MessageReaction("👍", listOf(ann, agent)), MessageReaction("🎉", listOf(bo))), read.reactions)
        assertEquals(emptyList<MessageReaction>(), message("").reactions)
    }

    @Test fun reactionsAreKeptOnTheDeviceButNeverSentBack() {
        val read = message(""","reactions":[{"emoji":"👍","by":[{"type":"user","id":"u-ann","name":"Ann"}]}]""")
        val kept = ChatMessageSerializer.from(JsonValue.parse(ai.nuphos.android.data.Http.json.encodeToString(ChatMessageSerializer, read))!!)
        assertEquals(read.reactions, kept.reactions)
        assertEquals(emptyList<MessageReaction>(), read.forWire.reactions)
        assertFalse(ai.nuphos.android.data.Http.json.encodeToString(ChatMessageSerializer, read.forWire).contains("reactions"))
    }

    @Test fun theViewersReactionIsAddedOnceAndTakenBack() {
        val start = listOf(MessageReaction("👍", listOf(ann)), MessageReaction("🎉", listOf(bo)))
        val added = MessageReaction.with(start, "👍", me, add = true)
        assertEquals(listOf(MessageReaction("👍", listOf(ann, me)), start[1]), added)
        assertEquals(added, MessageReaction.with(added, "👍", me, add = true))
        assertEquals(start + MessageReaction("🚀", listOf(me)), MessageReaction.with(start, "🚀", me, add = true))
        assertEquals(start, MessageReaction.with(added, "👍", me, add = false))
        // The last one taken back takes the emoji away.
        assertEquals(listOf(start[0]), MessageReaction.with(start, "🎉", bo, add = false))
        assertTrue(added[0].reactedBy(me))
        assertFalse(start[0].reactedBy(me))
    }

    @Test fun aChipSaysWhoReactedWithTheViewerAsYou() {
        assertEquals("Ann reacted with 👍", MessageReaction("👍", listOf(ann)).label(me))
        assertEquals("Ann and You reacted with 👍", MessageReaction("👍", listOf(ann, me)).label(me))
        assertEquals("Ann and Mia reacted with 👍", MessageReaction("👍", listOf(ann, me)).label(null))
        assertEquals("Ann, Bo, and 1 other reacted with 👍", MessageReaction("👍", listOf(ann, bo, agent)).label(me))
        assertEquals("Ann, Bo, and 2 others reacted with 👍", MessageReaction("👍", listOf(ann, bo, agent, me)).label(me))
    }

    @Test fun aChangeShowsAtOnceUntilTheServerHasIt() = runTest {
        val drafts = ReactionDrafts()
        val server = listOf(MessageReaction("👍", listOf(ann)))
        var during: List<MessageReaction>? = null
        assertTrue(drafts.set("m1", server, "👍", me, add = true) { during = drafts.shown("m1", server) })
        val mine = listOf(MessageReaction("👍", listOf(ann, me)))
        assertEquals(mine, during)
        // Saved, but the server's copy was read before the save: the change still shows.
        assertEquals(mine, drafts.shown("m1", server))
        // The server's next copy is the truth, someone else's reaction included.
        val next = listOf(MessageReaction("👍", listOf(ann, me)), MessageReaction("🎉", listOf(bo)))
        assertEquals(next, drafts.shown("m1", next))
        assertEquals(server, drafts.shown("other", server))
    }

    @Test fun aSaveThatFailsIsTakenBack() = runTest {
        val drafts = ReactionDrafts()
        val server = listOf(MessageReaction("👍", listOf(ann)))
        assertFalse(drafts.set("m1", server, "🎉", me, add = true) { error("409 too_many_reactions") })
        assertEquals(server, drafts.shown("m1", server))
    }

    @Test fun recentReactionsStartWithDesktopsAndKeepTheNewestEight() {
        assertEquals(listOf("👍", "❤️", "😂", "🎉", "👀", "✅"), RecentReactions.read(null))
        var saved: String? = null
        saved = RecentReactions.remember(saved, "🚀")
        assertEquals(listOf("🚀", "👍", "❤️", "😂", "🎉", "👀", "✅"), RecentReactions.read(saved))
        saved = RecentReactions.remember(saved, "👍")
        assertEquals(listOf("👍", "🚀", "❤️"), RecentReactions.read(saved).take(3))
        saved = RecentReactions.remember(saved, "🔥")
        saved = RecentReactions.remember(saved, "💯")
        assertEquals(8, RecentReactions.read(saved).size)
        assertEquals("💯", RecentReactions.read(saved).first())
    }
}
