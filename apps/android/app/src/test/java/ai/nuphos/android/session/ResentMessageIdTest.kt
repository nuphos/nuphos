package ai.nuphos.android.session

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.OwnedAttachmentFile
import ai.nuphos.android.data.SseClient
import ai.nuphos.android.data.SseEvent
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.ComposerSubmission
import androidx.compose.runtime.MutableState
import kotlinx.coroutines.Dispatchers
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
import org.junit.rules.TemporaryFolder
import java.io.IOException

/**
 * A refused message keeps its id until the server accepts it. After that the same words are a
 * new message: the server stores one message per id.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ResentMessageIdTest {
    @get:Rule val files = TemporaryFolder()

    @Before fun setup() { AiAccess.activate("fixture-resend"); AiAccess.grant("fixture-resend") }
    @After fun cleanup() { AiAccess.revoke(); Dispatchers.resetMain() }

    private val refused: Flow<SseEvent> = flow { throw SseClient.Failure.BadStatus(422, REFUSED, REFUSED) }
    private val unclear: Flow<SseEvent> = flow { throw SseClient.Failure.BadStatus(500, UNCLEAR, UNCLEAR) }
    private val gone: Flow<SseEvent> = flow { throw SseClient.Failure.BadStatus(409, GONE, GONE) }
    private val dropped: Flow<SseEvent> = flow { throw IOException("connection lost") }
    private val unresumable = sse("""{"type":"error","errorCode":"stream_unresumable","errorText":"Gone"}""", """{"type":"atlas-stream-done"}""")
    private val queued: Flow<SseEvent> = flow { throw SseClient.Failure.Queued }
    private val answered = sse("""{"type":"start","messageId":"reply"}""", """{"type":"atlas-turn-complete"}""", """{"type":"atlas-stream-done"}""")
    private fun sse(vararg frames: String): Flow<SseEvent> = flowOf(*frames.map { SseEvent(data = it) }.toTypedArray())

    /** A server that answers each request in turn, and stores one message per id once it takes one. */
    private inner class Server(private vararg val answers: Flow<SseEvent>) {
        val sent = mutableListOf<String>()
        val stored = mutableListOf<ChatMessage>()
        var requests = 0
        fun answer(request: Request): Flow<SseEvent> {
            val answer = answers[requests++]
            val body = JsonValue.parse(Buffer().also { request.body!!.writeTo(it) }.readUtf8())!!
            if (body["resume"]?.boolValue == true) {
                // The run of a stored message ended while the phone was offline.
                if (stored.lastOrNull()?.role == ChatMessage.Role.User) stored += ChatMessage(role = ChatMessage.Role.Assistant,
                    parts = listOf(ChatPart.Text(text = "Reply", state = ChatPart.StreamState.Done)))
                return answer
            }
            val id = body["messages"]!!.arrayValue!!.last { it["role"]?.stringValue == "user" }["id"]!!.stringValue!!
            sent += id
            if ((answer === answered || answer === queued || answer === dropped) && stored.none { it.id == id }) stored += ChatMessage.user(TEXT).copy(id = id)
            return answer
        }
        fun detail() = AgentConversationDetail(agentRuntime = "codex", isOwner = true, messages = stored.toList(), messagesFirstIndex = 0,
            runtimeState = JsonValue.parse("""{"schemaVersion":2,"phase":"idle","actions":{"send":true}}"""))
    }

    private suspend fun TestScope.chat(server: Server): ChatSession {
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        return ChatSession("fixture-resend", "team", "chat", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> server.detail() }, readEvents = server::answer,
            writeTranscript = { _, _, _, _, _, _ -> null }).also {
                val queue: suspend () -> AgentChatApi.Queue = { AgentChatApi.Queue(emptyList()) }
                ServerQueueStore::class.java.getDeclaredField("read").apply { isAccessible = true }.set(it.serverQueue, queue)
                it.load(); settle()
            }
    }
    /** The chat is on screen until no request can store the message any more. */
    private fun TestScope.onScreen(chat: ChatSession) {
        val reads = backgroundScope.launch(Dispatchers.Main) { chat.pollWhileIdle() }
        advanceTimeBy(40_000); runCurrent()
        reads.cancel(); runCurrent()
    }
    private fun TestScope.settle() { advanceTimeBy(20_000); runCurrent() }
    private fun TestScope.send(chat: ChatSession) { assertTrue("the message could not be sent", chat.send(TEXT)); settle() }
    private fun TestScope.retry(chat: ChatSession) { assertNotNull("the message was not refused", chat.rejectedSubmission); chat.retryRejected(); settle() }
    private fun field(chat: ChatSession, name: String): Any? =
        ChatSession::class.java.getDeclaredField(name).apply { isAccessible = true }.get(chat)

    @Test fun theSameWordsAfterAnAcceptedResendAreANewMessage() = runTest {
        for (accepted in listOf(answered, queued)) {
            val server = Server(refused, accepted, answered)
            val chat = chat(server)
            send(chat); retry(chat); send(chat)
            assertEquals("the resend has the refused message's id", server.sent[0], server.sent[1])
            assertNotEquals("the next message reuses an id the server already took", server.sent[1], server.sent[2])
            assertEquals("the server keeps both", server.sent.drop(1), server.stored.map { it.id })
            chat.disposeForConsent(); AiAccess.activate("fixture-resend"); AiAccess.grant("fixture-resend")
        }
    }

    /** The resend is stored, the connection drops before the first frame, and its run is over when the phone is back. */
    private fun resendWhoseRunEndedOffline(ended: Flow<SseEvent>) = runTest {
        val server = Server(refused, dropped, ended, answered)
        val chat = chat(server)
        send(chat); retry(chat)
        assertEquals("the resend has the refused message's id", server.sent[0], server.sent[1])
        assertEquals("the resend was not resumed once", 3, server.requests)
        assertFalse(chat.runtimeRecoveryRequired)
        assertEquals("the reply is not shown", ChatMessage.Role.Assistant, chat.messages.last().role)
        send(chat)
        assertNotEquals("the next message reuses an id the server already took", server.sent[1], server.sent[2])
        assertEquals("the server keeps both", server.sent.drop(1), server.stored.filter { it.role == ChatMessage.Role.User }.map { it.id })
        chat.disposeForConsent()
    }

    @Test fun aResendWhoseStreamIsGoneAfterADropIsTaken() = resendWhoseRunEndedOffline(unresumable)
    @Test fun aResendThatCannotBeResumedAfterADropIsTaken() = resendWhoseRunEndedOffline(gone)

    @Test fun aResendWhoseRunEndedOfflineReleasesItsFile() = runTest {
        val copy = OwnedAttachmentFile.restore(files.newFile("note.txt").apply { writeText("notes") }, 5)
        val note = ComposerAttachment(name = "note.txt", kind = ComposerAttachment.Kind.RetainedFile(copy, "text/plain"))
        val chat = chat(Server(refused, dropped, gone))
        // The upload is done: `send` calls this once the files are ready.
        val sendReady = ChatSession::class.java.getDeclaredMethod("sendPrepared", ComposerSubmission::class.java, ChatPart::class.java).apply { isAccessible = true }
        assertEquals(true, sendReady.invoke(chat, ComposerSubmission(TEXT, listOf(note)), null)); settle()
        assertTrue("a refused message lost its file", copy.exists)
        retry(chat)
        assertFalse("the file of a message the server took is still on the phone", copy.exists)
        chat.disposeForConsent()
    }

    @Test fun aResendWithAnUnclearResultKeepsItsId() = runTest {
        // Refused, then no clear answer, then the run turns out to be gone, and the server does not have the message.
        val server = Server(refused, unclear, gone, answered, answered)
        val chat = chat(server)
        send(chat); retry(chat)
        assertTrue(chat.runtimeRecoveryRequired)
        assertTrue(chat.recoverRuntime()); settle()
        assertTrue("the first request may still store it", chat.runtimeRecoveryRequired)
        onScreen(chat)
        assertFalse(chat.runtimeRecoveryRequired)
        retry(chat)
        assertEquals("one message, one id", 1, server.sent.toSet().size)
        assertEquals(3, server.sent.size)
        assertEquals(1, server.stored.size)
        send(chat)
        assertNotEquals(server.sent[2], server.sent[3])
        assertEquals(2, server.stored.size)
        chat.disposeForConsent()
    }

    @Test fun anotherRunsOutputDoesNotAcceptTheMessage() = runTest {
        val server = Server(refused, unclear, answered, answered)
        val chat = chat(server)
        send(chat); retry(chat)
        val other = ChatSession::class.java.getDeclaredMethod("startTurn", ChatSession.TurnOptions::class.java).apply { isAccessible = true }
        other.invoke(chat, ChatSession.TurnOptions("another-run", explicitResume = true)); settle()
        onScreen(chat)
        retry(chat)
        assertEquals("one message, one id", 1, server.sent.toSet().size)
        chat.disposeForConsent()
    }

    @Suppress("UNCHECKED_CAST")
    @Test fun anAcceptedResendLetsTheSuggestionShowAgain() = runTest {
        val server = Server(refused, answered)
        val chat = chat(server)
        val suggestion = ChatSession::class.java.getDeclaredField("suggestedPrompt\$delegate").apply { isAccessible = true }.get(chat) as MutableState<String?>
        send(chat)
        suggestion.value = "Next step"
        assertNull(chat.promptSuggestion)
        retry(chat)
        suggestion.value = "Next step"
        assertEquals("Next step", chat.promptSuggestion)
        chat.disposeForConsent()
    }

    @Test fun closingReleasesARefusedMessageButNotAnAcceptedOne() = runTest {
        for (accept in listOf(false, true)) {
            val server = Server(refused, answered)
            val chat = chat(server)
            send(chat)
            assertEquals(ComposerSubmission(TEXT), field(chat, "retrySubmission"))
            if (accept) { retry(chat); assertNull(field(chat, "retrySubmission")); assertNull(field(chat, "retryUserMessage")) }
            chat.disposeForConsent()
            assertNull(field(chat, "retrySubmission")); assertNull(chat.rejectedSubmission)
            AiAccess.activate("fixture-resend"); AiAccess.grant("fixture-resend")
        }
    }

    private companion object {
        const val TEXT = "Same words"
        const val REFUSED = """{"error":{"code":"message_refused","message":"Refused"}}"""
        const val UNCLEAR = """{"error":{"code":"internal","message":"Failure"}}"""
        const val GONE = """{"error":{"code":"stream_not_resumable","message":"The agent stream is no longer resumable"}}"""
    }
}
