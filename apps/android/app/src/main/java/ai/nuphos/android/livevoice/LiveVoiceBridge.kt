package ai.nuphos.android.livevoice

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.RuntimeObservation
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/** An open Bot question, as the voice model is told of it. */
data class LiveVoiceOpenQuestion(val id: String, val question: String, val options: List<String>? = null)

/** The question as the voice model is told of it: the request's id, text and options. */
fun BotQuestion.toLiveVoice() = LiveVoiceOpenQuestion(request.id, request.question, request.options)

/** The 1:1 Bot chat that `ask_nuphos` posts to and reads replies from. */
interface LiveVoiceChannelLink {
    val botId: String
    suspend fun postMessage(id: String, text: String)
    suspend fun readPosts(): List<ChannelPost>
    suspend fun readOpenQuestions(): List<LiveVoiceOpenQuestion>
    suspend fun isBotWorking(): Boolean
    suspend fun isBotOffline(): Boolean
}

/**
 * Bridges the model's `ask_nuphos` tool calls to a 1:1 Bot chat (#7249, #7392): posts the spoken request,
 * reports a newly opened Bot question at once, waits for the Bot's turn to end, and answers with a short
 * spoken summary while the full reply stays in the chat. Runs on one thread, [scope]'s.
 */
class ChannelAskNuphosBridge(
    private val scope: CoroutineScope,
    private val link: LiveVoiceChannelLink,
    private val onRespond: (LiveVoiceFunctionResponse) -> Unit,
    private val onPendingChange: (Int, String?) -> Unit = { _, _ -> },
    private val newId: () -> String = { UUID.randomUUID().toString().lowercase() },
    private val now: () -> Instant = Instant::now,
    private val pollMs: Long = 4_000,
) {
    private class Run(val call: LiveVoiceFunctionCall, val messageId: String, val requestText: String, var postedAt: Instant) {
        var posted = false
        var seenPost = false
        val knownQuestions = mutableSetOf<String>()
        val toldQuestions = mutableSetOf<String>()
    }

    private val runs = mutableListOf<Run>()
    private val cancelled = mutableSetOf<String>()
    private val consumedPosts = mutableSetOf<String>()
    private var closed = false
    private var checking = false
    private var recheck = false
    private var poll: Job? = null

    fun ask(calls: List<LiveVoiceFunctionCall>) {
        if (closed) return
        for (call in calls) {
            val request = call.args["request"]?.stringValue?.trim().orEmpty()
            if (call.name != "ask_nuphos" || request.isEmpty()) {
                onRespond(LiveVoiceFunctionResponse(call.id, call.name, mapOf("error" to JsonValue.Str("Unknown request."))))
                continue
            }
            val run = Run(call, newId(), request, now())
            runs += run
            notifyPending()
            scope.launch { send(run, request) }
        }
    }

    fun cancel(ids: List<String>) {
        cancelled += ids
        val before = runs.size
        runs.removeAll { it.call.id in ids }
        if (runs.isEmpty()) stopPolling()
        if (runs.size != before) notifyPending()
    }

    fun notifyChanged() {
        if (closed || runs.isEmpty()) return
        scope.launch { check() }
    }

    fun close() {
        closed = true
        stopPolling()
        runs.clear()
        notifyPending()
    }

    private suspend fun send(run: Run, request: String) {
        // Questions open before this request are not answers to it.
        runCatching { link.readOpenQuestions() }.getOrNull().orEmpty().forEach { run.knownQuestions += it.id }
        if (closed || run !in runs) return
        try {
            link.postMessage(run.messageId, request)
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { fail(run, e.message ?: "The request could not be posted."); return }
        if (closed || run !in runs) return
        run.posted = true
        run.postedAt = now()
        ensurePolling()
        check()
    }

    /** Reads the chat once and settles what it can; a read that lands during another reads again after it. */
    suspend fun check() {
        if (closed || runs.isEmpty()) return
        if (checking) { recheck = true; return }
        checking = true
        try {
            val (posts, questions, working) = coroutineScope {
                val posts = async { runCatching { link.readPosts() }.getOrNull() }
                val questions = async { runCatching { link.readOpenQuestions() }.getOrDefault(emptyList()) }
                val working = async { link.isBotWorking() }
                Triple(posts.await(), questions.await(), working.await())
            }
            if (closed) return
            announce(questions)
            if (posts != null) settle(posts, working)
            settleTimeouts()
            if (runs.any { it.posted } && link.isBotOffline()) {
                runs.filter { it.posted }.forEach { fail(it, "The Bot is offline and could not reply.", IN_CHAT) }
            }
        } finally {
            checking = false
            if (recheck && !closed && runs.isNotEmpty()) { recheck = false; scope.launch { check() } }
        }
    }

    private fun announce(questions: List<LiveVoiceOpenQuestion>) {
        val posted = runs.filter { it.posted }
        if (posted.isEmpty()) return
        for (asked in questions) {
            val target = posted.firstOrNull { asked.id !in it.knownQuestions && asked.id !in it.toldQuestions } ?: continue
            runs.forEach { it.toldQuestions += asked.id }
            val payload = mutableMapOf<String, JsonValue>(
                "needs_input" to JsonValue.Str(asked.question),
                "details" to JsonValue.Str("The question is waiting in the chat."),
            )
            asked.options?.takeIf { it.isNotEmpty() }?.let { payload["options"] = JsonValue.Arr(it.map(JsonValue::Str)) }
            reply(target, payload, willContinue = true)
        }
    }

    private fun settle(posts: List<ChannelPost>, working: Boolean) {
        val indexById = posts.withIndex().associate { it.value.id to it.index }
        val oldest = posts.firstOrNull()?.sentAt
        val botPosts = posts.withIndex().filter { (_, post) ->
            post.id !in consumedPosts && post.isAgent && post.senderId == link.botId && !post.isRecord && post.text.isNotBlank()
        }
        for (run in runs.toList()) {
            if (!run.posted || run !in runs) continue
            val postIndex = indexById[run.messageId]
            if (postIndex == null) {
                val scrolledPast = run.seenPost || (posts.size >= TAIL_LIMIT && oldest != null && oldest > run.postedAt)
                if (scrolledPast) fail(run, "The reply scrolled past recent messages. Check the chat.", IN_CHAT)
                continue
            }
            run.seenPost = true
            // Wait for the Bot's turn to end, so progress posts are not spoken as the answer.
            if (working) continue
            val after = botPosts.filter { (index, post) ->
                index > postIndex && post.id !in consumedPosts && post.replyTo?.id.let { quotedId -> quotedId == null || quotedId == run.messageId }
            }
            if (after.isEmpty()) continue
            val quoted = after.filter { it.value.replyTo?.id == run.messageId }
            val matched = quoted.ifEmpty { after }
            matched.forEach { consumedPosts += it.value.id }
            drop(run)
            reply(run, mapOf(
                "result" to JsonValue.Str(LiveVoiceProtocol.spokenText(matched.last().value.text)),
                "details" to JsonValue.Str(IN_CHAT)))
            // Requests posted back to back before the Bot replied were answered together, in one turn.
            if (quoted.isEmpty()) {
                val last = matched.last().index
                for (other in runs.toList()) {
                    val otherIndex = indexById[other.messageId]
                    if (!other.posted || otherIndex == null || otherIndex >= last) continue
                    drop(other)
                    reply(other, mapOf("result" to JsonValue.Str("Covered in the reply just posted."), "details" to JsonValue.Str(IN_CHAT)))
                }
            }
        }
    }

    private fun settleTimeouts() {
        val current = now()
        for (run in runs.toList()) {
            if (run.posted && current.epochSecond - run.postedAt.epochSecond >= MAX_WAIT_SECONDS) {
                fail(run, "The Bot did not reply in time. Check the chat for updates.", IN_CHAT)
            }
        }
    }

    private fun reply(run: Run, response: Map<String, JsonValue>, willContinue: Boolean = false) {
        if (run.call.id in cancelled) return
        onRespond(LiveVoiceFunctionResponse(run.call.id, run.call.name, response, scheduling = "WHEN_IDLE", willContinue = if (willContinue) true else null))
    }

    private fun fail(run: Run, error: String, details: String? = null) {
        drop(run)
        val payload = mutableMapOf<String, JsonValue>("error" to JsonValue.Str(error))
        details?.let { payload["details"] = JsonValue.Str(it) }
        reply(run, payload)
    }

    private fun drop(run: Run) {
        runs.remove(run)
        if (runs.isEmpty()) stopPolling()
        notifyPending()
    }

    private fun ensurePolling() {
        if (poll != null || closed || runs.isEmpty()) return
        poll = scope.launch {
            while (isActive) {
                delay(pollMs)
                if (closed || runs.isEmpty()) break
                check()
            }
        }
    }

    private fun stopPolling() { poll?.cancel(); poll = null }

    private fun notifyPending() = onPendingChange(runs.size, runs.lastOrNull()?.requestText)

    companion object {
        const val IN_CHAT = "The full answer is in the chat."
        const val MAX_WAIT_SECONDS = 5 * 60L
        const val TAIL_LIMIT = 50
    }
}

/** Connects a [ChannelSession] and the [AgentStore] to [ChannelAskNuphosBridge]. */
class ChannelSessionLiveVoiceLink(
    private val channel: ChannelSession,
    private val store: AgentStore,
    override val botId: String,
) : LiveVoiceChannelLink {
    override suspend fun postMessage(id: String, text: String) = channel.postSpokenMessage(id, text)

    override suspend fun readPosts(): List<ChannelPost> {
        channel.refresh(force = true)
        return channel.stored
    }

    override suspend fun readOpenQuestions(): List<LiveVoiceOpenQuestion> {
        if (channel.questionsBotId == null) return emptyList()
        channel.refreshQuestions()
        return channel.questions.map { it.toLiveVoice() }
    }

    override suspend fun isBotWorking(): Boolean {
        val runtime = store.agentRuntime(botId)
        return RuntimeObservation.typingIn(runtime, channel.channelId) && !RuntimeObservation.holdsRequest(runtime)
    }

    override suspend fun isBotOffline(): Boolean =
        channel.agents.firstOrNull { it.sessionId == botId }?.presence?.state == "offline"
}
