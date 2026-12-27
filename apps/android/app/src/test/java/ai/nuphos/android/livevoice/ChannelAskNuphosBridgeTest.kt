package ai.nuphos.android.livevoice

import ai.nuphos.android.data.JsonValue
import java.time.Instant
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** `ask_nuphos` calls against a 1:1 Bot chat, as iOS's bridge settles them (#7249, #7392). */
@OptIn(ExperimentalCoroutinesApi::class)
class ChannelAskNuphosBridgeTest {
    private class Rig(scope: TestScope) {
        val link = FakeLiveVoiceLink()
        val responses = mutableListOf<LiveVoiceFunctionResponse>()
        val pending = mutableListOf<Pair<Int, String?>>()
        private var ids = 0
        val bridge = ChannelAskNuphosBridge(scope.backgroundScope, link, { responses += it }, { n, text -> pending += n to text },
            newId = { "m${++ids}" }, now = { Instant.ofEpochMilli(scope.currentTime) })
    }

    private fun call(id: String, request: String?) = LiveVoiceFunctionCall(id, "ask_nuphos", request?.let { mapOf("request" to JsonValue.Str(it)) } ?: emptyMap())
    private fun result(r: LiveVoiceFunctionResponse, key: String) = r.response[key]?.stringValue

    @Test fun aCallWithNoRequestIsAnsweredWithAnError() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "  ")))
        runCurrent()
        assertEquals("Unknown request.", result(rig.responses.single(), "error"))
        assertTrue(rig.link.posted.isEmpty())
    }

    @Test fun theBotsReplyAfterItsTurnIsTheAnswer() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "What is new?")))
        runCurrent()
        assertEquals(listOf("m1" to "What is new?"), rig.link.posted)
        // The Bot is still working: a progress post is not the answer.
        rig.link.working = true
        rig.link.posts = listOf(userPost("m1", "What is new?"), botPost("b1", "Looking…", replyTo = "m1"))
        advanceTimeBy(4_001); runCurrent()
        assertTrue(rig.responses.isEmpty())
        rig.link.working = false
        advanceTimeBy(4_000); runCurrent()
        assertEquals("Looking…", result(rig.responses.single(), "result"))
        assertEquals("WHEN_IDLE", rig.responses.single().scheduling)
        assertEquals(0 to null, rig.pending.last())
    }

    @Test fun aNewBotQuestionIsToldAtOnceAndKeepsTheRequestOpen() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "Deploy it")))
        runCurrent()
        rig.link.posts = listOf(userPost("m1", "Deploy it"))
        rig.link.questions = listOf(LiveVoiceOpenQuestion("q1", "Which region?", listOf("us", "eu")))
        advanceTimeBy(4_001); runCurrent()
        val told = rig.responses.single()
        assertEquals("Which region?", result(told, "needs_input"))
        assertEquals(true, told.willContinue)
        // The same question is not told twice.
        advanceTimeBy(4_000); runCurrent()
        assertEquals(1, rig.responses.size)
    }

    @Test fun aQuestionOpenBeforeTheRequestIsNotItsAnswer() = runTest {
        val rig = Rig(this)
        rig.link.questions = listOf(LiveVoiceOpenQuestion("old", "Old?"))
        rig.bridge.ask(listOf(call("c1", "Hi")))
        runCurrent()
        rig.link.posts = listOf(userPost("m1", "Hi"))
        advanceTimeBy(4_001); runCurrent()
        assertTrue(rig.responses.isEmpty())
    }

    @Test fun anOfflineBotFailsTheRequestInTheChat() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "Hi")))
        runCurrent()
        rig.link.posts = listOf(userPost("m1", "Hi"))
        rig.link.offline = true
        advanceTimeBy(4_001); runCurrent()
        assertEquals("The Bot is offline and could not reply.", result(rig.responses.single(), "error"))
        assertEquals(ChannelAskNuphosBridge.IN_CHAT, result(rig.responses.single(), "details"))
    }

    @Test fun noReplyInFiveMinutesFails() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "Hi")))
        runCurrent()
        rig.link.posts = listOf(userPost("m1", "Hi"))
        advanceTimeBy(ChannelAskNuphosBridge.MAX_WAIT_SECONDS * 1_000 + 4_001); runCurrent()
        assertEquals("The Bot did not reply in time. Check the chat for updates.", result(rig.responses.single(), "error"))
    }

    @Test fun aCancelledCallIsNeverAnswered() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "Hi")))
        runCurrent()
        rig.bridge.cancel(listOf("c1"))
        rig.link.posts = listOf(userPost("m1", "Hi"), botPost("b1", "Hello", replyTo = "m1"))
        advanceTimeBy(8_001); runCurrent()
        assertTrue(rig.responses.isEmpty())
    }

    @Test fun twoRequestsAnsweredByOneReplyAreBothSettled() = runTest {
        val rig = Rig(this)
        rig.bridge.ask(listOf(call("c1", "One"), call("c2", "Two")))
        runCurrent()
        rig.link.posts = listOf(userPost("m1", "One"), userPost("m2", "Two"), botPost("b1", "Both done."))
        advanceTimeBy(4_001); runCurrent()
        assertEquals(setOf("c1", "c2"), rig.responses.map { it.id }.toSet())
        assertEquals("Both done.", result(rig.responses.first { it.id == "c1" }, "result"))
        assertEquals("Covered in the reply just posted.", result(rig.responses.first { it.id == "c2" }, "result"))
    }
}
