package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.Reactor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import org.junit.*
import org.junit.Assert.*

/** #5471: a chat shows each finished message's reactions under it and follows them as they change. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ChatReactionsTest {
    @Before fun setup() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun cleanup() { Dispatchers.resetMain() }

    private val ann = Reactor("user", "u-ann", "Ann")
    private fun user(id: String) = ChatMessage(id = id, role = ChatMessage.Role.User, parts = listOf(ChatPart.Text(text = "Ship it?")))
    private fun reply(id: String, state: ChatPart.StreamState = ChatPart.StreamState.Done) =
        ChatMessage(id = id, parts = listOf(ChatPart.Text(text = "Shipped.", state = state)))

    @Test fun aRowFollowsEachFinishedMessageWhereTheViewerMayReact() {
        val messages = listOf(user("u1"), reply("a1"))
        val rows = ChatRow.rows(messages, reactable = true).filterIsInstance<ChatRow.Reactions>()
        assertEquals(listOf(ChatRow.Reactions("reactions.u1", "u1", emptyList(), mine = true),
            ChatRow.Reactions("reactions.a1", "a1", emptyList(), mine = false)), rows)
        // A reply still streaming gets none until it ends.
        val live = ChatRow.rows(listOf(user("u1"), reply("a1", ChatPart.StreamState.Streaming)), isStreaming = true, reactable = true)
        assertEquals(listOf("u1"), live.filterIsInstance<ChatRow.Reactions>().map { it.messageId })
    }

    @Test fun aReadOnlyViewerSeesOnlyReactionsThatExist() {
        val reacted = reply("a1").copy(reactions = listOf(MessageReaction("👍", listOf(ann))))
        val rows = ChatRow.rows(listOf(user("u1"), reacted)).filterIsInstance<ChatRow.Reactions>()
        assertEquals(listOf(ChatRow.Reactions("reactions.a1", "a1", reacted.reactions, mine = false)), rows)
    }

    @Test fun aReactionFromElsewhereShowsWithoutANewMessage() = runTest {
        var server = listOf(user("u1"), reply("a1"))
        val session = ChatSession("fixture", "team", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> AgentConversationDetail(isOwner = true, messages = server) })
        session.load()
        assertTrue(session.canReact)
        server = listOf(user("u1"), reply("a1").copy(reactions = listOf(MessageReaction("🎉", listOf(ann)))))
        val poll = launch { session.pollWhileIdle() }
        advanceTimeBy(3_001); runCurrent()
        assertEquals(server[1].reactions, session.messages.single { it.id == "a1" }.reactions)
        poll.cancel()
    }

    @Test fun aReadOnlyViewerCannotReact() = runTest {
        val session = ChatSession("fixture", "team", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> AgentConversationDetail(isOwner = false, readOnly = true, messages = listOf(reply("a1"))) })
        session.load()
        assertFalse(session.canReact)
        assertFalse(session.react("a1", "👍", ann, add = true))
        assertEquals(emptyList<MessageReaction>(), session.reactionDrafts.shown("a1", emptyList()))
    }
}
