package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import org.junit.*
import org.junit.Assert.*

/** #8697: a Bot or Task opened from an Inbox mention reads back to the message. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ChatLoadBackTest {
    @Before fun setup() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun cleanup() { Dispatchers.resetMain() }

    private var stored = 1_500
    private var failBack = false
    private val backs = mutableListOf<Int>()

    /** The newest [tail] of [stored] messages, "m0" the oldest. */
    private fun read(tail: Int): AgentConversationDetail {
        val first = maxOf(0, stored - tail)
        return AgentConversationDetail(isOwner = true, messagesFirstIndex = first, messages = (first until stored).map {
            ChatMessage("m$it", if (it % 2 == 0) ChatMessage.Role.User else ChatMessage.Role.Assistant, listOf(ChatPart.Text(text = "Message $it")), createdAt = null)
        })
    }

    private fun session() = ChatSession("fixture", "team", readBypass = { _, _ -> false }, aiAllowed = { true },
        readDetail = { _, _, _ -> read(100) },
        readBack = { _, _, _, tail -> backs += tail; if (failBack) error("offline"); read(tail) })

    @Test fun openingAtAnOlderMessageReadsOnlyAsFarAsNeeded() = runTest {
        session().run { load(reaching = "m1490"); assertTrue(has("m1490")) }
        assertEquals("already in the usual read", emptyList<Int>(), backs)
        session().run { load(reaching = "m1300"); assertTrue(has("m1300")) }
        assertEquals(listOf(300), backs)
        backs.clear()
        session().run { load(reaching = "m600"); assertTrue(has("m600")) }
        assertEquals(listOf(300, 1_000), backs)
    }

    @Test fun aLoadedChatReadsBackAndTheNextPollKeepsIt() = runTest {
        val session = session()
        session.load()
        assertFalse(session.has("m1300"))
        session.loadBack("m1300")
        assertTrue(session.has("m1300")); assertTrue(session.has("m1499"))
        stored += 2
        val poll = launch { session.pollWhileIdle() }
        advanceTimeBy(3_001); runCurrent()
        poll.cancel()
        assertTrue("the new message is read", session.has("m1501"))
        assertTrue("and the older one stays", session.has("m1300"))
    }

    @Test fun aLoadedChatReadsAgainForAMessageNewerThanItsCopy() = runTest {
        stored = 50
        val session = session()
        session.load()
        stored = 52
        session.loadBack("m50")
        assertTrue("the message added since the last read is there", session.has("m50"))
        assertEquals("the usual read has it", emptyList<Int>(), backs)
    }

    @Test fun aMessageThatIsGoneOrCannotBeReadOpensTheChatWithNoError() = runTest {
        val gone = session()
        gone.load(reaching = "deleted")
        assertNull(gone.loadError); assertTrue(gone.has("m1499")); assertFalse(gone.has("m600"))
        gone.loadBack("deleted")
        assertNull(gone.loadError); assertTrue(gone.has("m1499")); assertFalse(gone.has("m600"))
        failBack = true
        val offline = session()
        offline.load(reaching = "m1300")
        assertNull(offline.loadError); assertTrue(offline.has("m1499"))
        offline.loadBack("m1300")
        assertNull(offline.loadError); assertTrue(offline.has("m1499")); assertFalse(offline.has("m1300"))
    }

    @Test fun aMessageOlderThanAThousandOpensTheChatAtItsNewest() = runTest {
        val session = session()
        session.load(reaching = "m400")
        assertNull(session.loadError)
        assertFalse(session.has("m400")); assertTrue(session.has("m1499"))
        assertEquals("no read goes further back", 1_000, backs.max())
    }

    @Test fun findsTheRowOfAMessage() {
        val rows = listOf(ChatRow.AssistantText("text.a.0", "a", "One", false), ChatRow.AssistantText("text.a.1", "a", "Two", false), ChatRow.Bottom)
        assertEquals("text.a.0", ChatRow.rowId(rows, "a"))
        assertNull(ChatRow.rowId(rows, "deleted"))
    }
}
