package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.ComputerPresence
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.ChatSession
import java.time.Instant

sealed class ChatRow {
    abstract val id: String

    data class Timestamp(override val id: String, val date: Instant) : ChatRow()
    data class User(override val id: String, val messageId: String, val text: String, val images: List<String>, val uploads: List<TransferUpload> = emptyList(), val sender: MessageAttribution? = null,
        /** The viewer may react to it: a long press offers that. */
        val reactable: Boolean = false,
        /** Each image's file name where the message gave one, at the same index as [images]. */
        val imageNames: List<String?> = emptyList()) : ChatRow()
    data class Event(override val id: String, val content: User) : ChatRow()
    /** A question someone answered, in place of the notice that told the agent. */
    data class Answered(override val id: String, val question: AnsweredQuestion) : ChatRow()
    data class AssistantText(override val id: String, val messageId: String, val text: String, val streaming: Boolean,
        /** The viewer may react to its message: a long press offers that. */
        val reactable: Boolean = false,
        /** Its message is done: a long press offers to read it aloud, whoever views it (#6007). */
        val finished: Boolean = false) : ChatRow()
    data class Reasoning(override val id: String, val part: ChatPart.Reasoning) : ChatRow()
    data class Tool(override val id: String, val messageId: String, val part: ChatPart.Tool, val canDecide: Boolean) : ChatRow()
    data class ToolRun(override val id: String, val rows: List<ChatRow>, val live: Boolean) : ChatRow()
    data class Work(override val id: String, val rows: List<ChatRow>, val duration: Double?) : ChatRow() {
        /** The desktop's label: `Worked for 2m 37s`, or `Worked` with no duration. */
        val title: String
            get() = duration?.takeIf { it >= 1 }?.let { Words(R.string.chat_work_duration, formatWorkDuration(it.toInt())) } ?: Words(R.string.chat_work)
    }
    /** The emoji on a finished message, below it; [mine] is a message sent from this side, shown at the end. */
    data class Reactions(override val id: String, val messageId: String, val reactions: List<MessageReaction>, val mine: Boolean) : ChatRow()
    data class Downloads(override val id: String, val group: ai.nuphos.android.data.TransferDownloadGroup) : ChatRow()
    data class Memory(override val id: String, val created: Int, val updated: Int) : ChatRow()
    data class MemoryRecall(override val id: String, val entries: List<MemoryEntry>, val fetched: Int) : ChatRow()
    data class Activity(val text: String?, val live: Boolean = true) : ChatRow() {
        override val id = "activity"
    }
    data class Hint(override val id: String, val text: String, val isError: Boolean) : ChatRow()
    /** A message the server never took: it stays in the transcript with the reason, to Retry or Edit. */
    data class Failed(val text: String, val reason: String?) : ChatRow() {
        override val id = "failed-submission"
    }
    data object Bottom : ChatRow() {
        override val id = "bottom"
    }

    /** A Task's open question, at the end of its transcript. */
    data class Question(val question: BotQuestion) : ChatRow() {
        override val id = "question.${question.id}"
    }

    data class MemoryEntry(val id: String, val label: String, val scope: String)
    data class FailedTurn(val rowId: String, val prompt: String)
    data class Interruption(val id: String, val reason: String, val message: String, val createdAt: String)

    companion object {
        fun interruption(part: ChatPart): Interruption? {
            val raw = (part as? ChatPart.Other)?.value ?: return null
            if (raw["type"]?.stringValue != "turn-interrupted") return null
            val id = raw["id"]?.stringValue ?: return null
            val message = raw["message"]?.stringValue ?: return null
            val reason = raw["reason"]?.stringValue?.takeIf { it in setOf("cancelled", "timeout", "error") } ?: "error"
            return Interruption(id, reason, message, raw["createdAt"]?.stringValue.orEmpty())
        }

        fun failureReport(rowId: String, messages: List<ChatMessage>): String? {
            for (message in messages.asReversed()) for (part in message.parts) {
                val failure = interruption(part) ?: continue
                if (failure.reason != "cancelled" && "interrupted.${message.id}.${failure.id}" == rowId)
                    return listOf(Words(if (failure.reason == "timeout") R.string.failed_turn_timed_out else R.string.failed_turn_failed),
                        failure.message, failure.createdAt).joinToString("\n")
            }
            return null
        }

        /** Retry never drops attachments, repeats an event, or resends another person's prompt. */
        fun failedTurn(messages: List<ChatMessage>, userId: String?, foreignChat: Boolean): FailedTurn? {
            if (messages.size < 2) return null
            val reply = messages.last()
            val asked = messages[messages.lastIndex - 1]
            if (reply.role != ChatMessage.Role.Assistant || asked.role != ChatMessage.Role.User ||
                asked.metadata?.get("source")?.stringValue in setOf("agent.thread", "agent.resource")) return null
            val failure = reply.parts.asReversed().firstNotNullOfOrNull(::interruption) ?: return null
            if (failure.reason == "cancelled") return null
            val sender = asked.metadata?.get("sender")?.get("id")?.stringValue
            if (sender != null) { if (sender != userId) return null } else if (foreignChat) return null
            if (asked.parts.any { it !is ChatPart.Text }) return null
            val prompt = asked.parts.filterIsInstance<ChatPart.Text>().joinToString("") { it.text }.trim()
            return prompt.takeIf { it.isNotEmpty() }?.let { FailedTurn("interrupted.${reply.id}.${failure.id}", it) }
        }

        /** The row that shows a person's message, sent on its own or into a running turn, or an answer's first text. */
        fun rowId(rows: List<ChatRow>, messageId: String): String? =
            (rows.firstOrNull { it.id == "user.$messageId" || it.id == "steering.$messageId" || it.id == "event.$messageId" }
                ?: rows.firstOrNull { it is AssistantText && it.messageId == messageId })?.id

        /** Tools the desktop never renders as a row. */
        private fun isHidden(tool: ChatPart.Tool) = tool.toolName == "skill" || tool.isQuestionCard

        /** [rows] with a card for each open question, ahead of the end marker. */
        fun withQuestions(rows: List<ChatRow>, open: List<BotQuestion>, messages: List<ChatMessage>): List<ChatRow> {
            // A secret, an integration and a plan already have their own card at the call.
            val drawn = messages.flatMap { it.parts }.filterIsInstance<ChatPart.Tool>().mapNotNullTo(mutableSetOf()) {
                when {
                    it.toolName == "plan_create" -> it.toolCallId
                    it.secretRequest != null || it.isIntegrationRequest -> it.decisionRequestId
                    else -> null
                }
            }
            val cards = open.filter { it.request.id !in drawn }.map(::Question)
            return if (cards.isEmpty()) rows else rows.filter { it != Bottom } + cards + Bottom
        }

        /** `presence`: how the conversation's computer stands right now. */
        fun rows(session: ChatSession, presence: ComputerPresence = ComputerPresence.Online): List<ChatRow> = rows(
            messages = session.messages,
            isStreaming = session.isStreaming,
            phaseLabel = session.phaseLabel,
            runtimeStatus = session.runtimeLabel,
            runtimeTurnActive = session.runtimeTurnActive,
            cancelRequested = session.isNative && session.cancelRequested,
            error = session.error,
            stoppedByUser = session.stoppedByUser,
            downloads = if (session.canReadDownloads) session.downloads else emptyList(),
            timeline = session.timelineEvents,
            waiting = session.waitingAnswers,
            hasEarlier = session.baseIndex > 0,
            localSender = session::localSender,
            presence = presence,
            sendQueued = session.serverQueue.items.isNotEmpty(),
            failed = session.rejectedSubmission?.let { it.text.trim().ifEmpty { Words(R.string.convtext_photo_title) } },
            reactable = session.canReact,
            shownReactions = { session.reactionDrafts.shown(it.id, it.reactions) },
        )

        internal fun rows(
            messages: List<ChatMessage>,
            isStreaming: Boolean = false,
            phaseLabel: String? = null,
            runtimeStatus: String? = null,
            runtimeTurnActive: Boolean = false,
            cancelRequested: Boolean = false,
            error: String? = null,
            stoppedByUser: Boolean = false,
            downloads: List<ai.nuphos.android.data.TransferDownloadGroup> = emptyList(),
            timeline: List<AgentConversationDetail.TimelineEvent> = emptyList(),
            /** What each answered question's answer still waits for, by request id. */
            waiting: Map<String, String> = emptyMap(),
            hasEarlier: Boolean = false,
            localSender: (String) -> MessageAttribution? = { null },
            presence: ComputerPresence = ComputerPresence.Online,
            /** A send waits in the server queue: its computer is already being woken or waited for. */
            sendQueued: Boolean = false,
            /** The text of a message the server rejected; [error] is its reason. */
            failed: String? = null,
            /** The viewer may add a reaction: a finished message offers it on a long press. */
            reactable: Boolean = false,
            /** A message's reactions with the viewer's changes the server has not caught up with yet. */
            shownReactions: (ChatMessage) -> List<MessageReaction> = { it.reactions },
        ): List<ChatRow> {
            val rows = mutableListOf<ChatRow>()
            // A refusal calls the computer offline whichever it is: say why the agent is not there instead.
            @Suppress("NAME_SHADOWING")
            val error = if (presence is ComputerPresence.Unavailable && error == Words(R.string.convtext_runtime_offline)) presence.reason else error
            // Only a citation a row actually shows hides the card: a part still streaming stays Markdown.
            val cited = messages.withIndex().filter { it.value.role == ChatMessage.Role.Assistant }.flatMap { (index, message) ->
                message.parts.filterIsInstance<ChatPart.Text>().filterNot { streaming(isStreaming && index == messages.lastIndex, it) }
            }.flatMapTo(mutableSetOf()) { ReplyFiles.cited(it.text) }
            val anchoredDownloads = AgentDownloads.anchor(downloads.filter { it.groupId !in cited }, messages)
            val groups = downloads.associateBy { it.groupId }
            val events = timeline.distinctBy { it.at to it.text }.sortedBy { it.at }.groupBy { event ->
                messages.indexOfFirst { it.createdAt?.isAfter(event.at) == true }
            }
            fun eventRows(index: Int) = events[index].orEmpty().map { Hint("event.${it.at}.${it.text}", it.text, false) }
            val lastApprovalCallId = lastPendingApproval(messages)
            val steeringIds = mutableSetOf<String>()
            val steeringSenders = linkedMapOf<String, MessageAttribution>()
            messages.flatMap { it.parts }.filterIsInstance<ChatPart.Data>().filter { it.name == "steering" }.forEach { part ->
                val id = part.data["id"]?.stringValue
                val sender = MessageAttribution.parse(part.data["metadata"])
                if (id != null && sender != null) steeringSenders.putIfAbsent(id, sender)
            }
            fun reactionRow(message: ChatMessage, mine: Boolean) {
                // The row keeps the server's copy: it lays the viewer's pending change over it itself.
                if (shownReactions(message).isNotEmpty()) rows += Reactions("reactions.${message.id}", message.id, message.reactions, mine)
            }
            for ((index, message) in messages.withIndex()) {
                if (index > 0 || !hasEarlier) rows += eventRows(index)
                val previous = messages.getOrNull(index - 1)?.createdAt
                when (message.role) {
                    ChatMessage.Role.User -> {
                        val sender = MessageAttribution.parse(message.metadata) ?: if (message.metadata == null) localSender(message.id) else null
                        if (sender?.isEvent != true && ChatTime.showsTimestamp(message.createdAt, previous) && message.createdAt != null) {
                            rows += Timestamp("time.${message.id}", message.createdAt)
                        }
                        val display = TransferUpload.display(message.parts)
                        val text = display.text
                        val pictures = message.parts.filterIsInstance<ChatPart.File>().filter { it.mediaType.startsWith("image/") }
                        val uploads = display.uploadsBeside(pictures)
                        val images = pictures.map { it.url }
                        val answered = if (sender?.id == AnsweredQuestion.SENDER && sender.isEvent) AnsweredQuestion.all(message, text, messages) else null
                        if (answered != null) {
                            // Its answer has not reached the agent yet: the last line says what it waits for.
                            val note = AnsweredQuestion.Notice.parse(text.trim())?.requestId?.let(waiting::get)
                            rows += answered.mapIndexed { at, question ->
                                Answered("answered.${message.id}.$at", if (at == answered.lastIndex) question.copy(waiting = note) else question)
                            }
                        } else if (text.isNotEmpty() || images.isNotEmpty() || uploads.isNotEmpty()) {
                            val user = User("user.${message.id}", message.id, text, images, uploads, sender, reactable && sender?.isEvent != true, pictures.map { it.filename })
                            rows += if (sender?.isEvent == true) Event("event.${message.id}", user) else user
                            if (sender?.isEvent != true) reactionRow(message, mine = true)
                        }
                    }
                    ChatMessage.Role.Assistant -> {
                        val isLive = isStreaming && index == messages.lastIndex
                        // A turn still open, running or waiting for an approval, has no finished message: no reactions show or are offered yet.
                        val open = index == messages.lastIndex && (runtimeTurnActive ||
                            message.parts.any { it is ChatPart.Tool && it.state == ChatPart.Tool.State.ApprovalRequested })
                        val finished = !isLive && !open
                        val offers = reactable && finished
                        rows += assistantRows(message, isLive, lastApprovalCallId, steeringIds, steeringSenders, groups)
                            .map { if (finished && it is AssistantText) it.copy(reactable = offers, finished = true) else it }
                        rows += anchoredDownloads[message.id].orEmpty().map { Downloads("downloads.${it.groupId}", it) }
                        if (!isLive && !open && message.hasRenderableContent) reactionRow(message, mine = false)
                        if (message.stoppedByUser == true && !isLive && message.parts.none { interruption(it)?.reason == "cancelled" }) {
                            val calls = message.parts.count { it is ChatPart.Tool }
                            val text = if (calls == 0) Words(R.string.convtext_stopped_by_you) else Words.plural(R.plurals.convtext_stopped_by_you_calls, calls, calls)
                            rows += Hint("stopped.${message.id}", text, false)
                        }
                    }
                    ChatMessage.Role.System -> Unit
                }
            }
            rows += eventRows(-1)
            // A native runtime reports its own status; it's the transcript's last row, as on iOS.
            if (!runtimeStatus.isNullOrBlank()) rows += Activity(runtimeStatus, live = isStreaming || runtimeTurnActive)
            else if (isStreaming || !phaseLabel.isNullOrBlank()) rows += Activity(phaseLabel, live = isStreaming)
            if (cancelRequested) rows += Hint("cancel-requested", Words(R.string.convtext_cancellation_requested), false)
            val latestFailure = messages.lastOrNull()?.takeIf { it.role == ChatMessage.Role.Assistant }
                ?.parts?.asReversed()?.firstNotNullOfOrNull(::interruption)
            if (failed != null) rows += Failed(failed, error?.takeIf { !stoppedByUser })
            val shownError = error?.takeIf { text -> failed == null && !stoppedByUser &&
                !(latestFailure?.reason != "cancelled" && latestFailure?.message == text) }
            if (shownError != null) rows += Hint("error", shownError, true)
            else if (!isStreaming && !runtimeTurnActive && !sendQueued) when (presence) {
                // Said before the message goes, with the way on: another runtime.
                ComputerPresence.Offline -> rows += Hint("runtime-offline", Words(R.string.convtext_runtime_offline), true)
                is ComputerPresence.Unavailable -> rows += Hint("runtime-offline", presence.reason, true)
                // Sending resumes a paused Box, so nothing points away from it.
                is ComputerPresence.Paused -> rows += Hint("runtime-paused", Words(R.string.convtext_runtime_paused, presence.label), false)
                // A starting Box comes online by itself, so nothing points away from it either.
                is ComputerPresence.Starting -> rows += Hint("runtime-starting", Words(R.string.convtext_runtime_starting, presence.label), false)
                ComputerPresence.Online -> Unit
            }
            rows += Bottom
            return rows
        }

        private fun streaming(live: Boolean, part: ChatPart.Text) = live && part.state == ChatPart.StreamState.Streaming

        private fun assistantRows(message: ChatMessage, live: Boolean, lastApprovalCallId: String?, steeringIds: MutableSet<String>, steeringSenders: Map<String, MessageAttribution>, groups: Map<String, ai.nuphos.android.data.TransferDownloadGroup>): List<ChatRow> {
            val body = mutableListOf<ChatRow>()
            message.parts.forEachIndexed { pi, part ->
                when (part) {
                    is ChatPart.Text -> {
                        val streaming = streaming(live, part)
                        val segments = if (streaming) listOf(ReplyFiles.Segment.Text(part.text)) else ReplyFiles.segments(part.text)
                        segments.forEachIndexed { si, segment ->
                            val id = if (segments.size == 1) "text.${message.id}.$pi" else "text.${message.id}.$pi.$si"
                            when (segment) {
                                is ReplyFiles.Segment.Text -> if (segment.text.isNotBlank()) body += AssistantText(id, message.id, segment.text, streaming)
                                // A group no longer listed (expired) still gets its card, which says so.
                                is ReplyFiles.Segment.Files -> body += Downloads(id, groups[segment.groupId]
                                    ?: ai.nuphos.android.data.TransferDownloadGroup(segment.groupId, "", emptyList()))
                            }
                        }
                    }
                    is ChatPart.Reasoning -> {
                        if (part.text.isNotEmpty()) body += Reasoning("reasoning.${message.id}.$pi", part)
                    }
                    is ChatPart.Tool -> {
                        if (!isHidden(part)) {
                            body += Tool("tool.${message.id}.${part.toolCallId}", message.id, part, part.toolCallId == lastApprovalCallId)
                        }
                    }
                    is ChatPart.Other if interruption(part) != null -> {
                        val failure = requireNotNull(interruption(part))
                        body += Hint("interrupted.${message.id}.${failure.id}",
                            if (failure.reason == "cancelled") Words(R.string.failed_turn_stopped) else failure.message,
                            failure.reason != "cancelled")
                    }
                    is ChatPart.Data if part.name == "steering" -> {
                        val id = part.data["id"]?.stringValue?.takeIf { it.isNotBlank() }
                        val text = part.data["text"]?.stringValue
                        if (id != null && text != null && text.isNotBlank() && steeringIds.add(id)) {
                            val sender = steeringSenders[id]
                            val user = User("steering.$id", message.id, text, emptyList(), sender = sender)
                            body += if (sender?.isEvent == true) Event("steering.$id", user) else user
                        }
                    }
                    is ChatPart.Other if part.value["type"]?.stringValue == "memory-provenance" -> {
                        val v = part.value
                        val labels = v["labels"]?.objectValue.orEmpty()
                        fun entries(key: String, scope: String) =
                            (v[key]?.arrayValue ?: emptyList()).mapNotNull { it.stringValue }.map {
                                MemoryEntry(it, if (scope == "team") labels[it]?.stringValue?.takeIf { label -> label.isNotBlank() } ?: "Memory label unavailable" else "Details unavailable", scope)
                            }
                        val seen = mutableSetOf<String>()
                        val all = (entries("recalledPersonalIds", "personal") + entries("fetchedPersonalIds", "personal") +
                            entries("recalledTeamIds", "team") + entries("fetchedTeamIds", "team"))
                            .filter { seen.add(it.id) }
                        val fetched = v["fetchedIds"]?.arrayValue?.size ?: 0
                        if (all.isNotEmpty() || fetched > 0) {
                            body += MemoryRecall("recall.${message.id}.${v["turnKey"]?.stringValue ?: pi}", all, fetched)
                        }
                    }
                    is ChatPart.Other if part.value["type"]?.stringValue == "memory-ingest" -> {
                        val v = part.value
                        val created = v["memoriesCreated"]?.numberValue?.toInt() ?: 0
                        val updated = v["memoriesUpdated"]?.numberValue?.toInt() ?: 0
                        if (created > 0 || updated > 0) {
                            body += Memory("memory.${message.id}.${v["eventId"]?.stringValue ?: pi}", created, updated)
                        }
                    }
                    else -> Unit
                }
            }
            if (live) while (body.lastOrNull() is Reasoning) body.removeAt(body.lastIndex)
            val segmented = toolRuns(body, live)
            // Receipts preserve the interleaving of the user's steering and the agent's work.
            if (live || segmented.any { it is User || it is Event }) return segmented
            val end = foldEnd(segmented, message.stoppedByUser == true) ?: return segmented
            fun foldable(row: ChatRow) = when (row) {
                is Reasoning, is AssistantText -> true
                is Tool -> row.part.kind != ChatPart.Tool.Kind.Plan && row.part.kind != ChatPart.Tool.Kind.Question &&
                    row.part.state != ChatPart.Tool.State.ApprovalRequested && ThreadReference.from(row.part) == null &&
                    ToolCard.from(row.part) == null
                is ToolRun -> row.rows.none { it is Tool && it.part.state == ChatPart.Tool.State.ApprovalRequested }
                else -> false
            }
            val intermediate = segmented.take(end).filter(::foldable)
            if (intermediate.sumOf(::workSteps) < 2) return segmented
            // One fold per turn, as on iOS: rows that stay visible are lifted out below it.
            val start = segmented.indexOfFirst(::foldable)
            val work = Work("work.${message.id}.${segmented[start].id}", intermediate, workDuration(message))
            return segmented.take(start) + work + segmented.subList(start, end).filterNot(::foldable) + segmented.drop(end)
        }

        /**
         * Where the fold ends: a finished turn folds up to its answer; a turn cut short folds up to
         * the notice, keeping any answer text just before it in the open. iOS `ChatRow.foldEnd`.
         */
        private fun foldEnd(body: List<ChatRow>, stopped: Boolean): Int? {
            val notice = body.indexOfLast { it is Hint }
            if (notice >= 0) {
                var split = notice
                while (split > 0 && body[split - 1] is AssistantText) split--
                return split
            }
            if (stopped) return body.size
            return body.indexOfLast { it is AssistantText }.takeIf { it >= 0 }
        }

        /** How many steps a folded row stands for; narration is not a step. */
        internal fun workSteps(row: ChatRow): Int = when (row) {
            is ToolRun -> row.rows.count { it is Tool }
            is AssistantText -> 0
            else -> 1
        }

        /** iOS `ToolLineRow.label`: whitespace collapsed to single spaces, cut at 95 characters. */
        fun toolLineLabel(label: String): String {
            val raw = label.split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ")
            return if (raw.length > 95) raw.take(95) + "…" else raw
        }

        /** iOS `ToolRuns.isPlainTool`: the calls that render as one line in a run. */
        internal fun isPlainTool(part: ChatPart.Tool) = part.kind != ChatPart.Tool.Kind.Plan &&
            part.kind != ChatPart.Tool.Kind.Question && part.kind != ChatPart.Tool.Kind.Chart &&
            part.toolName != "render_artifact" && !isHidden(part) && ThreadReference.from(part) == null

        /**
         * The desktop's `segmentParts`: plain tool calls, and the thinking between them, form one run,
         * even a single call; narration and cards end it. A run is live while its latest call runs.
         */
        internal fun toolRuns(rows: List<ChatRow>, live: Boolean): List<ChatRow> {
            fun plain(row: ChatRow) = row is Tool && isPlainTool(row.part)
            val result = mutableListOf<ChatRow>()
            var index = 0
            while (index < rows.size) {
                if (!plain(rows[index])) { result += rows[index++]; continue }
                var end = index + 1
                var lastTool = index
                while (end < rows.size && (plain(rows[end]) || rows[end] is Reasoning)) {
                    if (plain(rows[end])) lastTool = end
                    end++
                }
                val first = rows[index] as Tool
                val latest = rows[lastTool] as Tool
                result += ToolRun("run.${first.messageId}.${first.part.toolCallId}", rows.subList(index, lastTool + 1).toList(),
                    live && !latest.part.isFinished)
                index = lastTool + 1
            }
            return result
        }

        /** `12s`, `3m 5s`, `1h 20m`: the desktop's `formatWorkDuration`. */
        fun formatWorkDuration(seconds: Int): String = when {
            seconds < 60 -> "${seconds}s"
            seconds < 3600 -> if (seconds % 60 > 0) "${seconds / 60}m ${seconds % 60}s" else "${seconds / 60}m"
            else -> if (seconds % 3600 / 60 > 0) "${seconds / 3600}h ${seconds % 3600 / 60}m" else "${seconds / 3600}h"
        }

        private fun workDuration(message: ChatMessage): Double? {
            var start: Double? = null
            var end: Double? = null
            for (part in message.parts) {
                if (part is ChatPart.Tool) {
                    part.startedAt?.let { start = minOf(start ?: it, it) }
                    part.completedAt?.let { end = maxOf(end ?: it, it) }
                }
            }
            val s = start ?: return null
            val e = end ?: return null
            if (e <= s) return null
            return (e - s) / 1000
        }

        private fun lastPendingApproval(messages: List<ChatMessage>): String? {
            for (m in messages.asReversed()) {
                if (m.role != ChatMessage.Role.Assistant) continue
                for (p in m.parts.asReversed()) {
                    if (p is ChatPart.Tool && p.state == ChatPart.Tool.State.ApprovalRequested) return p.toolCallId
                }
            }
            return null
        }
    }
}
