package ai.nuphos.android.session

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SseClient
import ai.nuphos.android.data.SseEvent
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatPart
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.test.*
import okhttp3.Request
import okio.Buffer
import org.junit.*
import org.junit.Assert.*

/** A message sent while the agent is busy, and refused by the running turn, waits in the server queue. */
@OptIn(ExperimentalCoroutinesApi::class)
class RefusedSteeringTest {
    @Before fun setup() { AiAccess.activate("fixture-steer"); AiAccess.grant("fixture-steer") }
    @After fun cleanup() { AiAccess.revoke(); Dispatchers.resetMain() }

    private val queued: Flow<SseEvent> = flow { throw SseClient.Failure.Queued }
    private val dropped: Flow<SseEvent> = flow { throw IOException("connection lost") }
    private val started: Flow<SseEvent> = flowOf(SseEvent(data = """{"type":"start","messageId":"next"}"""))
    private val failed: Flow<SseEvent> = flowOf(SseEvent(data = """{"type":"error","errorText":"No agent"}"""))

    /** What a turn sends before its message is stored, then [rest]. */
    private fun early(rest: Flow<SseEvent>): Flow<SseEvent> = flow {
        for (data in listOf(
            """{"type":"atlas-turn-start","messages":[]}""",
            """{"type":"phase","phase":"request-accepted"}""",
            """{"type":"phase","phase":"saving-turn"}""",
        )) emit(SseEvent(data = data))
        emitAll(rest)
    }
    private val ended: Flow<SseEvent> = flowOf(SseEvent(data = """{"type":"atlas-turn-complete"}"""), SseEvent(data = """{"type":"atlas-stream-done"}"""))

    /** A server whose running turn refuses steering with [code], and answers each queued send in turn. */
    private inner class Server(private val code: String, private vararg val answers: Flow<SseEvent>) {
        val steered = mutableListOf<String>()
        val sent = mutableListOf<Pair<String, String>>()
        val live = Channel<SseEvent>(Channel.UNLIMITED)
        var liveEnded = false
        var liveRequests = 0

        fun steer(text: String): String { steered += text; throw AgentChatApi.Conflict.Other(code, "Refused", 409) }
        fun answer(request: Request): Flow<SseEvent> {
            val body = JsonValue.parse(Buffer().also { request.body!!.writeTo(it) }.readUtf8())!!
            if (body["resume"]?.boolValue == true) {
                liveRequests += 1
                return live.receiveAsFlow().onCompletion { liveEnded = true }
            }
            val message = body["messages"]!!.arrayValue!!.single()
            sent += message["id"]!!.stringValue!! to message["parts"]!!.arrayValue!!.first()["text"]!!.stringValue!!
            assertEquals(true, body["clientCapabilities"]!!["serverQueue"]?.boolValue)
            return answers[sent.size - 1]
        }
        fun detail() = AgentConversationDetail(agentRuntime = "openab", isOwner = true, canRespondToRun = true,
            runtimeState = JsonValue.parse("""{"schemaVersion":2,"phase":"running","actions":{"reply":false,"send":false,"steer":true}}"""))
    }

    private suspend fun TestScope.busyChat(server: Server): ChatSession {
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        val chat = ChatSession("fixture-steer", "team", "chat", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> server.detail() }, readEvents = server::answer,
            steerRuntime = { _, _, _, text -> server.steer(text) }, writeTranscript = { _, _, _, _, _, _ -> null })
        chat.load(); settle()
        ChatSession::class.java.getDeclaredMethod("startTurn", ChatSession.TurnOptions::class.java).apply { isAccessible = true }
            .invoke(chat, ChatSession.TurnOptions("live", explicitResume = true))
        frames(server, """{"type":"start","messageId":"reply"}""", """{"type":"text-start","id":"t"}""", """{"type":"text-delta","id":"t","delta":"Working"}""")
        assertTrue(chat.isStreaming)
        assertTrue("the turn takes no steering", chat.canSteer)
        return chat
    }
    private fun TestScope.settle() { advanceTimeBy(1_000); runCurrent() }
    private fun TestScope.frames(server: Server, vararg data: String) { data.forEach { server.live.trySend(SseEvent(data = it)) }; settle() }
    private fun reply(chat: ChatSession) = chat.messages.flatMap { it.parts }.filterIsInstance<ChatPart.Text>().joinToString("") { it.text }

    @Test fun aRefusedMessageGoesToTheQueueOnce() = runTest {
        val server = Server(UNAVAILABLE, queued)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        assertEquals(listOf("Also this"), server.steered)
        assertEquals(listOf("Also this"), server.sent.map { it.second })
        assertFalse(chat.steeringRetryRequired)
        assertNull(chat.error)
        assertTrue("the server has it now", chat.queued.isEmpty())
        chat.disposeForConsent()
    }

    @Test fun aRetryKeepsTheMessageId() = runTest {
        for (unclear in listOf(dropped, failed, early(dropped), early(failed), early(ended))) {
            val server = Server(UNAVAILABLE, unclear, queued)
            val chat = busyChat(server)
            assertTrue(chat.send("Also this")); settle()
            assertEquals("the text is kept", listOf("Also this"), chat.queued)
            assertTrue(chat.steeringRetryRequired)
            assertEquals("it is not sent again by itself", 1, server.sent.size)
            assertTrue(chat.retryQueued()); settle()
            assertEquals(2, server.sent.size)
            assertEquals("one message, one id", 1, server.sent.toSet().size)
            assertEquals("a refused message is steered once", 1, server.steered.size)
            assertTrue(chat.queued.isEmpty())
            chat.disposeForConsent(); AiAccess.activate("fixture-steer"); AiAccess.grant("fixture-steer")
        }
    }

    @Test fun aMessageTheServerMayHaveCannotBeTakenBack() = runTest {
        for (unclear in listOf(dropped, failed)) {
            val chat = busyChat(Server(UNAVAILABLE, unclear, queued))
            assertTrue(chat.send("Also this")); settle()
            assertFalse("it may run anyway", chat.canTakeQueued(0))
            chat.removeQueued(0)
            assertEquals(listOf("Also this"), chat.queued)
            assertTrue("Retry settles it", chat.retryQueued()); settle()
            assertTrue(chat.queued.isEmpty())
            chat.disposeForConsent(); AiAccess.activate("fixture-steer"); AiAccess.grant("fixture-steer")
        }
    }

    @Test fun aMessageTheQueueRefusesCanBeTakenBack() = runTest {
        val chat = busyChat(Server(UNAVAILABLE, flow { throw AgentChatApi.Conflict.Other("team_end_to_end_encrypted", "Refused", 409) }))
        assertTrue(chat.send("Also this")); settle()
        assertTrue(chat.steeringRetryRequired)
        assertTrue(chat.canTakeQueued(0))
        chat.removeQueued(0)
        assertTrue(chat.queued.isEmpty())
        chat.disposeForConsent()
    }

    @Test fun aTurnThatStartsTakesTheMessageOnceItIsStored() = runTest {
        val rest = Channel<SseEvent>(Channel.UNLIMITED)
        val server = Server(UNAVAILABLE, early(rest.receiveAsFlow()))
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        assertEquals("not stored yet", listOf("Also this"), chat.queued)
        rest.trySend(SseEvent(data = """{"type":"start","messageId":"next"}""")); settle()
        assertTrue("the server has it now", chat.queued.isEmpty())
        assertNull(chat.error)
        chat.disposeForConsent()
    }

    @Test fun aTurnStoppedBeforeItStoresTheMessageOffersRetry() = runTest {
        val paused = flowOf(SseEvent(data = """{"type":"atlas-turn-paused","reason":"shutdown"}"""), SseEvent(data = """{"type":"atlas-stream-done"}"""))
        val chat = busyChat(Server(UNAVAILABLE, early(paused)))
        assertTrue(chat.send("Also this")); settle()
        assertEquals("the text is kept", listOf("Also this"), chat.queued)
        assertTrue(chat.steeringRetryRequired)
        chat.disposeForConsent()
    }

    @Test fun aTurnThatStaysSilentOffersRetry() = runTest {
        val server = Server(UNAVAILABLE, early(Channel<SseEvent>().receiveAsFlow()))
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        assertFalse(chat.steeringRetryRequired)
        advanceTimeBy(30_000); runCurrent()
        assertEquals("the text is kept", listOf("Also this"), chat.queued)
        assertTrue(chat.steeringRetryRequired)
        assertNotNull(chat.error)
        chat.disposeForConsent()
    }

    @Test fun messagesKeepTheirOrder() = runTest {
        val server = Server(UNAVAILABLE, queued, queued, queued)
        val chat = busyChat(server)
        for (text in listOf("first", "second", "third")) assertTrue(chat.send(text))
        settle()
        assertEquals("nothing overtakes the refused message", listOf("first"), server.steered)
        assertEquals(listOf("first", "second", "third"), server.sent.map { it.second })
        assertEquals("each message has its own id", 3, server.sent.map { it.first }.toSet().size)
        assertTrue(chat.queued.isEmpty())
        chat.disposeForConsent()
    }

    @Test fun theLiveStreamGoesOn() = runTest {
        for (answer in listOf(queued, started, dropped, early(started))) {
            val server = Server(UNAVAILABLE, answer)
            val chat = busyChat(server)
            assertTrue(chat.send("Also this")); settle()
            assertEquals(1, server.sent.size)
            assertFalse("the stream was cut", server.liveEnded)
            assertTrue(chat.isStreaming)
            frames(server, """{"type":"text-delta","id":"t","delta":" on it"}""")
            assertTrue("later output is missing", reply(chat).contains("Working on it"))
            assertEquals("the stream was opened again", 1, server.liveRequests)
            chat.disposeForConsent(); AiAccess.activate("fixture-steer"); AiAccess.grant("fixture-steer")
        }
    }

    @Test fun anotherConflictDoesNotFallBack() = runTest {
        val server = Server("team_end_to_end_encrypted")
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        assertTrue(server.sent.isEmpty())
        assertTrue(chat.steeringRetryRequired)
        assertNotNull(chat.error)
        assertEquals(listOf("Also this"), chat.queued)
        chat.disposeForConsent()
    }

    private companion object { const val UNAVAILABLE = "runtime_steering_unavailable" }
}
