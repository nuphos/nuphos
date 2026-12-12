package ai.nuphos.android

import ai.nuphos.android.data.ComputerPresence
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.ui.chat.MemoryRecallAccess
import ai.nuphos.android.ui.chat.visibleTeamLabels
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatRowTest {
    private fun tool(id: String) = ChatPart.Tool(
        toolCallId = id,
        toolName = "terminal",
        isDynamic = false,
        state = ChatPart.Tool.State.OutputAvailable,
    )

    private fun message() = ChatMessage(
        id = "shared-history",
        parts = listOf(
            ChatPart.Reasoning(text = "First inspection"),
            tool("first"),
            ChatPart.Text(text = "Intermediate result"),
            ChatPart.Reasoning(text = "Second inspection"),
            tool("second"),
            ChatPart.Text(text = "Final result"),
        ),
    )

    @Test
    fun aRejectedMessageShowsOnceWithItsReasonInsteadOfTheErrorHint() {
        val rows = ChatRow.rows(emptyList(), error = "The runtime could not take this message.", failed = "Restart the crashed pods")
        assertEquals(listOf(ChatRow.Failed("Restart the crashed pods", "The runtime could not take this message.")), rows.filterNot { it is ChatRow.Bottom })
        assertTrue(rows.none { it is ChatRow.Hint && it.id == "error" })
        val sent = ChatRow.rows(emptyList(), error = "The runtime could not take this message.")
        assertTrue(sent.any { it is ChatRow.Hint && it.id == "error" })
        assertTrue(sent.none { it is ChatRow.Failed })
    }

    /** iOS `ChatRow.assistantRows`: one fold per turn, narration included, ending at the answer. */
    @Test
    fun aFinishedTurnFoldsIntoOneWorkGroupWithAStableKey() {
        val rows = ChatRow.rows(listOf(message()))
        assertEquals("LazyColumn keys must be unique", rows.size, rows.map { it.id }.distinct().size)
        val work = rows.filterIsInstance<ChatRow.Work>().single()
        assertEquals(listOf("first", "second"), work.rows.filterIsInstance<ChatRow.ToolRun>()
            .flatMap { run -> run.rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId } })
        assertEquals(listOf("Intermediate result"), work.rows.filterIsInstance<ChatRow.AssistantText>().map { it.text })
        assertEquals(listOf("Final result"), rows.filterIsInstance<ChatRow.AssistantText>().map { it.text })
        val streamedTextUpdate = message().copy(parts = message().parts.dropLast(1) + ChatPart.Text(text = "Final result updated"))
        assertEquals(work.id, ChatRow.rows(listOf(streamedTextUpdate)).filterIsInstance<ChatRow.Work>().single().id)
    }

    /** A single step is not folded: the fold needs two steps, and narration is not one. */
    @Test
    fun oneStepIsNotFolded() {
        val parts = listOf(tool("only"), ChatPart.Text(text = "Narration"), ChatPart.Text(text = "Final"))
        val rows = ChatRow.rows(listOf(ChatMessage(id = "one", parts = parts)))
        assertTrue(rows.none { it is ChatRow.Work })
        assertEquals("only", rows.filterIsInstance<ChatRow.ToolRun>().single().rows.filterIsInstance<ChatRow.Tool>().single().part.toolCallId)
    }

    /** A cut-short turn folds up to its notice; a failed call no longer keeps the turn unfolded. */
    @Test
    fun interruptedAndFailedTurnsFoldLikeIos() {
        val failed = tool("b").copy(state = ChatPart.Tool.State.OutputError)
        val interruption = ChatPart.Other(JsonValue.parse("""{"type":"turn-interrupted","id":"x","reason":"error","message":"Runtime lost"}""")!!)
        val rows = ChatRow.rows(listOf(ChatMessage(id = "cut", parts = listOf(tool("a"), ChatPart.Text(text = "Mid"), failed,
            ChatPart.Text(text = "Partial answer"), interruption))))
        val work = rows.filterIsInstance<ChatRow.Work>().single()
        assertEquals(2, work.rows.sumOf { ChatRow.workSteps(it) })
        assertEquals(listOf("Partial answer"), rows.filterIsInstance<ChatRow.AssistantText>().map { it.text })
        assertTrue(rows.indexOfFirst { it is ChatRow.Hint } > rows.indexOfFirst { it is ChatRow.AssistantText })
        val stopped = ChatRow.rows(listOf(ChatMessage(id = "stopped", parts = listOf(tool("a"), tool("b")), stoppedByUser = true)))
        assertEquals(1, stopped.count { it is ChatRow.Work })
    }

    @Test
    fun liveWorkRemainsVisibleUntilTheTurnFinishes() {
        val rows = ChatRow.rows(listOf(message()), isStreaming = true)
        assertTrue(rows.none { it is ChatRow.Work })
        assertEquals(2, rows.filterIsInstance<ChatRow.ToolRun>().size)
        assertTrue(rows.filterIsInstance<ChatRow.ToolRun>().none { it.live })
        assertTrue(rows.any { it is ChatRow.Activity })
    }
    @Test fun adjacentCallsKeepChronologyNamesAndStableRunKey() {
        val running = tool("two").copy(state = ChatPart.Tool.State.InputAvailable)
        val parts = listOf(ChatPart.Reasoning(text = "Before"), tool("one"), ChatPart.Reasoning(text = "Between"), running)
        val message = ChatMessage(id = "run", parts = parts)
        val single = ChatRow.rows(listOf(message.copy(parts = parts.take(2))), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single()
        val grouped = ChatRow.rows(listOf(message), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single()
        assertEquals(single.id, grouped.id)
        assertEquals(listOf("one", "two"), grouped.rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId })
        assertEquals(listOf("Between"), grouped.rows.filterIsInstance<ChatRow.Reasoning>().map { it.part.text })
        assertTrue(grouped.live)
        val finishedCalls = message.copy(parts = parts.dropLast(1) + tool("two"))
        assertTrue(ChatRow.rows(listOf(finishedCalls), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single().let { !it.live })
        val updated = message.copy(parts = parts.dropLast(1) + tool("two").copy(state = ChatPart.Tool.State.OutputError))
        assertEquals(grouped.id, ChatRow.rows(listOf(updated), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single().id)
        assertEquals(grouped.id, ChatRow.rows(listOf(message)).filterIsInstance<ChatRow.ToolRun>().single().id)
    }

    @Test fun narrationAndInteractiveToolsSplitRunsWithoutLosingCalls() {
        val question = tool("question").copy(toolName = "request_user_decision", input = JsonValue.obj())
        val plan = tool("plan").copy(toolName = "plan_create")
        val parts = listOf(tool("a"), tool("b"), ChatPart.Text(text = "Narration"),
            tool("c"), question, tool("d"), plan, tool("e"), tool("f"))
        val rows = ChatRow.rows(listOf(ChatMessage(id = "boundaries", parts = parts)), isStreaming = true)
        // iOS `ToolRuns.segments`: a single plain call is a run too.
        assertEquals(listOf(listOf("a", "b"), listOf("c"), listOf("d"), listOf("e", "f")), rows.filterIsInstance<ChatRow.ToolRun>()
            .map { run -> run.rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId } })
        assertTrue(rows.any { it is ChatRow.AssistantText && it.text == "Narration" })
        assertEquals(listOf("question", "plan"), rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId })
    }

    /** iOS `ToolLineRow.label` and `ReasoningText.headline`. */
    @Test fun lineLabelsMatchIos() {
        assertEquals("ls -la /tmp", ChatRow.toolLineLabel("ls   -la\n /tmp"))
        assertEquals("a".repeat(95) + "…", ChatRow.toolLineLabel("a".repeat(120)))
        assertEquals("Checking the pods", ai.nuphos.android.model.ReasoningText.headline("\n## **Checking** the pods\nmore"))
        assertEquals("read file_name", ai.nuphos.android.model.ReasoningText.headline("read `file_name`"))
        assertEquals(null, ai.nuphos.android.model.ReasoningText.headline("  \n "))
    }

    @Test fun anIntegrationQuestionNamedByALabelStaysItsOwnRow() {
        val ask = tool("ask").copy(toolName = "Request user decision", input = JsonValue.Obj(mapOf(
            "category" to JsonValue.Str("integration"), "question" to JsonValue.Str("Connect Trello?"),
            "providers" to JsonValue.Arr(listOf(JsonValue.Str("trello"))))))
        assertEquals(ChatPart.Tool.Kind.Question, ask.kind)
        assertEquals(listOf("trello"), ask.integrationProviders)
        val rows = ChatRow.rows(listOf(ChatMessage(id = "labelled", parts = listOf(tool("a"), tool("b"), ask, tool("c"), tool("d")))), isStreaming = true)
        // Grouped with the calls around it, the question would hide in a collapsed run.
        assertEquals(listOf("a", "b"), rows.filterIsInstance<ChatRow.ToolRun>().first().rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId })
        assertTrue(rows.any { it is ChatRow.Tool && it.part.toolCallId == "ask" })
        assertTrue(rows.filterIsInstance<ChatRow.ToolRun>().none { run -> run.rows.any { it is ChatRow.Tool && it.part.toolCallId == "ask" } })
    }

    /** The desktop's label: the duration as `2m 37s`, no step count, and `Worked` with no duration. */
    @Test fun workTitleMatchesTheDesktop() {
        fun title(vararg parts: ChatPart) = ChatRow.rows(listOf(ChatMessage(id = "timed", parts = parts.toList() + ChatPart.Text(text = "Final"))))
            .filterIsInstance<ChatRow.Work>().single().title
        val start = 1_700_000_000_000.0
        assertEquals("Worked for 2m 37s", title(tool("a").copy(startedAt = start, completedAt = start + 5_000),
            ChatPart.Reasoning(text = "Between"), tool("b").copy(startedAt = start + 150_000, completedAt = start + 157_000)))
        assertEquals("Worked", title(tool("a"), ChatPart.Reasoning(text = "Between"), tool("b")))
        assertEquals(listOf("12s", "1m", "3m 5s", "1h", "1h 20m"), listOf(12, 60, 185, 3600, 4800).map { ChatRow.formatWorkDuration(it) })
    }

    @Test fun completedWorkKeepsOriginalStepCountAndPendingApprovalIsNotFolded() {
        val parts = listOf(tool("a"), ChatPart.Reasoning(text = "Between"), tool("b"), ChatPart.Text(text = "Final"))
        val finished = ChatRow.rows(listOf(ChatMessage(id = "complete", parts = parts)))
        val work = finished.filterIsInstance<ChatRow.Work>().single()
        assertEquals(3, work.rows.filterIsInstance<ChatRow.ToolRun>().single().rows.size)
        assertEquals(2, work.rows.sumOf { ChatRow.workSteps(it) })
        assertEquals("Final", finished.filterIsInstance<ChatRow.AssistantText>().single().text)
        val pending = parts.take(2) + tool("b").copy(state = ChatPart.Tool.State.ApprovalRequested) + parts.last()
        val row = ChatRow.rows(listOf(ChatMessage(id = "pending", parts = pending))).filterIsInstance<ChatRow.ToolRun>().single()
        assertTrue(row.rows.filterIsInstance<ChatRow.Tool>().last().canDecide)
    }

    @Test fun sharedStreamRows() {
        val source = javaClass.getResource("/stream-rows.json")!!.readText()
        val examples = JsonValue.parse(source)!!.arrayValue!!
        assertTrue(examples.isNotEmpty())
        fun shape(row: ChatRow): String = when (row) {
            is ChatRow.AssistantText -> "text:${row.text}"
            is ChatRow.Tool -> "tool.${row.part.toolCallId}"
            is ChatRow.Reasoning -> "thinking"
            is ChatRow.ToolRun -> "run:" + row.rows.joinToString(",") { shape(it) }
            else -> "other"
        }
        for (example in examples) {
            val reducer = ai.nuphos.android.session.UIStreamReducer(ChatMessage(id = "m", parts = emptyList()))
            for (event in example["events"]!!.arrayValue!!) reducer.apply(event)
            val rows = ChatRow.rows(listOf(reducer.message), isStreaming = true)
                .filterNot { it is ChatRow.Timestamp || it is ChatRow.Activity || it == ChatRow.Bottom }
            val expected = example["rows"]!!.arrayValue!!.map { it.stringValue!! }
            assertEquals(example["name"]!!.stringValue, expected, rows.map { shape(it) })
        }
    }

    @Test fun streamedReplayUpdatesSameCallsAndHistoryKeepsTheirRun() {
        val reducer = ai.nuphos.android.session.UIStreamReducer(ChatMessage(id = "streamed", parts = emptyList()))
        fun frame(value: String) { reducer.apply(JsonValue.parse(value)!!) }
        frame("""{"type":"tool-input-available","toolCallId":"a","toolName":"terminal","input":{"command":"echo display"}}""")
        frame("""{"type":"tool-output-available","toolCallId":"a","output":"done"}""")
        frame("""{"type":"tool-input-available","toolCallId":"b","toolName":"terminal","input":{"command":"echo display"}}""")
        val first = ChatRow.rows(listOf(reducer.message), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single()
        frame("""{"type":"tool-input-available","toolCallId":"b","toolName":"terminal","input":{"command":"echo display"}}""")
        frame("""{"type":"tool-approval-request","toolCallId":"b","approvalId":"approval"}""")
        val pending = ChatRow.rows(listOf(reducer.message), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single()
        assertEquals(first.id, pending.id)
        assertEquals(listOf("a", "b"), pending.rows.filterIsInstance<ChatRow.Tool>().map { it.part.toolCallId })
        assertTrue(pending.rows.filterIsInstance<ChatRow.Tool>().last().canDecide)
        frame("""{"type":"tool-output-error","toolCallId":"b","errorText":"display failure"}""")
        val liveFailure = ChatRow.rows(listOf(reducer.message), isStreaming = true).filterIsInstance<ChatRow.ToolRun>().single()
        frame("""{"type":"text-start","id":"final"}""")
        frame("""{"type":"text-delta","id":"final","delta":"Final narration"}""")
        frame("""{"type":"text-end","id":"final"}""")
        val finished = ChatRow.rows(listOf(reducer.message))
        // As on iOS, a failed call folds with the rest of the finished turn.
        val work = finished.filterIsInstance<ChatRow.Work>().single()
        assertEquals("Final narration", finished.filterIsInstance<ChatRow.AssistantText>().single().text)
        val history = work.rows.filterIsInstance<ChatRow.ToolRun>().single()
        assertEquals(liveFailure.id, history.id)
        assertEquals(pending.id, history.id)
        assertEquals(ChatPart.Tool.State.OutputError, history.rows.filterIsInstance<ChatRow.Tool>().last().part.state)
    }

    private fun recall(json: String) = ChatRow.rows(listOf(ChatMessage(id = "recall-message",
        parts = listOf(ChatPart.Other(JsonValue.parse(json)!!))))).filterIsInstance<ChatRow.MemoryRecall>().single()

    @Test fun recallHidesPersonalLabelsAndUsesNeutralMissingLabel() {
        val row = recall("""{"type":"memory-provenance","recalledPersonalIds":["private-id"],"recalledTeamIds":["team-id"],"fetchedIds":["unknown-id"],"labels":{"private-id":"Private secret","unknown-id":"Unknown secret"}}""")
        assertEquals("Memory label unavailable", row.entries.first { it.scope == "team" }.label)
        assertTrue(row.entries.filter { it.scope != "team" }.all { it.label == "Details unavailable" })
        assertTrue(row.entries.none { it.label.contains("secret") || it.label.endsWith("-id") })
    }

    @Test fun personalDuplicateNeverBecomesTeamAndKeysRemainStable() {
        val json = """{"type":"memory-provenance","turnKey":"turn","recalledTeamIds":["same","team","team"],"fetchedPersonalIds":["same"],"labels":{"same":"Secret","team":"Team guide"}}"""
        val row = recall(json)
        assertEquals(2, row.entries.size)
        assertEquals("personal", row.entries.first { it.id == "same" }.scope)
        assertEquals("Details unavailable", row.entries.first { it.id == "same" }.label)
        assertEquals(row.id, recall(json).id)
    }

    @Test fun countOnlyRecallHasNoEntries() {
        val row = recall("""{"type":"memory-provenance","fetchedIds":["one","two"]}""")
        assertEquals(2, row.fetched)
        assertTrue(row.entries.isEmpty())
    }
    @Test fun recallExpansionRequiresSuccessfulCurrentTeamAccess() {
        val row = ChatRow.MemoryRecall("row", listOf(ChatRow.MemoryEntry("t", "Team guide", "team"),
            ChatRow.MemoryEntry("p", "Private secret", "personal"), ChatRow.MemoryEntry("u", "Unknown secret", "unknown")), 3)
        val access = MemoryRecallAccess(true, true, "A", "A")
        assertEquals(listOf("Team guide"), row.visibleTeamLabels(access))
        assertTrue(row.visibleTeamLabels(access.copy(loaded = false)).isEmpty())
        assertTrue(row.visibleTeamLabels(access.copy(allowed = false)).isEmpty())
        assertTrue(row.visibleTeamLabels(access.copy(selectedTeamId = "B")).isEmpty())
        val duplicate = row.copy(entries = row.entries + ChatRow.MemoryEntry("t", "Hidden duplicate", "unknown"))
        assertTrue(duplicate.visibleTeamLabels(access).isEmpty())
    }

    @Test fun aRuntimeStatusIsTheLastRowAndOutranksThePhase() {
        val rows = ChatRow.rows(emptyList(), phaseLabel = "Thinking", runtimeStatus = "Running tools", runtimeTurnActive = true)
        val activity = rows.filterIsInstance<ChatRow.Activity>().single()
        assertEquals("Running tools", activity.text)
        assertTrue(activity.live)
        assertEquals(ChatRow.Bottom, rows.last())
        assertEquals(activity, rows[rows.lastIndex - 1])
    }
    @Test fun anIdleRuntimeStatusIsntLive() {
        val activity = ChatRow.rows(emptyList(), runtimeStatus = "Completed").filterIsInstance<ChatRow.Activity>().single()
        assertFalse(activity.live)
    }
    @Test fun aRequestedCancelFollowsTheStatus() {
        val rows = ChatRow.rows(emptyList(), runtimeStatus = "Running tools", runtimeTurnActive = true, cancelRequested = true)
        val hint = rows.filterIsInstance<ChatRow.Hint>().single()
        assertEquals("Cancellation requested", hint.text)
        assertTrue(rows.indexOf(hint) > rows.indexOfFirst { it is ChatRow.Activity })
    }
    @Test fun anOfflineComputerIsSaidBeforeSending() {
        val hint = ChatRow.rows(listOf(message()), presence = ComputerPresence.Offline).filterIsInstance<ChatRow.Hint>().single()
        assertEquals("runtime-offline", hint.id)
        assertEquals("The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.", hint.text)
        assertTrue(hint.isError)
        // A turn still running, or an error that already says why, is not talked over.
        assertTrue(ChatRow.rows(listOf(message()), isStreaming = true, presence = ComputerPresence.Offline).none { it is ChatRow.Hint })
        assertEquals(listOf("error"), ChatRow.rows(listOf(message()), error = "Refused", presence = ComputerPresence.Offline).filterIsInstance<ChatRow.Hint>().map { it.id })
        assertTrue(ChatRow.rows(listOf(message())).none { it is ChatRow.Hint })
    }
    @Test fun aPausedBoxSaysSendingResumesIt() {
        val hint = ChatRow.rows(listOf(message()), presence = ComputerPresence.Paused("Work Box")).filterIsInstance<ChatRow.Hint>().single()
        assertEquals("runtime-paused", hint.id)
        assertEquals("Work Box is paused. It resumes when you send.", hint.text)
        assertFalse(hint.isError)
        assertTrue(ChatRow.rows(listOf(message()), isStreaming = true, presence = ComputerPresence.Paused("Work Box")).none { it is ChatRow.Hint })
    }
    @Test fun aStartingBoxSaysItIsStartingNotOffline() {
        val hint = ChatRow.rows(listOf(message()), presence = ComputerPresence.Starting("Work Box")).filterIsInstance<ChatRow.Hint>().single()
        assertEquals("runtime-starting", hint.id)
        assertEquals("Work Box is starting. It will be ready in a few seconds.", hint.text)
        assertFalse(hint.isError)
    }
    @Test fun aQueuedSendHidesTheComputerHintWhileItsComputerWakes() {
        assertTrue(ChatRow.rows(listOf(message()), presence = ComputerPresence.Paused("Work Box"), sendQueued = true).none { it is ChatRow.Hint })
        assertTrue(ChatRow.rows(listOf(message()), presence = ComputerPresence.Offline, sendQueued = true).none { it is ChatRow.Hint })
    }

    @Test fun aSentImageKeepsItsFileNameForTheViewer() {
        val message = ChatMessage(role = ChatMessage.Role.User, parts = listOf(
            ChatPart.File(mediaType = "image/png", filename = "chart.png", url = "data:image/png;base64,eA=="),
            ChatPart.File(mediaType = "application/pdf", filename = "notes.pdf", url = "data:application/pdf;base64,eA=="),
            ChatPart.File(mediaType = "image/jpeg", url = "data:image/jpeg;base64,eA==")))
        val row = ChatRow.rows(listOf(message)).filterIsInstance<ChatRow.User>().single()
        assertEquals(listOf("data:image/png;base64,eA==", "data:image/jpeg;base64,eA=="), row.images)
        assertEquals("Names line up with the images, a missing one included", listOf("chart.png", null), row.imageNames)
    }
}
