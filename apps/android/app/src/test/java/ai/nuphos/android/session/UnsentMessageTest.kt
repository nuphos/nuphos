package ai.nuphos.android.session

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SseClient
import ai.nuphos.android.data.SseEvent
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import okhttp3.Request
import okio.Buffer
import org.junit.*
import org.junit.Assert.*
import java.io.IOException

/** A message whose send failed is offered again as not sent, but only once the server is known not to have it. */
@OptIn(ExperimentalCoroutinesApi::class)
class UnsentMessageTest {
    @Before fun setup() { AiAccess.activate(TOKEN); AiAccess.grant(TOKEN) }
    @After fun cleanup() { AiAccess.revoke(); Dispatchers.resetMain() }

    /** Where the server put a message it took without the phone hearing of it. */
    private enum class Took { Nowhere, Chat, Queue }

    private class Server(val runtime: String?) {
        var offline = false
        /** The answer to a send while the server is reachable. */
        var fails = false
        /** A send gets no answer at all. */
        var hangs = false
        var queueFails = false
        var pagesFail = false
        var took = Took.Nowhere
        var stored = (1..4).map { said("m$it", if (it % 2 == 1) ChatMessage.Role.User else ChatMessage.Role.Assistant) }
        var waiting = emptyList<String>()
        var run: String? = null
        /** The other run has started its reply and is still at it. */
        var runGoesOn = false
        /** Ends the run that goes on. */
        var runEnds = CompletableDeferred<Unit>()
        /** The stream of the last send, which is also the stream of its own run once its turn comes. */
        var ownStream: String? = null
        /** The ids of the messages in each request to follow a run. */
        val followed = mutableListOf<List<String>>()
        val sent = mutableListOf<String>()
        var window = 100

        fun grows(messages: Int) {
            stored = stored + (1..messages).map { said("later$it", if (it % 2 == 1) ChatMessage.Role.User else ChatMessage.Role.Assistant) }
        }
        fun answer(request: Request): Flow<SseEvent> {
            val body = JsonValue.parse(Buffer().also { request.body!!.writeTo(it) }.readUtf8())!!
            if (offline) return flow { throw IOException("offline") }
            // What the backend answers to a resume of a stream it does not know.
            if (body["resume"]?.boolValue == true) return if (body["streamId"]?.stringValue == run) {
                followed += body["messages"]!!.arrayValue!!.map { it["id"]!!.stringValue!! }
                if (run == ownStream) goingOn(sent.last(), TEXT, "answer") else if (runGoesOn) goingOn("later1", "later1", "other") else reply("other")
            } else
                sse("""{"type":"error","errorCode":"stream_unresumable","errorText":"Gone"}""", """{"type":"atlas-stream-done"}""")
            val message = body["messages"]!!.arrayValue!!.last { it["role"]?.stringValue == "user" }
            val id = message["id"]!!.stringValue!!
            sent += id
            ownStream = body["streamId"]?.stringValue
            val takes = !fails || took == Took.Chat
            val text = message["parts"]!!.arrayValue!!.first()["text"]!!.stringValue!!
            if (takes && stored.none { it.id == id }) stored = stored + ChatMessage.user(text).copy(id = id)
            if (fails && took == Took.Queue) waiting = waiting + id
            if (fails) return flow { throw SseClient.Failure.BadStatus(500, UNCLEAR, UNCLEAR) }
            if (hangs) return flow { awaitCancellation() }
            stored = stored + said("reply", ChatMessage.Role.Assistant)
            return reply("reply")
        }
        private fun reply(id: String) = sse("""{"type":"start","messageId":"$id"}""", """{"type":"text-start","id":"t"}""",
            """{"type":"text-delta","id":"t","delta":"$id"}""", """{"type":"text-end","id":"t"}""",
            """{"type":"atlas-turn-complete"}""", """{"type":"atlas-stream-done"}""")
        private fun goingOn(asked: String, text: String, answer: String) = flow {
            for (frame in listOf("""{"type":"atlas-turn-start","messages":[{"id":"$asked","role":"user","parts":[{"type":"text","text":"$text"}]}]}""",
                """{"type":"start","messageId":"$answer"}""", """{"type":"text-start","id":"t"}""",
                """{"type":"text-delta","id":"t","delta":"$answer"}""")) emit(SseEvent(data = frame))
            runEnds.await()
            for (frame in listOf("""{"type":"text-end","id":"t"}""", """{"type":"atlas-turn-complete"}""", """{"type":"atlas-stream-done"}"""))
                emit(SseEvent(data = frame))
        }
        private fun sse(vararg frames: String): Flow<SseEvent> = flowOf(*frames.map { SseEvent(data = it) }.toTypedArray())

        fun detail(): AgentConversationDetail {
            if (offline) throw IOException("offline")
            return AgentConversationDetail(agentRuntime = runtime, isOwner = true, canManage = true, messages = stored.takeLast(window),
                messagesFirstIndex = maxOf(0, stored.size - window), activeRun = run?.let { AgentConversationDetail.ActiveRun(it) },
                runtimeState = runtime?.let { JsonValue.parse("""{"schemaVersion":2,"phase":"idle","actions":{"send":true}}""") })
        }
        fun before(index: Int): AgentConversationDetail {
            if (offline || pagesFail) throw IOException("no page")
            val first = maxOf(0, index - window)
            return AgentConversationDetail(messages = stored.subList(first, index), messagesFirstIndex = first)
        }
        fun queue(): AgentChatApi.Queue {
            if (offline || queueFails) throw IOException("no queue")
            return AgentChatApi.Queue(waiting.map { AgentChatApi.QueuedMessage(it, true, "") })
        }
    }

    private fun chat(server: Server, check: suspend TestScope.(ChatSession) -> Unit) = runTest {
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        val chat = ChatSession(TOKEN, "team", "chat", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> server.detail() }, readEvents = server::answer,
            readBefore = { _, _, _, index -> server.before(index) },
            // What the backend answers when it keeps the transcript itself. Offline it answers nothing: the app only
            // logs a failed write, and android.util.Log throws in unit tests.
            writeTranscript = { _, _, _, _, _, _ -> if (server.offline) null else "server_authoritative" })
        val queue: suspend () -> AgentChatApi.Queue = { server.queue() }
        val remove: suspend (String) -> AgentChatApi.QueueRecall = { server.waiting = server.waiting - it; AgentChatApi.QueueRecall(TEXT) }
        // The server gives a message that joins the running turn a new id.
        val steer: suspend (AgentChatApi.QueuedMessage) -> Unit = { server.waiting = server.waiting - it.id }
        val canSteer = { true }
        for ((name, answer) in mapOf<String, Any>("read" to queue, "remove" to remove, "steer" to steer, "canSteer" to canSteer))
            ServerQueueStore::class.java.getDeclaredField(name).apply { isAccessible = true }.set(chat.serverQueue, answer)
        chat.load(); pass(1_000)
        // The chat stays on screen.
        val reads = launch(Dispatchers.Main) { chat.pollWhileIdle() }
        try { check(chat) } finally { reads.cancel(); chat.disposeForConsent(); runCurrent() }
    }
    private fun TestScope.pass(millis: Long) { advanceTimeBy(millis); runCurrent() }
    private fun TestScope.send(chat: ChatSession, text: String = TEXT) {
        assertTrue("the message could not be sent", chat.send(text))
        pass(2_000)
    }
    /** Sends with no network, which comes back after [millis]. */
    private fun TestScope.sendOffline(server: Server, chat: ChatSession, millis: Long) {
        server.offline = true
        send(chat); pass(millis)
        server.offline = false
    }

    private fun assertNotSent(chat: ChatSession) {
        assertEquals("the message is not offered again", TEXT, chat.rejectedSubmission?.text)
        assertFalse("Check delivery is still asked for", chat.runtimeRecoveryRequired)
        assertEquals("the message is shown twice", 0, chat.messages.count { it.text == TEXT })
        assertNull(chat.error)
        assertTrue(chat.canRetryRejected)
    }
    /** [shown]: how often the message is among the chat's messages. */
    private fun assertUnconfirmed(chat: ChatSession, shown: Int = 1) {
        assertNull("a message the server may have is called not sent", chat.rejectedSubmission)
        assertTrue(chat.runtimeRecoveryRequired)
        assertEquals("the message is not on screen once", shown, chat.messages.count { it.text == TEXT })
    }

    @Test fun aMessageStaysOnScreenUntilItIsSettled() {
        for (runtime in listOf("codex", null)) {
            val server = Server(runtime).apply { fails = true }
            chat(server) { chat ->
                send(chat)
                repeat(25) { second ->
                    // Someone else goes on with the chat meanwhile.
                    if (second == 10) server.grows(2)
                    pass(1_000)
                    assertUnconfirmed(chat)
                    assertEquals("the message is not the last one", TEXT, chat.messages.last().text)
                }
                assertTrue("the server's messages are not shown", chat.messages.any { it.id == "later2" })
                pass(20_000)
                assertNotSent(chat)
            }
            again()
        }
    }

    @Test fun anotherRunIsShownBeforeTheMessage() {
        val server = Server("codex").apply { fails = true }
        chat(server) { chat ->
            send(chat)
            server.grows(1)
            server.run = "another-run"; server.runGoesOn = true
            pass(10_000)
            assertTrue("the other run is not followed", chat.isStreaming)
            assertEquals(listOf("m1", "m2", "m3", "m4", "later1", "other", server.sent.single()), chat.messages.map { it.id })
            assertFalse("following a run hands over the message", server.followed.flatten().contains(server.sent.single()))
        }
    }

    @Test fun aMessageSentOfflineIsNotSentOnceTheServerIsRead() {
        for (runtime in listOf("codex", null)) {
            val server = Server(runtime)
            chat(server) { chat ->
                sendOffline(server, chat, 150_000)
                assertUnconfirmed(chat)
                // Someone else went on with the chat meanwhile.
                server.grows(4)
                pass(5_000)
                assertNotSent(chat)
                assertTrue("the server's messages are not shown", chat.messages.any { it.id == "later4" })
            }
            again()
        }
    }

    @Test fun aShortTimeOfflineDoesNotLoseTheMessage() {
        val server = Server("codex")
        chat(server) { chat ->
            sendOffline(server, chat, 10_000)
            pass(40_000)
            assertNotSent(chat)
        }
    }

    @Test fun checkDeliveryDoesNotLoseTheMessage() {
        val server = Server("codex").apply { fails = true }
        chat(server) { chat ->
            send(chat)
            assertTrue(chat.recoverRuntime()); pass(5_000)
            assertUnconfirmed(chat)
            pass(40_000)
            assertNotSent(chat)
        }
    }

    @Test fun retryStoresTheMessageOnceWithTheSameId() {
        for (runtime in listOf("codex", null)) {
            val server = Server(runtime).apply { fails = true }
            chat(server) { chat ->
                send(chat); pass(40_000)
                assertNotSent(chat)
                server.fails = false
                chat.retryRejected(); pass(5_000)
                assertEquals("one message, one id", 1, server.sent.toSet().size)
                assertEquals(1, server.stored.count { it.text == TEXT })
                assertEquals(1, chat.messages.count { it.text == TEXT })
                assertNull(chat.rejectedSubmission)
                assertFalse(chat.runtimeRecoveryRequired)
            }
            again()
        }
    }

    @Test fun editGivesTheTextBack() {
        val server = Server("codex").apply { fails = true }
        chat(server) { chat ->
            send(chat); pass(40_000)
            assertNotSent(chat)
            server.fails = false
            assertEquals(TEXT, chat.editRejected()?.text)
            assertNull(chat.rejectedSubmission)
            send(chat, "Changed"); pass(5_000)
            assertEquals("a changed message is a new one", 2, server.sent.toSet().size)
            assertEquals(1, server.stored.count { it.text == "Changed" })
            assertEquals(0, server.stored.count { it.text == TEXT })
        }
    }

    @Test fun aMessageInTheChatIsNotCalledUnsent() {
        for (runtime in listOf("codex", null)) {
            val server = Server(runtime).apply { fails = true; took = Took.Chat }
            chat(server) { chat ->
                send(chat); pass(80_000)
                assertUnconfirmed(chat)
                assertEquals(1, chat.messages.count { it.text == TEXT })
            }
            again()
        }
    }

    @Test fun aMessageOnAnOlderPageIsNotCalledUnsent() {
        val server = Server("codex").apply { fails = true; took = Took.Chat; window = 4 }
        chat(server) { chat ->
            assertTrue(chat.send(TEXT)); runCurrent()
            assertEquals("the request did not go out first", 1, server.sent.size)
            server.grows(10)
            pass(80_000)
            // Its place is before the messages that are shown.
            assertUnconfirmed(chat, shown = 0)
        }
    }

    @Test fun aMessageInTheServerQueueIsNotCalledUnsent() {
        val server = Server("codex").apply { fails = true; took = Took.Queue }
        chat(server) { chat ->
            chat.activateQueue { true }
            send(chat); chat.serverQueue.refresh(); pass(5_000)
            assertEquals("the queue does not show it", server.sent, chat.serverQueue.items.map { it.id })
            assertUnconfirmed(chat, shown = 0)
            pass(75_000)
            assertUnconfirmed(chat, shown = 0)
            // Its turn comes.
            server.stored = server.stored + ChatMessage.user(TEXT).copy(id = server.sent.single())
            server.waiting = emptyList()
            chat.serverQueue.refresh(); pass(5_000)
            assertUnconfirmed(chat)
        }
    }

    @Test fun aQueueReadWhileAnotherRunIsFollowedLeavesOneCopy() {
        val server = Server("codex").apply { fails = true; took = Took.Queue }
        chat(server) { chat ->
            chat.activateQueue { true }
            send(chat)
            val id = server.sent.single()
            server.grows(1)
            server.run = "another-run"; server.runGoesOn = true
            pass(10_000)
            assertTrue("the other run is not followed", chat.isStreaming)
            // The chat was read, the queue was not yet.
            assertUnconfirmed(chat)
            server.waiting = listOf("another-message")
            chat.serverQueue.refresh(); runCurrent()
            assertUnconfirmed(chat)
            server.waiting = listOf("another-message", id)
            chat.serverQueue.refresh(); runCurrent()
            assertEquals(listOf("another-message", id), chat.serverQueue.items.map { it.id })
            assertUnconfirmed(chat, shown = 0)
            assertEquals(listOf("m1", "m2", "m3", "m4", "later1", "other"), chat.messages.map { it.id })
            // It left the queue, and the chat is not read again while the run goes on.
            server.waiting = emptyList()
            chat.serverQueue.refresh(); runCurrent()
            assertUnconfirmed(chat)
            assertEquals("the message is not the last one", id, chat.messages.last().id)
            assertTrue("the other run is no longer followed", chat.isStreaming)
            assertEquals("the message was sent again", listOf(id), server.sent)
            assertFalse("following a run hands over the message", server.followed.flatten().contains(id))
        }
    }

    @Test fun aQueuedMessageThePersonMovesIsSettled() {
        for (taken in listOf(true, false)) {
            val server = Server("codex").apply { fails = true; took = Took.Queue }
            chat(server) { chat ->
                chat.activateQueue { true }
                send(chat)
                val id = server.sent.single()
                server.waiting = listOf("another-message", id)
                chat.serverQueue.refresh(); pass(5_000)
                suspend fun move(message: String) = if (taken) chat.serverQueue.take(message) else chat.serverQueue.sendIntoTurn(message)
                move("another-message")
                assertUnconfirmed(chat, shown = 0)
                move(id)
                assertEquals(emptyList<String>(), server.waiting)
                pass(80_000)
                assertNull("a message the server had is called not sent", chat.rejectedSubmission)
                assertFalse("Check delivery is still asked for", chat.runtimeRecoveryRequired)
                assertEquals("the message is still shown", 0, chat.messages.count { it.text == TEXT })
                assertNull(chat.error)
                assertEquals("the message was sent again", listOf(id), server.sent)
            }
            again()
        }
    }

    @Test fun aQueuedMessageMovedOnAnotherDeviceIsNotCalledUnsent() {
        val server = Server("codex").apply { fails = true; took = Took.Queue }
        chat(server) { chat ->
            chat.activateQueue { true }
            send(chat); chat.serverQueue.refresh(); pass(5_000)
            server.waiting = emptyList()
            chat.serverQueue.refresh(); pass(80_000)
            assertUnconfirmed(chat)
        }
    }

    @Test fun aRequestStillOnItsWayIsWaitedFor() {
        val server = Server("codex").apply { fails = true }
        chat(server) { chat ->
            send(chat); pass(10_000)
            assertUnconfirmed(chat)
            server.stored = server.stored + ChatMessage.user(TEXT).copy(id = server.sent.single())
            server.grows(1)
            pass(80_000)
            assertUnconfirmed(chat)
            assertEquals("the server's order is not kept", server.stored.map { it.id }, chat.messages.map { it.id })
        }
    }

    @Test fun aServerThatCannotBeReadSettlesNothing() {
        for (queue in listOf(true, false)) {
            val server = Server("codex").apply { fails = true; window = 4 }
            chat(server) { chat ->
                assertTrue(chat.send(TEXT)); runCurrent()
                assertEquals("the request did not go out first", 1, server.sent.size)
                server.grows(10)
                if (queue) server.queueFails = true else server.pagesFail = true
                pass(80_000)
                assertUnconfirmed(chat)
                server.queueFails = false; server.pagesFail = false
                pass(40_000)
                assertNotSent(chat)
            }
            again()
        }
    }

    @Test fun anotherRunDoesNotTakeTheMessageAway() {
        val server = Server("codex").apply { fails = true }
        chat(server) { chat ->
            send(chat)
            server.run = "another-run"
            pass(10_000)
            server.run = null
            pass(40_000)
            assertNotSent(chat)
        }
    }

    @Test fun aSendCancelledToFollowAnotherRunIsStillWaitedFor() {
        for (arrives in listOf(true, false)) {
            val server = Server("codex").apply { hangs = true }
            chat(server) { chat ->
                send(chat)
                val id = server.sent.single()
                // The request has not stored the message yet when another run takes its place.
                val stored = server.stored.last()
                server.stored = server.stored.dropLast(1)
                server.run = "another-run"
                pass(10_000)
                server.run = null
                pass(5_000)
                assertUnconfirmed(chat)
                if (arrives) server.stored = server.stored + stored
                pass(40_000)
                if (arrives) {
                    assertNull("a message the server has is called not sent", chat.rejectedSubmission)
                    assertEquals(listOf(id), chat.messages.filter { it.text == TEXT }.map { it.id })
                } else assertNotSent(chat)
            }
            again()
        }
    }

    /** The message waits in the server's queue behind another run, which this chat follows. Returns its id. */
    private suspend fun TestScope.waitBehindAnotherRun(server: Server, chat: ChatSession): String {
        chat.activateQueue { true }
        send(chat); chat.serverQueue.refresh(); pass(5_000)
        server.grows(1)
        server.run = "another-run"; server.runGoesOn = true
        pass(10_000)
        assertTrue("the other run is not followed", chat.isStreaming)
        assertEquals(server.sent, chat.serverQueue.items.map { it.id })
        return server.sent.single()
    }
    /** The run it waited behind ends, and [next] is what the server does then. */
    private fun TestScope.otherRunEnds(server: Server, next: () -> Unit) = runEnds(server, "other", next)
    /** As on the server, the [answer] is stored before the run's stream ends. */
    private fun TestScope.runEnds(server: Server, answer: String, next: () -> Unit) {
        server.stored = server.stored + said(answer, ChatMessage.Role.Assistant)
        next()
        val ended = server.runEnds
        server.runEnds = CompletableDeferred()
        ended.complete(Unit); runCurrent()
    }
    /** For [millis], in short steps: no delivery to check, and the message is in the chat or in the queue. */
    private fun TestScope.assertNothingToCheck(chat: ChatSession, id: String, millis: Long) {
        for (at in 0..millis step 50) {
            assertFalse("Check delivery is asked for after $at ms", chat.runtimeRecoveryRequired)
            assertNull(chat.rejectedSubmission)
            val shown = chat.messages.count { it.id == id }
            assertTrue("the message is in the chat $shown times after $at ms", shown <= 1)
            assertTrue("the message is gone after $at ms", shown == 1 || chat.serverQueue.items.any { it.id == id })
            pass(50)
        }
    }

    @Test fun aQueuedMessageWhoseTurnComesHasNoDeliveryToCheck() {
        val server = Server("codex").apply { fails = true; took = Took.Queue }
        chat(server) { chat ->
            val id = waitBehindAnotherRun(server, chat)
            // The server keeps it in its queue until its own run says something.
            otherRunEnds(server) { server.stored = server.stored + ChatMessage.user(TEXT).copy(id = id); server.run = server.ownStream }
            assertNothingToCheck(chat, id, 10_000)
            assertTrue("its own run is not followed", chat.isStreaming && chat.messages.any { it.id == "answer" })
            runEnds(server, "answer") { server.waiting = emptyList(); server.run = null }
            chat.serverQueue.refresh()
            assertNothingToCheck(chat, id, 10_000)
            assertEquals(server.stored.map { it.id }, chat.messages.map { it.id })
            assertEquals("the message was sent again", listOf(id), server.sent)
        }
    }

    @Test fun aMessageThatLeavesTheQueueStaysUntilTheChatHasIt() {
        val server = Server("codex").apply { fails = true; took = Took.Queue }
        chat(server) { chat ->
            val id = waitBehindAnotherRun(server, chat)
            otherRunEnds(server) { server.run = null }
            assertNothingToCheck(chat, id, 5_000)
            // A server that cannot be read for a while says nothing new.
            server.queueFails = true
            assertNothingToCheck(chat, id, 5_000)
            server.queueFails = false
            server.waiting = emptyList()
            server.stored = server.stored + ChatMessage.user(TEXT).copy(id = id)
            chat.serverQueue.refresh()
            assertNothingToCheck(chat, id, 5_000)
            assertEquals(server.stored.map { it.id }, chat.messages.map { it.id })
        }
    }

    @Test fun aQueuedMessageTheServerLostHasADeliveryToCheck() {
        val server = Server("codex").apply { fails = true; took = Took.Queue }
        chat(server) { chat ->
            val id = waitBehindAnotherRun(server, chat)
            otherRunEnds(server) { server.run = null }
            assertNothingToCheck(chat, id, 5_000)
            server.waiting = emptyList()
            chat.serverQueue.refresh(); pass(5_000)
            assertUnconfirmed(chat)
            pass(80_000)
            assertUnconfirmed(chat)
        }
    }

    /** Leaves room for the next chat of the same test. */
    private fun again() { AiAccess.activate(TOKEN); AiAccess.grant(TOKEN) }

    private companion object {
        const val TOKEN = "fixture-unsent"
        const val TEXT = "Please also book the photographer"
        const val UNCLEAR = """{"error":{"code":"internal","message":"Failure"}}"""
        fun said(id: String, role: ChatMessage.Role) =
            ChatMessage(id = id, role = role, parts = listOf(ChatPart.Text(text = id, state = ChatPart.StreamState.Done)))
    }
}
