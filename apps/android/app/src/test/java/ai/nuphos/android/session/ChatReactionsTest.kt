package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.ReactionDrafts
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

    private fun offered(rows: List<ChatRow>) = rows.mapNotNull {
        when (it) { is ChatRow.User -> it.messageId.takeIf { _ -> it.reactable }; is ChatRow.AssistantText -> it.messageId.takeIf { _ -> it.reactable }; else -> null }
    }

    @Test fun aMessageWithoutReactionsHasNoRowButOffersOneOnALongPress() {
        val rows = ChatRow.rows(listOf(user("u1"), reply("a1")), reactable = true)
        // Only the reply's read-aloud button (#6007) has a row; there are no emoji in it.
        assertEquals(listOf(ChatRow.Reactions("reactions.a1", "a1", emptyList(), mine = false, readAloud = true)), rows.filterIsInstance<ChatRow.Reactions>())
        assertEquals(listOf("u1", "a1"), offered(rows))
        // A read-only viewer is offered nothing.
        assertEquals(emptyList<String>(), offered(ChatRow.rows(listOf(user("u1"), reply("a1")))))
    }

    @Test fun aRowFollowsEachFinishedMessageThatHasReactions() {
        val mine = user("u1").copy(reactions = listOf(MessageReaction("👍", listOf(ann))))
        val theirs = reply("a1").copy(reactions = listOf(MessageReaction("🎉", listOf(ann))))
        val rows = ChatRow.rows(listOf(mine, theirs), reactable = true).filterIsInstance<ChatRow.Reactions>()
        assertEquals(listOf(ChatRow.Reactions("reactions.u1", "u1", mine.reactions, mine = true),
            ChatRow.Reactions("reactions.a1", "a1", theirs.reactions, mine = false, readAloud = true)), rows)
    }

    @Test fun theViewersReactionShowsARowBeforeTheServerHasIt() = runTest {
        val drafts = ReactionDrafts()
        val messages = listOf(user("u1"), reply("a1"))
        val saving = launch { drafts.set("a1", emptyList(), "🚀", ann, add = true) { kotlinx.coroutines.awaitCancellation() } }
        runCurrent()
        val rows = ChatRow.rows(messages, reactable = true, shownReactions = { drafts.shown(it.id, it.reactions) })
        // The row keeps the server's copy; the viewer's change is laid over it when shown.
        assertEquals(listOf(ChatRow.Reactions("reactions.a1", "a1", emptyList(), mine = false, readAloud = true)), rows.filterIsInstance<ChatRow.Reactions>())
        saving.cancel()
    }

    @Test fun aReplyStillStreamingIsNotOfferedAndShowsNoRow() {
        val live = reply("a1", ChatPart.StreamState.Streaming).copy(reactions = listOf(MessageReaction("🎉", listOf(ann))))
        val rows = ChatRow.rows(listOf(user("u1"), live), isStreaming = true, reactable = true)
        assertEquals(listOf("u1"), offered(rows))
        assertEquals(emptyList<ChatRow.Reactions>(), rows.filterIsInstance<ChatRow.Reactions>())
    }

    @Test fun aTurnStillOpenIsNotOfferedAndShowsNoRow() {
        val reacted = reply("a1").copy(reactions = listOf(MessageReaction("🎉", listOf(ann))))
        // The runtime still works on the turn.
        val running = ChatRow.rows(listOf(user("u1"), reacted), runtimeTurnActive = true, reactable = true)
        assertEquals(listOf("u1"), offered(running))
        assertEquals(emptyList<ChatRow.Reactions>(), running.filterIsInstance<ChatRow.Reactions>())
        // The turn waits for an approval.
        val call = ChatPart.Tool(toolCallId = "push", toolName = "terminal", isDynamic = false, state = ChatPart.Tool.State.ApprovalRequested)
        val waiting = reacted.copy(parts = reacted.parts + call)
        val asked = ChatRow.rows(listOf(user("u1"), waiting), reactable = true)
        assertEquals(listOf("u1"), offered(asked))
        assertEquals(emptyList<ChatRow.Reactions>(), asked.filterIsInstance<ChatRow.Reactions>())
        // An earlier finished reply keeps both once a later turn starts.
        val later = ChatRow.rows(listOf(user("u1"), reacted, user("u2"), reply("a2")), runtimeTurnActive = true, reactable = true)
        assertEquals(listOf("u1", "a1", "u2"), offered(later))
        assertEquals(listOf("a1"), later.filterIsInstance<ChatRow.Reactions>().map { it.messageId })
    }

    @Test fun aReadOnlyViewerSeesOnlyReactionsThatExist() {
        val reacted = reply("a1").copy(reactions = listOf(MessageReaction("👍", listOf(ann))))
        val rows = ChatRow.rows(listOf(user("u1"), reacted)).filterIsInstance<ChatRow.Reactions>()
        assertEquals(listOf(ChatRow.Reactions("reactions.a1", "a1", reacted.reactions, mine = false, readAloud = true)), rows)
    }

    /** #6007: every finished reply with words gets the read-aloud button under it, whoever views it; others get none. */
    @Test fun onlyAFinishedReplyWithWordsGetsTheReadAloudButton() {
        val readOnly = ChatRow.rows(listOf(user("u1"), reply("a1"))).filterIsInstance<ChatRow.Reactions>()
        assertEquals(listOf(ChatRow.Reactions("reactions.a1", "a1", emptyList(), mine = false, readAloud = true)), readOnly)
        // A reply of only a tool call has nothing to read.
        val call = ChatPart.Tool(toolCallId = "ls", toolName = "terminal", isDynamic = false, state = ChatPart.Tool.State.OutputAvailable)
        val tools = ChatRow.rows(listOf(user("u1"), ChatMessage(id = "a1", parts = listOf(call))), reactable = true)
        assertEquals(emptyList<ChatRow.Reactions>(), tools.filterIsInstance<ChatRow.Reactions>().filter { it.readAloud })
        // A person's message never gets one.
        val mine = user("u1").copy(reactions = listOf(MessageReaction("👍", listOf(ann))))
        assertFalse(ChatRow.rows(listOf(mine), reactable = true).filterIsInstance<ChatRow.Reactions>().single().readAloud)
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
