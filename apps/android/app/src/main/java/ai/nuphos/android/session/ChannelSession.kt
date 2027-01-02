package ai.nuphos.android.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.BotFaces
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.ChannelReply
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.ResolvedEntity
import ai.nuphos.android.model.ReactionDrafts
import ai.nuphos.android.model.Reactor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.AttachmentTransfers
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SseClient
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.channels.Channel
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.ComposerSubmission

/**
 * A chat: people and agents talking. It runs no agent of its own; each agent
 * answers from its own session. Read the same way as Desktop and iOS: a cheap
 * `tail=1` probe, and the full read only when the chat changed.
 */
class ChannelSession(
    val teamId: String,
    val channelId: String,
    title: String,
    private val transport: Transport,
    private val kept: LaunchChats.Login? = null,
    /** False for a read ahead of the chat being opened, which only replaces what the device keeps. */
    openKept: Boolean = true,
) {
    interface Transport : OpenQuestions.Source {
        suspend fun detail(tail: Int): AgentConversationDetail
        /** The messages before the index [before], as many as one read gives, with the index of the first. */
        suspend fun before(before: Int): AgentConversationDetail = throw UnsupportedOperationException()
        suspend fun agents(): List<ChannelAgent>
        suspend fun attachment(groupId: String): TransferDownloadGroup
        /** Uploads a post's files to the transfer store and returns their group. */
        suspend fun upload(attachments: List<ComposerAttachment>): String
        /** [upload], telling [onProgress] how far the files have gone. */
        suspend fun upload(attachments: List<ComposerAttachment>, onProgress: (AttachmentTransfers.Progress) -> Unit): String = upload(attachments)
        /** `POST …/channel-messages` with `{text, id, upload, replyTo, mentions}`; a repeated id is not posted twice. */
        suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>)
        /**
         * Follows which of the team's conversations change (#3906) until the stream ends or fails:
         * [opened] once it is up, [changed] with each changed session. False when the backend has
         * no such stream, so the chat keeps polling.
         */
        suspend fun changes(opened: () -> Unit, changed: (String) -> Unit): Boolean = false
        /**
         * `GET /teams/:id/agent-runtimes/:runtimeId/status`: whether the runtime is up. With [wake], a paused
         * Box it runs on is woken too, as iOS asks before a post to a paused computer (ChannelSession.swift:319-321).
         */
        suspend fun runtimeOnline(runtimeId: String, wake: Boolean): Boolean = false
        /** `PUT` adds and `DELETE` removes the viewer's [emoji] on a post. */
        suspend fun react(messageId: String, emoji: String, add: Boolean): Unit = throw UnsupportedOperationException()
    }

    class Api(private val token: String, private val teamId: String, private val channelId: String) : Transport {
        override suspend fun detail(tail: Int) = NuphosApi.conversationDetail(token, teamId, channelId, tail, runtimeState = false)
        override suspend fun before(before: Int) = NuphosApi.messagesBefore(token, teamId, channelId, before, MAX_TAIL)
        override suspend fun agents() = NuphosApi.channelAgents(token, teamId, channelId)
        override suspend fun attachment(groupId: String) = NuphosApi.channelAttachment(token, teamId, channelId, groupId)
        private val transfers = AttachmentTransfers()
        override suspend fun upload(attachments: List<ComposerAttachment>) = upload(attachments) {}
        override suspend fun upload(attachments: List<ComposerAttachment>, onProgress: (AttachmentTransfers.Progress) -> Unit): String {
            val pending = transfers.retain(attachments)
            return transfers.prepare(token, teamId, pending, allowed = { AiAccess.bind(token)() }, onProgress = onProgress).groupId
        }
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) {
            val body = buildList {
                add("text" to JsonValue.Str(text)); add("id" to JsonValue.Str(id))
                if (upload != null) add("upload" to JsonValue.Str(upload))
                if (replyTo != null) add("replyTo" to JsonValue.Str(replyTo))
                if (mentions.isNotEmpty()) add("mentions" to JsonValue.Arr(mentions.map { JsonValue.Str(it) }))
            }
            AgentChatApi.send("POST", "agent/conversations/${android.net.Uri.encode(channelId)}/channel-messages", token,
                query = listOf("teamId" to teamId), body = JsonValue.obj(*body.toTypedArray()))
        }
        override suspend fun changes(opened: () -> Unit, changed: (String) -> Unit): Boolean {
            val request = okhttp3.Request.Builder()
                .url("${NuphosApi.baseUrl(token)}/teams/${android.net.Uri.encode(teamId)}/agent-changes")
                .header("Authorization", "Bearer $token")
                .header("Accept", "text/event-stream")
                .header("Accept-Encoding", "identity")
                .header("x-atlas-client", ai.nuphos.android.data.Http.clientHeader())
                .build()
            try {
                // Nothing comes until the first change or 5 s heartbeat; three missed is a dead stream.
                SseClient.events(request, firstByteTimeoutMs = 15_000, idleTimeoutMs = 15_000, onOpen = opened).collect { event ->
                    JsonValue.parse(event.data)?.get("sessionId")?.stringValue?.let(changed)
                }
            } catch (e: SseClient.Failure.BadStatus) {
                if (e.code == 404) return false
                throw e
            }
            return true
        }
        override suspend fun runtimeOnline(runtimeId: String, wake: Boolean): Boolean {
            val data = AgentChatApi.send("GET", "teams/${android.net.Uri.encode(teamId)}/agent-runtimes/${android.net.Uri.encode(runtimeId)}/status",
                token, query = if (wake) listOf("wake" to "1") else emptyList(), encodedPath = true)
            return JsonValue.parse(data)?.get("online")?.boolValue == true
        }
        override suspend fun react(messageId: String, emoji: String, add: Boolean) =
            AgentChatApi.setReaction(token, teamId, channelId, messageId, emoji, add)
        override suspend fun resolve(refs: List<EntityRef>) = questions.resolve(refs)
        private val questions = OpenQuestions.Api(token, teamId)
        override suspend fun pending() = questions.pending()
        override suspend fun answer(sessionId: String, requestId: String, answer: JsonValue) =
            questions.answer(sessionId, requestId, answer)
        override suspend fun dismiss(sessionId: String, requestId: String, reason: String?) =
            questions.dismiss(sessionId, requestId, reason)
        override suspend fun credentials(sessionId: String) = questions.credentials(sessionId)
        override suspend fun saveCredentials(sessionId: String, access: JsonValue) = questions.saveCredentials(sessionId, access)
    }

    var title by mutableStateOf(title)
        private set
    /** The chat's icon: the members other than the viewer that it shows. */
    var faces by mutableStateOf<List<ChatFace>>(emptyList())
    /** The group's own photo, which its icon shows in place of the faces. */
    var groupPhoto by mutableStateOf<String?>(null)
    /** The Bot this is the 1:1 chat of; null in a group chat, even one with only a Bot in it. */
    var botId by mutableStateOf<String?>(null)
    /** The Bot whose questions this chat shows: the backend's choice, named chat or not. */
    var questionsBotId by mutableStateOf<String?>(null)
        private set
    var stored by mutableStateOf<List<ChannelPost>>(emptyList())
        private set
    var events by mutableStateOf<List<AgentConversationDetail.TimelineEvent>>(emptyList())
        private set
    var agents by mutableStateOf<List<ChannelAgent>>(emptyList())
        private set
    /** The conversation record owner (`detail.owner.id`), excluded from Add people in a Bot DM (#7549). */
    var ownerId by mutableStateOf<String?>(null)
        private set
    var isOwner by mutableStateOf(false)
        private set
    var readOnly by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set

    /** The viewer's reactions not yet in the chat's read. */
    val reactionDrafts = ReactionDrafts()

    /**
     * Adds or removes [viewer]'s [emoji] on a post the chat has returned; false when it could not be
     * saved and was taken back. Whoever may post here may react, as on Desktop.
     */
    suspend fun react(post: ChannelPost, emoji: String, viewer: Reactor, add: Boolean): Boolean {
        if (readOnly || post.sending) return false
        return reactionDrafts.set(post.id, post.reactions, emoji, viewer, add) { transport.react(post.id, emoji, add) }
    }
    var loadError by mutableStateOf<String?>(null)
        private set
    /** The newest activity this chat reported, for its read marker. */
    var activitySeq by mutableStateOf<Long?>(null)
    /** Bumped after every read of the chat, so a failed read marker retries with the next poll. */
    var reads by mutableStateOf(0L)
        private set
    private var markedSeq: Long? = null
        private set
    private var revision: List<Any?>? = null
    /** How many messages the chat had at the read it shows; null until it shows one. */
    var messageCount: Int? = null
        private set

    /** Posts shown at once, until the chat returns them under the same id. */
    var sending by mutableStateOf<List<ChannelPost>>(emptyList())
        private set
    /** What a sending post attached, drawn from the device until it is posted. */
    var sendingAttachments by mutableStateOf<Map<String, List<ComposerAttachment>>>(emptyMap())
        private set
    /**
     * How far a sending post's files have uploaded, shown under it as in a Task's chat. Once they
     * are all out it holds [AttachmentTransfers.Progress.filesSent] until the chat returns the post.
     */
    var sendingProgress by mutableStateOf<Map<String, AttachmentTransfers.Progress>>(emptyMap())
        private set
    /** A post that could not be sent goes back into the composer. */
    var unsent by mutableStateOf<ComposerSubmission?>(null)
    /** What was shared to this chat (#5751); the composer puts it above anything already typed. */
    var shared by mutableStateOf<ComposerSubmission?>(null)
    /** The post the next one answers, quoted above the composer. */
    var replying by mutableStateOf<ChannelReply?>(null)
    /** Bumped by each Reply, so choosing the same post again still raises the keyboard. */
    var replyRequests by mutableStateOf(0)
        private set

    fun reply(to: ChannelPost) {
        replying = to.asReply()
        replyRequests++
    }

    var sendError by mutableStateOf<String?>(null)
    /** A short word over the chat as it opens, as when a new group chat couldn't bring everyone in. */
    var notice by mutableStateOf<String?>(null)
    /** The latest send, so the transcript returns to the end for it. */
    var lastSubmittedKey by mutableStateOf<String?>(null)
        private set
    /** A resend of the same post reuses its id, so a post that did land is not doubled. */
    private var retry: Pair<String, String>? = null

    val posts: List<ChannelPost> get() = stored + ChannelPost.stillSending(stored, sending)

    /** In a Bot's chat: its open questions, answered and connected on their cards as in the Inbox. */
    val open = OpenQuestions(transport)
    /** In a Bot's chat: the open questions of the Bot and of every agent under it. */
    val questions: List<BotQuestion> get() = open.list

    /** The chat the backend asks a Bot's questions in reads the pending listing, as Desktop's does; any other has none. */
    suspend fun refreshQuestions() {
        val bot = questionsBotId ?: return
        open.refresh { BotQuestions.under(bot, it) }
    }

    /**
     * One post a live voice call speaks into the chat (`ask_nuphos`): sent with the call's own [id], so a repeat is
     * not posted twice, and the chat then reads it back. Throws when the post fails.
     */
    suspend fun postSpokenMessage(id: String, text: String) {
        transport.post(text, id, null, null, emptyList())
        refresh(force = true)
    }

    /** Answers a question in this chat: the server wakes the agent that asked, which replies where it asked. */
    fun answer(question: BotQuestion, text: String, scope: kotlinx.coroutines.CoroutineScope) =
        open.answer(question, text, scope)

    /** Answers a several-question or multi-select card with what its form built. */
    fun answer(question: BotQuestion, body: ai.nuphos.android.data.JsonValue, scope: kotlinx.coroutines.CoroutineScope) =
        open.answer(question, body, scope)

    /** Dismisses a question in this chat at once, without a reason: the agent that asked is told. */
    fun dismiss(question: BotQuestion, scope: kotlinx.coroutines.CoroutineScope) = open.dismiss(question, null, scope)

    /** Why the last answer to [question] failed, shown on its card. */
    fun answerFailure(question: BotQuestion): String? = open.failures[question.id]

    /** The Bot's runtime on a paused Box, woken before the post goes out (iOS ChannelSession.swift:278-280). */
    data class BoxWake(val runtimeId: String)

    /** The post whose computer is being woken now: "Starting computer…" shows over it and the composer waits. */
    var wakingPostId by mutableStateOf<String?>(null)
        private set
    /** The computer didn't come up: "Couldn't wake the computer." and Retry over [waitingPostId]. */
    var wakeFailed by mutableStateOf(false)
        private set
    /** The post held until its computer is up; it goes out once it is, and only one is held at a time. */
    var waitingPostId by mutableStateOf<String?>(null)
        private set
    /**
     * The held post. It keeps no scope: the wake, and the post after it, run in the scope of whoever starts them,
     * which for the chat screen is the store's, so leaving the chat does not cancel them.
     */
    private class Waiting(val id: String, val text: String, val reply: ChannelReply?, val submission: ComposerSubmission, val box: BoxWake,
        val allowed: () -> Boolean, val posted: () -> Unit)
    private var waiting: Waiting? = null

    /** Nothing on its way out or waiting to go back into the composer, so the store may let this chat go. */
    val idle get() = sending.isEmpty() && waiting == null && unsent == null

    /**
     * Shown at once; files upload first, then the post goes out with their group. With [waking], the post
     * waits under "Starting computer…" until the Bot's paused computer is up, as on iOS.
     */
    fun send(submission: ComposerSubmission, viewerId: String?, viewerName: String?, viewerAvatar: String?,
             scope: kotlinx.coroutines.CoroutineScope, allowed: () -> Boolean = { true },
             posted: () -> Unit = {},
             waking: BoxWake? = null,
             newId: () -> String = { java.util.UUID.randomUUID().toString().lowercase() }): Boolean {
        val text = submission.text.trim()
        if (waiting != null || readOnly || !allowed() || (text.isEmpty() && submission.attachments.isEmpty())) return false
        // The same post is the same words and the same attached files (their own ids, not their
        // names): a post put back after a failure keeps its id, while a newly picked file never does.
        val reply = replying
        val key = (listOf(reply?.id.orEmpty(), text) + submission.attachments.map { it.id }).joinToString("\n")
        val id = retry?.takeIf { it.first == key }?.second ?: newId()
        retry = key to id
        sending = sending.filter { it.id != id } + ChannelPost(id, viewerId.orEmpty(), isAgent = false, name = viewerName ?: "You",
            avatarURL = viewerAvatar, text = text, sentAt = java.time.Instant.now(), sending = true, replyTo = reply)
        replying = null
        if (submission.attachments.isNotEmpty()) sendingAttachments = sendingAttachments + (id to submission.attachments)
        lastSubmittedKey = "post.$id"
        sendError = null
        if (waking != null) {
            waiting = Waiting(id, text, reply, submission, waking, allowed, posted)
            waitingPostId = id
            retryBoxWake(scope)
        } else submit(id, text, reply, submission, scope, allowed, posted)
        return true
    }

    private fun drop(id: String) {
        sending = sending.filter { it.id != id }
        sendingAttachments = sendingAttachments - id
        sendingProgress = sendingProgress - id
    }

    private fun submit(id: String, text: String, reply: ChannelReply?, submission: ComposerSubmission,
                       scope: kotlinx.coroutines.CoroutineScope, allowed: () -> Boolean, posted: () -> Unit) {
        scope.launch {
            try {
                val upload = if (submission.attachments.isEmpty()) null else transport.upload(submission.attachments) { progress ->
                    // A post already dropped keeps no progress behind.
                    if (sending.any { it.id == id }) sendingProgress = sendingProgress + (id to progress)
                }
                // The files are up; the post itself is on its way, and reads as sending until the chat has it.
                if (upload != null && sending.any { it.id == id }) sendingProgress = sendingProgress +
                    (id to AttachmentTransfers.Progress(AttachmentTransfers.Stage.Ready, filesSent = true))
                // The account, workspace, consent or chat may have changed while files uploaded.
                currentCoroutineContext().ensureActive()
                if (!allowed() || readOnly) { drop(id); return@launch }
                // Once on its way, the post finishes even if the screen that sent it leaves: cancelling here would drop
                // a post the server may already have, with no error and no Retry.
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) {
                    transport.post(text, id, upload, reply?.id, submission.mentions.map { it.id })
                    retry = null
                    // Only for the identity that posted: a Direct Share suggestion never outlives a sign-out (#5751).
                    if (allowed()) posted()
                }
                if (allowed()) refresh(force = true)
            } catch (e: CancellationException) {
                // The scope ended: never posted later, never put back into another composer.
                drop(id)
                throw e
            } catch (e: Exception) {
                drop(id)
                if (!allowed()) return@launch
                sendError = postFailureMessage(e)
                // With the chat closed, an earlier failed post is still here: keep both, and a reply only if they agree.
                val earlier = unsent
                unsent = if (earlier == null) submission else ComposerSubmission(
                    listOf(earlier.text, submission.text).filter { it.isNotEmpty() }.joinToString("\n\n"),
                    earlier.attachments + submission.attachments, (earlier.mentions + submission.mentions).distinct())
                replying = reply.takeIf { earlier == null || replying?.id == it?.id }
            }
        }
    }

    /**
     * Wakes the held post's computer and sends the post once it is up, as iOS (ChannelSession.swift:313-347):
     * the first check wakes it, then it is asked every [wakeCheckMs] up to [wakeChecks] times, about 90 s.
     * It runs in [scope], which must outlive the wake row: an ended scope starts nothing and leaves
     * Retry as it was, and a post already on its way still goes out if the scope ends.
     */
    fun retryBoxWake(scope: kotlinx.coroutines.CoroutineScope) {
        val post = waiting ?: return
        if (wakingPostId != null || !scope.isActive) return
        wakingPostId = post.id
        wakeFailed = false
        scope.launch(start = kotlinx.coroutines.CoroutineStart.ATOMIC) {
            try {
                val up = try { transport.runtimeOnline(post.box.runtimeId, wake = true) }
                    // A waking computer can still report offline until its runtime reconnects.
                    catch (e: AgentChatApi.Conflict.RuntimeBlocked) { if (e.code != "runtime_offline") throw e; false }
                var online = up
                var checks = 0
                while (!online && checks < wakeChecks) {
                    delay(wakeCheckMs)
                    checks++
                    online = try { transport.runtimeOnline(post.box.runtimeId, wake = false) }
                        catch (e: CancellationException) { throw e } catch (_: Exception) { false }
                }
                wakingPostId = null
                if (!online) { wakeFailed = true; return@launch }
                waiting = null
                waitingPostId = null
                if (!post.allowed() || readOnly) { drop(post.id); return@launch }
                submit(post.id, post.text, post.reply, post.submission, scope, post.allowed, post.posted)
            } catch (e: CancellationException) {
                // The scope ended: the held post is never sent later.
                wakingPostId = null
                wakeFailed = false
                waiting = null
                waitingPostId = null
                drop(post.id)
                throw e
            } catch (_: Exception) {
                wakingPostId = null
                wakeFailed = true
            }
        }
    }

    private var readsStarted = 0L
    private var lastApplied = 0L

    /**
     * Who is here, then the full read when the chat changed: `force` reads it anyway, and without
     * `probe` only a pushed change does. False if it could not read.
     */
    suspend fun refresh(force: Boolean = false, probe: Boolean = true): Boolean {
        val ticket = ++readsStarted
        try {
            coroutineScope {
                // Presence changes without a post: a computer coming back changes only this list.
                val listed = async { transport.agents() }
                var changed = force || !loaded || fromDevice
                if (!changed && probe) {
                    val read = transport.detail(1)
                    // The server bumps a post's activity after appending it, so the probe can see
                    // new activity under a stamp that has not changed.
                    noteActivity(read)
                    changed = stamp(read) != revision
                }
                if (changed) {
                    var size: Int
                    var detail: AgentConversationDetail
                    // A jump that reached further back while this read ran: the shorter read would drop what it found.
                    do {
                        size = tail
                        detail = transport.detail(size)
                    } while (size < tail)
                    val present = listed.await()
                    // The chat list reads a chat too: a read older than the one shown is dropped, however late it lands.
                    if (ticket > lastApplied) {
                        lastApplied = ticket
                        apply(detail, present)
                        fromDevice = false
                        keep(detail, present)
                    }
                }
                else listed.await().let { if (it != agents) agents = it }
            }
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!loaded) { loadError = "Couldn't load this chat."; loaded = true }
            return false
        } finally {
            reads++
        }
    }

    /** How many of the newest messages a read asks for: more once a jump went further back. */
    private var tail = TAIL
    /** The server holds messages older than the ones read. */
    private var hasEarlier = false

    /**
     * Reads the chat again for a post not among the ones read, then further back. One that is gone or cannot be read
     * leaves the chat as it was.
     */
    suspend fun loadBack(postId: String) {
        fun found() = stored.any { it.id == postId }
        if (!found()) refresh(force = true)
        if (found() || !hasEarlier) return
        tail = MAX_TAIL
        refresh(force = true)
        if (!found()) tail = TAIL
    }

    fun search() = ChannelSearch(transport::before)

    /** Posts a search found before the ones read stay above them, until a read no longer reaches them. */
    private var showsOlder = false

    /** Puts [older], posts up to or into the ones read, above them, so the chat can go to one. */
    fun showOlder(older: List<ChannelPost>) {
        val read = stored.mapTo(HashSet()) { it.id }
        val missing = older.takeWhile { it.id !in read }
        if (missing.isEmpty()) return
        stored = missing + stored
        showsOlder = true
    }

    /**
     * While the chat is open it is read up to its newest activity. A marker that failed is sent
     * again when this next runs; one that succeeded is not repeated.
     */
    suspend fun readUpToNewest(mark: suspend (Long) -> Unit) {
        val seq = activitySeq ?: return
        if ((markedSeq ?: -1) >= seq) return
        try {
            mark(seq)
            markedSeq = maxOf(markedSeq ?: seq, seq)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Still unread; the next poll tries again.
        }
    }

    private var polls = 0
    /** The chat reads itself while it is on screen. */
    val onScreen get() = polls > 0

    /** Why the open chat is read again: the poll's tick, a pushed change, or the change stream coming up or going down. */
    private enum class Wake { TICK, CHANGED, UP, DOWN }

    /** A pushed change waits to be read: more changes before that read need no read of their own. */
    private val changePending = AtomicBoolean(false)

    /**
     * Until cancelled, while the chat is on screen. The server pushes which conversations changed
     * (#3906), so the chat is read the moment it does, and when that stream comes up (it may have
     * missed some); it polls only while the stream is down. Its questions are polled either way.
     */
    suspend fun poll() {
        polls++
        try {
            coroutineScope {
                val wakes = Channel<Wake>(Channel.UNLIMITED)
                launch { while (true) { wakes.send(Wake.TICK); delay(POLL_MS) } }
                launch { followChanges(wakes) }
                var pushed = false
                // One read at a time, so an older read never lands over a newer one.
                for (wake in wakes) when (wake) {
                    Wake.UP -> { pushed = true; refresh(force = true) }
                    Wake.DOWN -> pushed = false
                    Wake.CHANGED -> { changePending.set(false); refresh(force = true) }
                    // A pushed chat's posts are read only when it changes; who is here still is.
                    Wake.TICK -> { refresh(force = !loaded, probe = !pushed); refreshQuestions(); resolveEntities() }
                }
            }
        } finally {
            polls--
        }
    }

    /** Follows the team's changes, waking the chat for its own, and reconnects with backoff. */
    private suspend fun followChanges(wakes: Channel<Wake>) {
        var failures = 0
        while (true) {
            val started = System.nanoTime()
            val pushes = try {
                transport.changes(opened = { wakes.trySend(Wake.UP) }) { sessionId ->
                    if (sessionId == channelId && changePending.compareAndSet(false, true)) wakes.trySend(Wake.CHANGED)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                true
            }
            // A backend from before the push: the chat keeps polling.
            if (!pushes) return
            wakes.send(Wake.DOWN)
            failures = if (System.nanoTime() - started > 30_000_000_000L) 1 else failures + 1
            delay(minOf(30_000L, 500L shl minOf(failures, 6)))
        }
    }

    /** The objects the posts name, as cards or as links in their words, as last read. */
    var entities by mutableStateOf<Map<EntityRef, ResolvedEntity>>(emptyMap())
        private set
    private var entitiesRead = 0L

    /**
     * Reads the objects the posts name: new ones at once, all of them again every 30 s, as the desktop
     * does, so a to-do done elsewhere shows done. A failed read keeps what was read before; one never
     * read shows as unavailable, as on the desktop, until the read 30 s on.
     */
    suspend fun resolveEntities(now: Long = System.currentTimeMillis()) {
        val refs = stored.flatMap { it.refs + EntityRef.linked(it.text) }.distinct()
        if (refs.isEmpty() || (now - entitiesRead < 30_000 && refs.all { it in entities })) return
        entitiesRead = now
        for (batch in refs.chunked(50)) {
            val read = try { transport.resolve(batch) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                entities = batch.associateWith { ResolvedEntity.unavailable(it) } + entities
                continue
            }
            val found = read.associateBy { it.ref }
            // One the answer leaves out is one the viewer cannot see.
            entities = entities + batch.associateWith { found[it] ?: ResolvedEntity.unavailable(it) }
        }
    }

    /** A posted file group, read when its card shows; a failed read is never cached, so the card can retry. */
    suspend fun transferGroup(groupId: String): TransferDownloadGroup = transport.attachment(groupId)

    private fun noteActivity(detail: AgentConversationDetail) {
        val seq = detail.activitySeq?.numberValue?.toLong() ?: return
        activitySeq = maxOf(activitySeq ?: seq, seq)
    }

    /**
     * What an open chat shows, as its probe reports it: a change means a full read. Its name and faces
     * count too: an untitled Bot chat is named after the Bot, so renaming the Bot changes them without a post.
     * So does a group's photo, which changes without a post too.
     */
    private fun stamp(detail: AgentConversationDetail): List<Any?> =
        listOf(detail.transcriptUpdatedAt, detail.messageCount ?: detail.messages.size, detail.title, detail.faces, detail.groupPhoto)

    /** On screen is the read an earlier launch kept, until the next full read replaces it. */
    var fromDevice by mutableStateOf(false)
        private set
    /** Not read yet in this launch: opening the chat reads it, even one already showing a kept read. */
    val needsLoad get() = !loaded || fromDevice

    /** What a full read showed, for the next launch to open on; written off the main thread. */
    private suspend fun keep(detail: AgentConversationDetail, listed: List<ChannelAgent>) {
        val cache = kept ?: return
        runCatching {
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                cache.keep(channelId, detail)
                cache.keep(channelId, listed)
            }
        }.exceptionOrNull()?.let { if (it is CancellationException) throw it }
    }

    /**
     * Opens on the read an earlier launch kept, as a messaging app does; the first refresh reads it
     * again. Its activity is not taken as read: only a read in this launch marks the chat read.
     */
    private fun openOnKept() {
        val cache = kept ?: return
        val detail = cache.detail(channelId) ?: return
        apply(detail, cache.agents(channelId).orEmpty(), fresh = false)
        fromDevice = true
    }

    private fun apply(detail: AgentConversationDetail, listed: List<ChannelAgent>, fresh: Boolean = true) {
        val read = detail.messages.mapNotNull(ChannelPost::from)
        val older = if (showsOlder) stored.takeWhile { it.id != read.firstOrNull()?.id }.takeIf { it.size < stored.size }.orEmpty() else emptyList()
        showsOlder = older.isNotEmpty()
        stored = older + read
        hasEarlier = (detail.messagesFirstIndex ?: 0) > 0
        sending = ChannelPost.stillSending(stored, sending)
        sendingAttachments = sendingAttachments.filterKeys { id -> sending.any { it.id == id } }
        sendingProgress = sendingProgress.filterKeys { id -> sending.any { it.id == id } }
        events = detail.timelineEvents
        agents = listed
        // A teammate's Bot is in none of this viewer's lists: its face comes from the chat.
        listed.forEach { BotFaces.learn(it.sessionId, it.avatar, it.avatarBackground) }
        ownerId = detail.owner?.id
        isOwner = detail.isOwner == true
        readOnly = detail.readOnly == true
        detail.title?.takeIf { it.isNotBlank() }?.let { title = it }
        faces = detail.faces
        groupPhoto = detail.groupPhoto
        messageCount = detail.messageCount
        botId = detail.botId
        questionsBotId = detail.questionsBotId ?: detail.botId
        if (fresh) {
            noteActivity(detail)
            revision = stamp(detail)
        }
        loadError = null
        loaded = true
    }

    // Last, once every property above holds its first value.
    init { if (openKept) openOnKept() }

    companion object {
        /** How often a waking computer is asked whether it is up, and how many times: about 90 s, as iOS. Tests shorten them. */
        @Volatile internal var wakeCheckMs = 2_000L
        @Volatile internal var wakeChecks = 45
        /** The server's own reason, as iOS shows it; never a raw page or payload. */
        internal fun postFailureMessage(e: Exception): String {
            val message = when (e) {
                is NuphosApi.Failure.Http, is AgentChatApi.Conflict -> e.message
                else -> null
            }?.trim()
            return message?.takeIf { it.isNotEmpty() && it.length <= 300 && it.first() !in "<{[" }
                ?: "Check your connection and try again."
        }
        const val TAIL = 200
        /** The most messages the server gives in one read. */
        const val MAX_TAIL = 1_000
        const val POLL_MS = 4_000L
    }
}
