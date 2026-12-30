package ai.nuphos.android.session

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SseEvent
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.ui.chat.taskSummaryBackground
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.test.*
import org.junit.*
import org.junit.Assert.*

/** #8609: what a running command prints reaches the summary's Background tasks, from the run's stream to its row. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LiveToolOutputTest {
    @Before fun setup() { AiAccess.activate("fixture-live"); AiAccess.grant("fixture-live") }
    @After fun cleanup() { AiAccess.revoke(); Dispatchers.resetMain() }

    private class Run(val chat: ChatSession, val attaches: List<Channel<SseEvent>>, val scope: TestScope, val name: (String) -> Unit) {
        /** Sends frames down the newest attach and returns what the row then shows. */
        fun send(vararg frames: String): String {
            frames.forEach { attaches.last().trySend(SseEvent(data = it)) }
            scope.runCurrent()
            return shown()
        }
        fun shown() = taskSummaryBackground(chat.runtimeObservation?.snapshot, chat.liveToolOutput).joinToString("|") { it.output }
    }

    private suspend fun TestScope.open(id: String): Run {
        Dispatchers.setMain(StandardTestDispatcher(testScheduler))
        val attaches = mutableListOf<Channel<SseEvent>>()
        var stream = "run-1"
        val chat = ChatSession("fixture-live", "team", id,
            readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ ->
                AgentConversationDetail(isOwner = true, agentRuntime = "codex",
                    messages = listOf(ChatMessage.user("Run the checks").copy(id = "u1")),
                    activeRun = AgentConversationDetail.ActiveRun(stream))
            },
            readEvents = { Channel<SseEvent>(Channel.UNLIMITED).also { attaches += it }.receiveAsFlow() })
        chat.load()
        runCurrent()
        return Run(chat, attaches, this) { stream = it }
    }

    @Test fun aRunningCommandShowsWhatItPrintsAsItPrintsIt() = runTest {
        val run = open("prints")
        val messages = run.chat.messages.size
        assertEquals("the output the server stored", "Stored", run.send(state("running", stored = "Stored")))
        assertEquals("step 1\n", run.send(delta("step 1\\n")))
        assertEquals("step 1\nstep 2\n", run.send(delta("step 2\\n")))
        assertEquals("redrawn\n", run.send(delta("redrawn\\n", replace = true)))
        assertEquals("redrawn\n\nwarning", run.send(delta("warning", stream = "stderr")))
        // A replay's placeholder, and a stream this app does not know.
        assertEquals("redrawn\n\nwarning", run.send("""{"type":"tool-output-delta","omitted":true}""", delta("other", stream = "log")))
        assertEquals("output frames add no message", messages, run.chat.messages.size)
        run.chat.disposeForConsent()
    }

    @Test fun aCommandThatEndsLeavesNothingBehind() = runTest {
        val run = open("ends")
        run.send(state("running", stored = "Stored"))
        for (ending in listOf(
            """{"type":"tool-output-available","toolCallId":"c1","output":"done"}""",
            """{"type":"tool-output-error","toolCallId":"c1","errorText":"failed"}""",
            state("exited"),
            """{"type":"runtime-state","snapshot":{"schemaVersion":2,"state":"idle","tools":[]}}""",
        )) {
            assertEquals("before $ending", "live", run.send(delta("live", replace = true)))
            run.send(ending)
            assertEquals("after $ending", "Stored", run.send(state("running", stored = "Stored")))
        }
        run.chat.disposeForConsent()
    }

    @Test fun readingTheSameRunAgainDoesNotRepeatIt() = runTest {
        val run = open("again")
        run.send(state("running"), delta("step 1\\n"))
        run.chat.load(); runCurrent()
        assertEquals(2, run.attaches.size)
        assertEquals("step 1\nstep 2\n", run.send(delta("step 1\\n"), delta("step 2\\n")))
        // The next run says nothing of a command the one before left running.
        run.name("run-2")
        run.chat.load(); runCurrent()
        assertEquals(3, run.attaches.size)
        assertEquals("step 1\nstep 2\n", run.shown())
        run.chat.disposeForConsent()
    }

    /** The same input and result as iOS's test of this name. */
    @Test fun onlyTheNewestPartOfALongOutputIsKept() {
        var live = LiveToolOutput()
        fun shown(text: String, replace: Boolean = false): String {
            live = live.receive(JsonValue.parse(delta(text, replace = replace))!!)
            return live.text("c1")
        }
        shown("好".repeat(60_000))
        assertEquals("好".repeat(40_000) + "😀".repeat(30_000), shown("😀".repeat(30_000)))
        // Cut through an emoji: the half left over goes, and leaves room for one more.
        val kept = "中".repeat(99_998)
        assertEquals("中$kept", shown("😀中$kept", replace = true))
        assertEquals("中${kept}a", shown("a"))
        assertEquals("${kept}ab", shown("b"))
        assertEquals("", live.text("c2"))
    }

    private fun delta(text: String, stream: String = "stdout", replace: Boolean = false) =
        """{"type":"tool-output-delta","toolCallId":"c1","toolName":"Bash","stream":"$stream","delta":"$text"${if (replace) ""","replace":true""" else ""}}"""

    private fun state(status: String, stored: String = "") =
        """{"type":"runtime-state","snapshot":{"schemaVersion":2,"state":"active","tools":[{"id":"c1","terminal":{"status":"$status","command":"npm test","output":"$stored"}}]}}"""
}
