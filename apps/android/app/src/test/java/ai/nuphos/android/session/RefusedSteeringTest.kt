package ai.nuphos.android.session

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SseClient
import ai.nuphos.android.data.SseEvent
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.vault.TeamKeys
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import okhttp3.Request
import okio.Buffer
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder

/** A message sent while the agent is busy, and refused by the running turn, waits in the server queue. */
@OptIn(ExperimentalCoroutinesApi::class)
class RefusedSteeringTest {
    @get:Rule val folder = TemporaryFolder()
    /** What the app keeps on the device from one launch to the next. */
    private val device by lazy { LaunchChats(folder.newFolder("launch-chats")) }

    @Before fun setup() { AiAccess.activate("fixture-steer"); AiAccess.grant("fixture-steer") }
    /** Waits for every chat to stop: one may still write to the device, and comes back to the main thread for it. */
    @After fun cleanup() {
        AiAccess.revoke()
        val until = System.nanoTime() + 10_000_000_000
        for (work in opened) {
            work.cancel()
            while (!work.isCompleted) {
                check(System.nanoTime() < until) { "a chat did not stop" }
                clock?.runCurrent(); Thread.sleep(1)
            }
        }
        Dispatchers.resetMain()
    }
    private val opened = mutableListOf<Job>()
    private var clock: TestCoroutineScheduler? = null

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
        var offline = false
        var running = true
        var waiting = emptyList<String>()
        /** The whole chat; a read returns up to 100 messages of it. */
        var stored = listOf(ChatMessage.user("Start"))
        var pagesFail = false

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
        /** The server has the message it was last sent. */
        fun stores() { stored = stored + ChatMessage.user(sent.last().second).copy(id = sent.last().first) }
        fun goesOn(messages: Int) { stored = stored + (1..messages).map { ChatMessage.user("Later $it") } }
        fun queue(): AgentChatApi.Queue {
            if (offline) throw IOException("offline")
            return AgentChatApi.Queue(waiting.map { AgentChatApi.QueuedMessage(it, true, "") })
        }
        fun detail() = if (offline) throw IOException("offline") else AgentConversationDetail(agentRuntime = "openab", isOwner = true, canRespondToRun = true,
            messages = stored.takeLast(100), messagesFirstIndex = maxOf(0, stored.size - 100), activeRun = AgentConversationDetail.ActiveRun("live").takeIf { running },
            runtimeState = JsonValue.parse("""{"schemaVersion":2,"phase":"running","actions":{"reply":false,"send":false,"steer":true}}"""))
        fun before(index: Int): AgentConversationDetail {
            if (offline || pagesFail) throw IOException("no page")
            val first = maxOf(0, index - 100)
            return AgentConversationDetail(messages = stored.subList(first, index), messagesFirstIndex = first)
        }
    }

    private suspend fun TestScope.openChat(server: Server): ChatSession {
        if (clock == null) { clock = testScheduler; Dispatchers.setMain(StandardTestDispatcher(testScheduler)) }
        val chat = ChatSession("fixture-steer", "team", "chat", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> server.detail() }, readEvents = server::answer,
            readBefore = { _, _, _, index -> server.before(index) },
            steerRuntime = { _, _, _, text -> server.steer(text) }, writeTranscript = { _, _, _, _, _, _ -> null }, kept = device)
        opened += (ChatSession::class.java.getDeclaredField("scope").apply { isAccessible = true }.get(chat) as CoroutineScope).coroutineContext.job
        val queue: suspend () -> AgentChatApi.Queue = { server.queue() }
        ServerQueueStore::class.java.getDeclaredField("read").apply { isAccessible = true }.set(chat.serverQueue, queue)
        chat.activateQueue { true }
        // A write to the device takes real time, and the clock here must not run on meanwhile.
        val load = launch(Dispatchers.Main) { chat.load() }
        while (!load.isCompleted) { runCurrent(); Thread.sleep(1) }
        settle()
        return chat
    }
    private suspend fun TestScope.busyChat(server: Server): ChatSession {
        val chat = openChat(server)
        frames(server, """{"type":"start","messageId":"reply"}""", """{"type":"text-start","id":"t"}""", """{"type":"text-delta","id":"t","delta":"Working"}""")
        assertTrue(chat.isStreaming)
        assertTrue("the turn takes no steering", chat.canSteer)
        return chat
    }
    /** The chat is on screen for this long, and reads the server as it does there. */
    private fun TestScope.onScreen(chat: ChatSession, millis: Long) {
        val reads = launch(Dispatchers.Main) { chat.pollWhileIdle() }
        repeat((millis / 1_000).toInt()) {
            advanceTimeBy(1_000); runCurrent()
            // The same for each read here.
            while (reads.children.any()) { while (reads.children.any()) Thread.sleep(1); Thread.sleep(1); runCurrent() }
        }
        reads.cancel(); runCurrent()
    }
    private fun relaunch(chat: ChatSession) { chat.disposeForConsent(); AiAccess.activate("fixture-steer"); AiAccess.grant("fixture-steer") }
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
            relaunch(chat)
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
            relaunch(chat)
        }
    }

    @Test fun aLostAnswerIsSettledByTheNextRead() = runTest {
        for (inQueue in listOf(true, false)) {
            val server = Server(UNAVAILABLE, dropped)
            val chat = busyChat(server)
            assertTrue(chat.send("Also this")); settle()
            assertFalse(chat.canTakeQueued(0))
            if (inQueue) server.waiting = listOf(server.sent.single().first) else server.stores()
            onScreen(chat, 40_000)
            assertTrue("the server has it", chat.queued.isEmpty())
            assertFalse(chat.steeringRetryRequired)
            assertNull(chat.error)
            assertEquals("it is sent once", 1, server.sent.size)
            relaunch(chat)
        }
    }

    @Test fun retryDoesNotSendAMessageThatArrived() = runTest {
        val server = Server(UNAVAILABLE, dropped)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.stores()
        assertTrue(chat.retryQueued()); settle()
        assertTrue("the server has it", chat.queued.isEmpty())
        assertFalse(chat.steeringRetryRequired)
        assertEquals("it would run twice", 1, server.sent.size)
        chat.disposeForConsent()
    }

    @Test fun aMessageTheServerNeverStoredCanBeTakenBack() = runTest {
        val server = Server(UNAVAILABLE, dropped)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.offline = true
        onScreen(chat, 3_600_000)
        assertFalse("offline, nothing is known", chat.canTakeQueued(0))
        server.offline = false
        onScreen(chat, 40_000)
        assertFalse("a turn that runs may still store it", chat.canTakeQueued(0))
        server.running = false
        onScreen(chat, 40_000)
        assertEquals("the text is kept", listOf("Also this"), chat.queued)
        assertTrue("nothing has it", chat.canTakeQueued(0))
        assertTrue("Retry is still there", chat.steeringRetryRequired)
        chat.removeQueued(0)
        assertTrue(chat.queued.isEmpty())
        assertEquals("it is not sent by itself", 1, server.sent.size)
        relaunch(chat)
        assertTrue("it does not come back", openChat(server).queued.isEmpty())
    }

    @Test fun retryFindsAMessageOnAnOlderPage() = runTest {
        val server = Server(UNAVAILABLE, dropped, queued)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.stores(); server.goesOn(150)
        assertTrue(chat.retryQueued()); settle()
        assertEquals("it would run twice", 1, server.sent.size)
        assertTrue("the server has it", chat.queued.isEmpty())
        assertFalse(chat.steeringRetryRequired)
        chat.disposeForConsent()
    }

    @Test fun olderPagesShowThatAMessageWasNeverStored() = runTest {
        val server = Server(UNAVAILABLE, dropped, queued)
        server.goesOn(300)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.goesOn(150); server.running = false
        onScreen(chat, 40_000)
        assertTrue("the pages reach back past its first send", chat.canTakeQueued(0))
        assertEquals("it is not sent by itself", 1, server.sent.size)
        assertTrue(chat.retryQueued()); settle()
        assertEquals("Retry sends it once, with its id", listOf(server.sent[0], server.sent[0]), server.sent)
        assertTrue(chat.queued.isEmpty())
        chat.disposeForConsent()
    }

    @Test fun aPageThatFailsProvesNothing() = runTest {
        val server = Server(UNAVAILABLE, dropped, queued)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.goesOn(150); server.running = false; server.pagesFail = true
        onScreen(chat, 40_000)
        assertFalse(chat.canTakeQueued(0))
        assertTrue(chat.retryQueued()); settle()
        assertEquals("nothing is sent", 1, server.sent.size)
        assertFalse(chat.canTakeQueued(0))
        assertNotNull(chat.error)
        server.pagesFail = false
        assertTrue("Retry reads again", chat.retryQueued()); settle()
        assertEquals(2, server.sent.size)
        assertTrue(chat.queued.isEmpty())
        chat.disposeForConsent()
    }

    @Test fun aChatThatGrewPastThePageLimitProvesNothing() = runTest {
        val server = Server(UNAVAILABLE, dropped, queued)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.goesOn(1_500); server.running = false
        onScreen(chat, 40_000)
        assertFalse(chat.canTakeQueued(0))
        assertTrue(chat.retryQueued()); settle()
        assertEquals("nothing is sent", 1, server.sent.size)
        assertFalse(chat.canTakeQueued(0))
        assertTrue("Retry stays", chat.steeringRetryRequired)
        chat.disposeForConsent()
    }

    @Test fun aRequestMayStillStoreItsMessageForAWhile() = runTest {
        val server = Server(UNAVAILABLE, dropped)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        server.running = false
        onScreen(chat, 20_000)
        assertFalse(chat.canTakeQueued(0))
        onScreen(chat, 20_000)
        assertTrue(chat.canTakeQueued(0))
        chat.disposeForConsent()
    }

    @Test fun aClosedAppKeepsTheMessage() = runTest {
        val silent: Flow<SseEvent> = Channel<SseEvent>().receiveAsFlow()
        for (unclear in listOf(silent, dropped)) for (arrived in listOf(true, false)) {
            val server = Server(UNAVAILABLE, unclear, queued, queued)
            val chat = busyChat(server)
            assertTrue(chat.send("Also this")); assertTrue(chat.send("And that")); settle()
            assertEquals(1, server.sent.size)
            relaunch(chat)
            if (arrived) server.stores()
            val again = openChat(server)
            if (arrived) assertEquals("the read settles the first, and the next one follows", listOf("Also this", "And that"), server.sent.map { it.second })
            else {
                assertEquals("the texts are kept", listOf("Also this", "And that"), again.queued)
                assertFalse("it may have arrived", again.canTakeQueued(0))
                assertTrue(again.steeringRetryRequired)
                assertTrue(again.retryQueued()); settle()
                assertEquals("the message keeps its id", server.sent[0], server.sent[1])
                assertEquals("And that", server.sent[2].second)
            }
            assertTrue(again.queued.isEmpty())
            relaunch(again)
            assertTrue("nothing waits any more", openChat(server).queued.isEmpty())
        }
    }

    @Test fun aClosedAppGivesBackAMessageTheServerNeverStored() = runTest {
        val server = Server(UNAVAILABLE, dropped)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        relaunch(chat)
        server.running = false
        val again = openChat(server)
        assertFalse(again.canTakeQueued(0))
        onScreen(again, 40_000)
        assertEquals("the text is kept", listOf("Also this"), again.queued)
        assertTrue(again.canTakeQueued(0))
        again.disposeForConsent()
    }

    @Test fun anEncryptedTeamsMessageIsNotWrittenToTheDevice() = runTest {
        val chat = busyChat(Server(UNAVAILABLE, dropped))
        assertTrue(chat.send("Also this")); settle()
        assertNotNull(device.waiting("fixture-steer", "chat"))
        TeamKeys.markEncrypted("team")
        try {
            assertTrue(chat.send("And that")); settle()
            assertEquals(listOf("Also this", "And that"), chat.queued)
            assertNull(device.waiting("fixture-steer", "chat"))
            chat.disposeForConsent()
        } finally { TeamKeys.identityReset() }
    }

    @Test fun signingOutForgetsTheMessage() = runTest {
        val server = Server(UNAVAILABLE, dropped)
        val chat = busyChat(server)
        assertTrue(chat.send("Also this")); settle()
        relaunch(chat)
        device.forget("fixture-steer")
        assertTrue(openChat(server).queued.isEmpty())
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
            relaunch(chat); device.forget("fixture-steer")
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
