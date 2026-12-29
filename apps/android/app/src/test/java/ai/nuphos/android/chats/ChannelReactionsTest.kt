package ai.nuphos.android.chats

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.Reactor
import ai.nuphos.android.session.ChannelSession
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** #5471: a chat's posts carry their reactions, and the viewer's own goes to the server. */
class ChannelReactionsTest {
    private val ann = Reactor("user", "u-ann", "Ann")
    private val me = Reactor("user", "me", "Me")

    private class Transport(private val readOnly: Boolean = false) : ChannelSession.Transport {
        val saved = mutableListOf<Triple<String, String, Boolean>>()
        var fail = false
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString(
            """{"kind":"channel","title":"Launch","readOnly":$readOnly,"transcriptUpdatedAt":"t1","messageCount":1,"messages":[
            {"id":"m1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"u-ann","displayName":"Ann"},"sentAt":"2026-11-03T09:20:00Z"},
             "parts":[{"type":"text","text":"Ready to launch"}],
             "reactions":[{"emoji":"🚀","by":[{"type":"user","id":"u-ann","name":"Ann"}]}]}]}""")
        override suspend fun agents(): List<ChannelAgent> = emptyList()
        override suspend fun attachment(groupId: String) = TransferDownloadGroup(groupId, "2099-01-01T00:00:00Z", emptyList())
        override suspend fun upload(attachments: List<ComposerAttachment>) = "group"
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) {}
        override suspend fun react(messageId: String, emoji: String, add: Boolean) {
            if (fail) error("offline")
            saved += Triple(messageId, emoji, add)
        }
    }

    @Test fun aPostCarriesItsReactionsAndTheViewersGoesToTheServer() = runTest {
        val transport = Transport()
        val session = ChannelSession("team", "chat", "Launch", transport)
        session.refresh(force = true)
        val post = session.stored.single()
        assertEquals(listOf(MessageReaction("🚀", listOf(ann))), post.reactions)

        assertTrue(session.react(post, "🚀", me, add = true))
        assertEquals(listOf(Triple("m1", "🚀", true)), transport.saved)
        assertEquals(listOf(MessageReaction("🚀", listOf(ann, me))), session.reactionDrafts.shown("m1", post.reactions))

        transport.fail = true
        assertFalse(session.react(post, "🎉", me, add = true))
        assertEquals(listOf(MessageReaction("🚀", listOf(ann, me))), session.reactionDrafts.shown("m1", post.reactions))
    }

    @Test fun aReadOnlyViewerOnlySeesThem() = runTest {
        val transport = Transport(readOnly = true)
        val session = ChannelSession("team", "chat", "Launch", transport)
        session.refresh(force = true)
        assertTrue(session.readOnly)
        assertFalse(session.react(session.stored.single(), "👍", me, add = true))
        assertTrue(transport.saved.isEmpty())
    }
}
