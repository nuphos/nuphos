package ai.nuphos.android.session

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.ResolvedEntity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import java.time.Instant
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Open questions read from the pending listing, as Desktop's Inbox reads them, and answered from
 * their cards. The Inbox shows them all, less those snoozed; a Bot's chat only those under the Bot.
 */
class OpenQuestions(private val source: Source, private val clock: () -> Instant = Instant::now) {
    val workspaceId: String? get() = (source as? Api)?.teamId

    interface Source {
        /** Every page of the viewer's conversations with an open question, with their parents. */
        suspend fun pending(): List<AgentConversation> = emptyList()
        /** Answers [requestId] of [sessionId]: the server wakes the agent that asked; no message is sent. */
        suspend fun answer(sessionId: String, requestId: String, answer: JsonValue) {}
        /** Closes [requestId] unanswered: the server tells the agent that asked who dismissed it, and [reason]. */
        suspend fun dismiss(sessionId: String, requestId: String, reason: String?) {}
        /** Sets [requestId] aside in its owner's Inbox until [until], or brings it back with null; the agent is not told. */
        suspend fun snooze(sessionId: String, requestId: String, until: Instant?) {}
        /** What [refs] name now, for the viewer; one the answer leaves out is one they cannot see. */
        suspend fun resolve(refs: List<EntityRef>): List<ResolvedEntity> = emptyList()
        /** [sessionId]'s stored credential selection. */
        suspend fun credentials(sessionId: String): JsonValue? = null
        /** Saves [sessionId]'s credential selection, as its picker would. */
        suspend fun saveCredentials(sessionId: String, access: JsonValue) {}
    }

    class Api(private val token: String, internal val teamId: String) : Source {
        override suspend fun pending(): List<AgentConversation> {
            val rows = mutableListOf<AgentConversation>()
            var cursor: String? = null
            // Bounded like Desktop's: a cursor never repeats a page.
            repeat(10) {
                val page = NuphosApi.conversations(token, teamId, cursor = cursor, limit = 100, pendingDecision = true, includeOnboarding = true)
                rows += page.rows
                val next = page.nextCursor
                if (!page.hasMore || next == null || next == cursor) return rows
                cursor = next
            }
            return rows
        }

        override suspend fun answer(sessionId: String, requestId: String, answer: JsonValue) {
            AgentChatApi.send("POST",
                "agent/conversations/${android.net.Uri.encode(sessionId)}/decisions/${android.net.Uri.encode(requestId)}/answer",
                token, query = listOf("teamId" to teamId), body = answer)
        }

        override suspend fun dismiss(sessionId: String, requestId: String, reason: String?) =
            AgentChatApi.dismissDecision(token, teamId, sessionId, requestId, reason)

        override suspend fun snooze(sessionId: String, requestId: String, until: Instant?) =
            AgentChatApi.snoozeDecision(token, teamId, sessionId, requestId, until)

        override suspend fun resolve(refs: List<EntityRef>): List<ResolvedEntity> {
            val body = JsonValue.obj("refs" to JsonValue.Arr(refs.map { JsonValue.obj("kind" to JsonValue.Str(it.kind.name), "id" to JsonValue.Str(it.id)) }))
            val data = AgentChatApi.send("POST", "teams/${android.net.Uri.encode(teamId)}/entity-refs/resolve", token, body = body, encodedPath = true)
            return JsonValue.parse(data)?.get("refs")?.arrayValue.orEmpty().mapNotNull(ResolvedEntity::from)
        }

        override suspend fun credentials(sessionId: String): JsonValue? =
            NuphosApi.conversationDetail(token, teamId, sessionId, tail = 1, runtimeState = false).credentialAccess

        override suspend fun saveCredentials(sessionId: String, access: JsonValue) =
            AgentChatApi.updateCredentials(token, teamId, sessionId, access)
    }

    /** What [ref] names now; unavailable when it is missing, hidden from the viewer, or could not be read. */
    suspend fun resolve(ref: EntityRef): ResolvedEntity = try {
        source.resolve(listOf(ref)).firstOrNull { it.ref == ref }
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    } ?: ResolvedEntity.unavailable(ref)

    private var listed by mutableStateOf<List<BotQuestion>>(emptyList())
    /** Answered here; hidden until the listing no longer has them open. */
    private var answered by mutableStateOf(emptySet<String>())
    /** Why the last answer to a question failed, by [BotQuestion.id], until it is answered again. */
    var failures by mutableStateOf(emptyMap<String, String>())
        private set
    /** First-load failure, cleared by the next successful refresh. */
    var loadFailure by mutableStateOf<String?>(null)
        private set

    /** False until the first listing lands. */
    var loaded by mutableStateOf(false)
        private set

    /** When the listing was last read: a snoozed question comes back with the first read after its time. */
    private var now by mutableStateOf(clock())

    /** Original questions retained to quote alongside submitted chat answers. */
    var answeredCards by mutableStateOf(emptyMap<String, BotQuestion>())
        private set
    /** The listing without questions answered or dismissed here. */
    val list: List<BotQuestion> get() = listed.filter { it.id !in answered }

    /** The Inbox's cards. A screen's is picked before answered ones leave, so a newer card never takes its place. */
    private val cards: List<BotQuestion> get() = BotQuestions.onePerScreen(listed).filter { it.id !in answered }

    /** The Inbox's list, and its badge: [cards] less what its owner snoozed until a time still to come. */
    val waiting: List<BotQuestion> get() = cards.filter { !it.request.snoozed(now) }

    /** The Inbox's Snoozed section: what [waiting] leaves out until its time. */
    val snoozed: List<BotQuestion> get() = cards.filter { it.request.snoozed(now) }

    /**
     * What waits on the viewer in [sessions], less the snoozed. Not from [waiting]: that may list
     * another Task's card for the same computer screen instead of theirs.
     */
    fun waitingIn(sessions: Set<String>): List<BotQuestion> =
        list.filter { it.sessionId in sessions && !it.request.snoozed(now) }

    /** Which of the listing's questions this list shows: all of them, or a Bot's; kept for refreshes after a save. */
    private var pick: (List<AgentConversation>) -> List<BotQuestion> = BotQuestions::open

    suspend fun refresh(pick: (List<AgentConversation>) -> List<BotQuestion> = this.pick) {
        this.pick = pick
        try {
            listed = pick(source.pending())
            now = clock()
            answered = answered intersect listed.map { it.id }.toSet()
            loadFailure = null
            loaded = true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!loaded) loadFailure = ChannelSession.postFailureMessage(e)
        }
    }

    /**
     * The asking conversation's credential selection, for an integration card to add to; null, with
     * why on its card, if it could not be read.
     */
    suspend fun storedSelection(question: BotQuestion): CredentialSelection? {
        failures = failures - question.id
        return try {
            CredentialSelection(source.credentials(question.sessionId) ?: JsonValue.Obj(emptyMap()))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failures = failures + (question.id to ChannelSession.postFailureMessage(e))
            null
        }
    }

    /**
     * Answers a question naming the member's own credentials: adds them to the asking conversation's stored
     * selection, nothing else. [connected] is the member's own, null when they could not be read, which is
     * said on the card. One not connected yet is signed in to first with [signIn], as iOS: closed, the card
     * stays to try again; failed, it says why.
     */
    suspend fun useOwn(ids: List<String>, question: BotQuestion, connected: Set<String>?, signIn: suspend (String) -> PersonalSignIn) {
        if (connected == null) {
            failures = failures + (question.id to "Couldn't load your credentials. Try again.")
            return
        }
        failures = failures - question.id
        for (provider in ids - connected) {
            when (val result = signIn(provider)) {
                PersonalSignIn.Saved -> Unit
                PersonalSignIn.Cancelled -> return
                is PersonalSignIn.Failed -> { failures = failures + (question.id to result.message); return }
            }
        }
        val stored = storedSelection(question) ?: return
        val own = stored.ids["personalCredentialIds"].orEmpty() + ids
        select(stored.copy(ids = stored.ids + ("personalCredentialIds" to own)), question)
    }

    /**
     * Saves the asking conversation's selection, as its credential picker would. The server answers
     * the question once it adds a provider asked for; the card leaves with the listing, or says why it is still open.
     */
    suspend fun select(selection: CredentialSelection, question: BotQuestion) {
        failures = failures - question.id
        try {
            source.saveCredentials(question.sessionId, selection.json)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failures = failures + (question.id to ChannelSession.postFailureMessage(e))
            return
        }
        refresh()
        if (listed.any { it.id == question.id }) {
            failures = failures + (question.id to "The selection adds no credential this question asks for.")
        }
    }

    /**
     * Answers a question from its card: one of its options, or "Done." for a to-do. The server
     * wakes the agent that asked, which replies where it asked; no message is sent. Hidden at once;
     * if the answer is refused, the card comes back with why.
     */
    fun answer(question: BotQuestion, text: String, scope: CoroutineScope, inInbox: Boolean = false) =
        answer(question, if (question.request.options.orEmpty().contains(text))
            JsonValue.obj("choices" to JsonValue.Arr(listOf(JsonValue.Str(text))))
        else JsonValue.obj("text" to JsonValue.Str(text)), scope, inInbox)

    /**
     * Answers a question with [body] as its form builds it: one question's choices or text, or one per question.
     * [inInbox] tells the server it was given in the Inbox, which the chat's record of it says, as on iOS (#3548).
     */
    fun answer(question: BotQuestion, body: JsonValue, scope: CoroutineScope, inInbox: Boolean = false) {
        if (!inInbox) answeredCards = answeredCards + (question.id to question)
        answered = answered + question.id
        failures = failures - question.id
        val sent = if (inInbox && body is JsonValue.Obj) JsonValue.Obj(body.value + ("answeredIn" to JsonValue.Str("inbox"))) else body
        scope.launch {
            try {
                source.answer(question.sessionId, question.request.id, sent)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                answeredCards = answeredCards - question.id
                answered = answered - question.id
                failures = failures + (question.id to ChannelSession.postFailureMessage(e))
            }
        }
    }

    /**
     * Snoozes a question out of the Inbox until [until], or brings it back with null. It moves at
     * once and stays open where it was asked; if the server refuses, it moves back with why.
     */
    fun snooze(question: BotQuestion, until: Instant?, scope: CoroutineScope) {
        val before = question.request.snoozedUntil
        snoozedHere(question.id, until?.toString())
        failures = failures - question.id
        scope.launch {
            try {
                source.snooze(question.sessionId, question.request.id, until)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                snoozedHere(question.id, before)
                failures = failures + (question.id to ChannelSession.postFailureMessage(e))
            }
        }
    }

    private fun snoozedHere(id: String, until: String?) {
        listed = listed.map { if (it.id == id) it.copy(request = it.request.copy(snoozedUntil = until)) else it }
    }

    /**
     * Dismisses a question: hidden at once and closed with [reason] for the agent that asked.
     * If the server refuses, the card comes back with why.
     */
    fun dismiss(question: BotQuestion, reason: String?, scope: CoroutineScope) {
        answered = answered + question.id
        failures = failures - question.id
        scope.launch { withContext(NonCancellable) { sendDismissal(question, reason) } }
    }

    private suspend fun sendDismissal(question: BotQuestion, reason: String?) {
        try {
            source.dismiss(question.sessionId, question.request.id, dismissReason(reason))
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            answered = answered - question.id
            failures = failures + (question.id to ChannelSession.postFailureMessage(e))
        }
    }
}
