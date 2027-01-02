package ai.nuphos.android.session

import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.data.AttachmentTransfers
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.RuntimeApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.data.SseClient
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ComposerSubmission
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.PermissionMode
import ai.nuphos.android.model.Plan
import ai.nuphos.android.model.ReactionDrafts
import ai.nuphos.android.model.Reactor
import ai.nuphos.android.model.Words
import ai.nuphos.android.R
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.time.Instant
import java.util.UUID
import kotlin.coroutines.coroutineContext
import kotlin.math.min
import kotlin.math.pow

class ChatSession(
    private val token: String,
    val teamId: String,
    val sessionId: String = UUID.randomUUID().toString().lowercase(),
    title: String = Words(R.string.chat_new_task),
    private val transfers: AttachmentTransfers = AttachmentTransfers(),
    private val readDetail: suspend (String, String, String) -> AgentConversationDetail = NuphosApi::conversationDetail,
    private val readBefore: suspend (String, String, String, Int) -> AgentConversationDetail =
        { token, team, session, before -> NuphosApi.messagesBefore(token, team, session, before) },
    private val aiAllowed: () -> Boolean = AiAccess.bind(token),
    val creationRuntimeBinding: ai.nuphos.android.data.RuntimeBinding? = null,
    private val moveRuntime: suspend (String, String, String, ai.nuphos.android.data.AgentRuntime) -> ai.nuphos.android.data.RuntimeBinding = ai.nuphos.android.data.ConversationRuntimeApi::move,
    private val steerRuntime: suspend (String, String, String, String) -> String = RuntimeApi::steer,
    private val readBypass: suspend (String, String) -> Boolean = AgentChatApi::bypass,
    private val readEvents: (okhttp3.Request) -> kotlinx.coroutines.flow.Flow<ai.nuphos.android.data.SseEvent> = { SseClient.events(it) },
    private val kept: LaunchChats? = null,
    private val ioDispatcher: kotlinx.coroutines.CoroutineDispatcher = Dispatchers.IO,
    private val writeTranscript: suspend (String, String, String, String, List<ChatMessage>, Int?) -> String? = AgentChatApi::putTranscript,
    /** The same read, reaching back over the given number of messages. */
    private val readBack: suspend (String, String, String, Int) -> AgentConversationDetail =
        { token, team, id, tail -> NuphosApi.conversationDetail(token, team, id, tail) },
) {
    private val localSenders = ai.nuphos.android.model.LocalMessageSenders()
    private var localSenderKey: String? = null
    private var currentLocalSender: () -> ai.nuphos.android.model.MessageAttribution? = { null }
    internal fun bindLocalSender(key: String?, current: () -> ai.nuphos.android.model.MessageAttribution?) {
        localSenders.bind(key)
        localSenderKey = key
        currentLocalSender = current
    }
    internal fun localSender(id: String): ai.nuphos.android.model.MessageAttribution? =
        if (hasAiAccess && currentLocalSender() != null) localSenders.sender(id, localSenderKey) else null

    private var suggestedPrompt by mutableStateOf<String?>(null)
    val promptSuggestion: String? get() = suggestedPrompt?.takeIf {
        hasAiAccess && loaded && loadError == null && !readOnly && !isArchived &&
            !isStreaming && !hasActiveRun && !steeringPending && !submissionPending && canSubmit &&
            runtimeObservation?.let { !it.fresh(RuntimeObservation.now()) || it.phase in setOf("idle", "dormant", "cancelled") } != false &&
            retrySubmission == null &&
            rejectedSubmission == null && uploadDraft == null && !uploadBusy
    }
    private var initialModelPick: Map<String, String>? = null
    fun presetModelSettings(pick: Map<String, String>) { initialModelPick = pick.takeIf { it.isNotEmpty() } }
    private var modelScopeActive = false
    private var modelViewCurrent: () -> Boolean = { false }
    private var modelScopeRevision = 0L
    // What an earlier launch still held, as iOS `ChatSession.pendingModelSettings` (#5613).
    private var pausedModelPending: Map<String, String> = kept?.read(token, "$sessionId.model")
        ?.let { runCatching { ai.nuphos.android.data.Http.json.decodeFromString(HELD_PICK, it) }.getOrNull() }
        .orEmpty()
    private fun keepHeld(pick: Map<String, String>) {
        if (pick.isEmpty()) kept?.remove(token, "$sessionId.model")
        else kept?.write(token, "$sessionId.model", ai.nuphos.android.data.Http.json.encodeToString(HELD_PICK, pick))
    }
    private var modelRuntimeKey: Pair<String?, String?>? = null
    var modelSettings by mutableStateOf<ModelSettingsStore?>(null)
        private set
    /** Screen ownership invalidates late requests on session/workspace navigation. */
    fun activateModelSettings(active: Boolean, isCurrent: () -> Boolean = { true }) {
        if (active == modelScopeActive && (!active || modelViewCurrent())) return
        modelScopeActive = active
        modelViewCurrent = if (active) isCurrent else ({ false })
        resetModelSettings(preservePending = true)
    }
    private fun resetModelSettings(preservePending: Boolean = false) {
        if (preservePending) modelSettings?.let { pausedModelPending = it.pending.toMap() }
        else { pausedModelPending = emptyMap(); keepHeld(emptyMap()) }
        modelScopeRevision++
        modelSettings?.invalidate()
        modelSettings = null
        if (!modelScopeActive || !modelViewCurrent() || !hasAiAccess || !(serverMetadataObserved || listRowObserved) || !isNative) return
        val revision = modelScopeRevision
        modelSettings = ModelSettingsStore(
            isCurrent = { modelScopeActive && modelViewCurrent() && revision == modelScopeRevision && hasAiAccess },
            writable = { loaded && loadError == null && isOwner && !readOnly && !movingAgent },
            streaming = { isStreaming || runtimeObservation?.let { it.fresh(RuntimeObservation.now()) && it.phase !in setOf("idle", "dormant", "cancelled") } == true || submissionPending },
            read = { ai.nuphos.android.data.ModelSettingsApi.read(token, teamId, sessionId) },
            write = { id, value -> ai.nuphos.android.data.ModelSettingsApi.write(token, teamId, sessionId, id, value) },
            held = ::keepHeld,
        ).also { it.restorePending(pausedModelPending) }
        pausedModelPending = emptyMap()
    }
    val linkedResources = SessionResourcesStore { NuphosApi.sessionResources(token, teamId, sessionId) }
    suspend fun refreshResources() = linkedResources.refresh { hasAiAccess && loaded && loadError == null }
    val canReadAttachments get() = hasAiAccess
    var downloads by mutableStateOf<List<ai.nuphos.android.data.TransferDownloadGroup>>(emptyList())
        private set
    var timelineEvents by mutableStateOf<List<AgentConversationDetail.TimelineEvent>>(emptyList())
        private set
    /** What each answered question still waits for, by request id, already phrased by the backend. */
    var waitingAnswers by mutableStateOf<Map<String, String>>(emptyMap())
        private set
    val canReadDownloads get() = hasAiAccess && loaded && loadError == null
    suspend fun refreshDownloads() {
        if (!canReadDownloads) { downloads = emptyList(); return }
        val generation = detailLoadGeneration
        try {
            val result = ai.nuphos.android.data.TransferDownloads.list(token, teamId, sessionId)
            if (canReadDownloads && generation == detailLoadGeneration) downloads = result
        } catch (error: CancellationException) { throw error }
        // A failed read keeps the last list, as iOS does. The next pull or poll reads again.
        catch (_: Exception) {}
    }

    suspend fun transferGroup(groupId: String): ai.nuphos.android.data.TransferDownloadGroup {
        check(hasAiAccess) { Words(R.string.convtext_attachment_access_unavailable) }
        val group = ai.nuphos.android.data.TransferDownloads.group(token, teamId, groupId)
        check(hasAiAccess) { Words(R.string.convtext_attachment_access_unavailable) }
        group.readyFiles(groupId)
        return group
    }

    var runtimeDeviceLabel by mutableStateOf(creationRuntimeBinding?.displayLabel?.takeIf { it.isNotBlank() })
        private set
    var runtimeId by mutableStateOf(creationRuntimeBinding?.runtimeId)
        private set
    private var serverMetadataObserved = false
    val outgoingCreationBinding get() = creationRuntimeBinding.takeUnless { serverMetadataObserved }
    var title by mutableStateOf(title)
        private set
    internal fun applyConfirmedTitle(value: String) { title = value }
    var messages by mutableStateOf(listOf<ChatMessage>())
        private set
    data class ReadTranscript(val generation: Long, val seq: Long, val messages: List<ChatMessage>)
    var readTranscript by mutableStateOf<ReadTranscript?>(null)
        private set
    private var recallRows by mutableStateOf(setOf<ChatRow.MemoryRecall>())
    fun canShowRecall(row: ChatRow.MemoryRecall) = hasAiAccess && loaded && loadError == null && row in recallRows
    private var readGeneration = 0L
    private var detailLoadGeneration = 0L
    val readAllowed get() = hasAiAccess && loaded && loadError == null
    private fun recordReadTranscript(detail: AgentConversationDetail) {
        recallRows = if (messages == detail.messages) ChatRow.rows(detail.messages)
            .filterIsInstance<ChatRow.MemoryRecall>().toSet() else emptySet()
        val seq = HistoryStatus.sequence(detail.activitySeq)
        if (detail.isOwner != true || seq == null || ((detail.messagesFirstIndex ?: 0) != 0 && detail.activeRun != null) || messages != detail.messages) { readTranscript = null; return }
        if (readTranscript?.seq != seq || readTranscript?.messages != messages)
            readTranscript = ReadTranscript(++readGeneration, seq, messages)
    }
    var baseIndex by mutableStateOf(0)
        private set
    var isStreaming by mutableStateOf(false)
        private set
    var phaseLabel by mutableStateOf<String?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var queued by mutableStateOf(listOf<String>())
        private set
    var readOnly by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set
    var stoppedByUser by mutableStateOf(false)
        private set
    var turnStartedAt by mutableStateOf<Instant?>(null)
        private set
    var scrollToLatestRevision by mutableStateOf(0)
        private set
    var permissionMode by mutableStateOf(PermissionMode.Auto)
        private set
    var credentialAccess by mutableStateOf<CredentialSelection?>(null)
    /** A Task under a Bot: its credentials, computers and permission mode are the Bot's. */
    var followsBot by mutableStateOf(false)
        private set

    var isArchived by mutableStateOf(false)
        private set
    var isOwner by mutableStateOf(true)
        private set
    var canCancelRun by mutableStateOf(false)
        private set
    var canRespondToRun by mutableStateOf(false)
        private set
    var agentRuntime by mutableStateOf<String?>(null)
        private set
    var runtimeObservation by mutableStateOf<RuntimeObservation?>(null)
        private set
    internal var liveToolOutput by mutableStateOf(LiveToolOutput())
        private set
    /** The run [liveToolOutput] was last read from. */
    private var liveOutputStreamId: String? = null
    var cancelRequested by mutableStateOf(false)
        private set
    private var observationClock by mutableStateOf(RuntimeObservation.now())
    private var submissionPending by mutableStateOf(false)
    /** Nothing in flight: a store may let it go without losing a reply or a send. */
    val idle: Boolean get() = !isStreaming && !submissionPending && queued.isEmpty()
    /** A message not sent, or not known to be: only this chat holds it, so a store keeps the chat. */
    val holdsUnsent: Boolean get() = rejectedSubmission != null || submissionUnproven
    private var replySubmissionPending = false
    private var repliedWaitKey: String? = null
    private var steeringPending by mutableStateOf(false)
    private data class PendingSteering(val text: String, val assistantId: String?, val existingIds: Set<String>)
    private var steeringHold by mutableStateOf<PendingSteering?>(null)
    private val steeringUnconfirmed get() = steeringHold != null
    /**
     * The first of [queued] once the running turn refused a message: it goes to the server queue instead, with one id
     * however often it is sent. The rest of [queued] follows it there, so nothing overtakes it.
     */
    private var behindTurn by mutableStateOf<ChatMessage?>(null)
    /** The id of a [behindTurn] the server may already have: taking it back here would not stop it. */
    private var unclearBehindTurn by mutableStateOf<String?>(null)
    /** Runs while a request with no clear answer may still store its message. */
    private var landing: Job? = null
    /** Reads whether the unclear message arrived, at most once in [STORED_WITHIN_MS]. */
    private var settling: Job? = null
    /** The last message from a person when the turn refused [behindTurn]: the server can only have stored it after this one. */
    private var behindTurnAfter: String? = null
    /** A runtime's refusal of the turn, with the error it was shown as; any later error retires it. */
    private var blockedError by mutableStateOf<Pair<String, AgentChatApi.Conflict.RuntimeBlocked>?>(null)
    /** The runtime refusal [error] shows: the conversation offers Switch runtime, and an ask when it is signed out. */
    val runtimeBlock: AgentChatApi.Conflict.RuntimeBlocked? get() = blockedError?.takeIf { it.first == error }?.second
    private fun showError(e: Exception, fallback: String? = null) {
        val message = e.message ?: fallback
        error = message
        blockedError = (e as? AgentChatApi.Conflict.RuntimeBlocked)?.let { conflict -> message?.let { it to conflict } }
    }
    var rejectedSubmission by mutableStateOf<ComposerSubmission?>(null)
        private set
    private var pendingSubmission: ComposerSubmission? = null
    private var pendingUserMessage: ChatMessage? = null
    private var retryUserMessage: ChatMessage? = null
    private var retrySubmission: ComposerSubmission? = null
    /** The run the pending message was sent with: only its own output says the server took the message. */
    private var submissionStreamId: String? = null
    private var submissionAccepted = false
    /** The server has not said it took the message being sent. */
    private val submissionUnproven get() = pendingSubmission != null && !submissionAccepted
    /** The last message from a person before the pending one was first sent: the server can only have stored it after this one. */
    private var submissionAfter: String? = null
    /** Runs while the request that sent the pending message may still store it. */
    private var submissionLanding: Job? = null
    /** The unproven message while it is shown here after the server's messages, which do not have it. */
    private var shownUnproven: String? = null
    /** The unproven message once the server was found to have it, perhaps on an older page. */
    private var foundSubmission: String? = null
    /** The unproven message was found on the server: it is still settled, but there is no delivery to check. */
    private val submissionFound get() = submissionUnproven && foundSubmission == pendingUserMessage?.id
    var runtimeRecoveryRequired by mutableStateOf(false)
        private set
    /** Counts sends the server queued. */
    var queuedSends by mutableStateOf(0)
        private set
    var steeringRetryRequired by mutableStateOf(false)
        private set
    private val streamCursors = mutableMapOf<String, Int>()
    private val streamAssistantIds = mutableMapOf<String, String>()
    private var serverOwnedTranscript = false
    private var transportGeneration = 0
    private var nativeAdmissionObserved by mutableStateOf(false)
    val isNative get() = agentRuntime != "nuphos" && (agentRuntime != null || nativeAdmissionObserved)
    private var consentDisposed = false
    private val hasAiAccess get() = !consentDisposed && aiAllowed()
    private val permissions get() = SessionPermissions(loaded, loadError, readOnly || !hasAiAccess, isOwner, canCancelRun, canRespondToRun)
    private var manages by mutableStateOf(false)
    private var archives by mutableStateOf(false)
    private var hasActiveRun by mutableStateOf(false)
    var movingAgent by mutableStateOf(false)
        private set
    private var watchRevision = 0L
    var watching: Boolean? by mutableStateOf(null)
        private set
    val canWatch get() = hasAiAccess && loaded && loadError == null && watching != null
    /** A write succeeded: show its result, and let no read from before it land. */
    fun applyWatching(value: Boolean) {
        watchRevision++
        watching = value
    }
    /** Another conversation's write may cascade here: keep what's shown until a newer read says otherwise. */
    fun watchingChangedElsewhere() { watchRevision++ }
    suspend fun refreshWatching() {
        val revision = watchRevision
        val detail = readDetail(token, teamId, sessionId)
        if (hasAiAccess && revision == watchRevision) watching = detail.watching
    }
    val canManage get() = permissions.writable && (if (serverMetadataObserved) manages else isOwner)
    /** The owner archives it for everyone; someone else in a Task, for themselves. */
    val canArchive get() = permissions.writable && (if (serverMetadataObserved) archives else isOwner)
    val canOpenDesktop get() = canManage && isOwner && runtimeObservation?.snapshot?.let { snapshot ->
        snapshot["canOpenDesktop"]?.boolValue == true || snapshot["tools"]?.arrayValue?.any { it["kind"]?.stringValue == "desktop" } == true
    } == true
    fun sharingState() = SharingState(ai.nuphos.android.data.SessionSharingApi(token, teamId, sessionId)) {
        canManage && isOwner
    }

    /** A running turn does not block a move: the server stops it as Stop does (#4619). */
    val canMoveAgent get() = canManage && serverMetadataObserved &&
        !movingAgent && !submissionPending && !uploadBusy && !runtimeRecoveryRequired && !steeringUnconfirmed

    suspend fun moveAgent(target: ai.nuphos.android.data.AgentRuntime) {
        check(canMoveAgent) { Words(R.string.convtext_move_wait) }
        require(target.selectable && isOwner) { Words(R.string.convtext_move_choose_runtime) }
        if (target.id == runtimeId) return
        movingAgent = true
        transportGeneration++
        detailLoadGeneration++
        try {
            val moved = moveRuntime(token, teamId, sessionId, target)
            if (!hasAiAccess) return
            modelSettings?.invalidate()
            runtimeId = moved.runtimeId
            runtimeDeviceLabel = moved.displayLabel
            agentRuntime = moved.agentRuntime
            runtimeObservation = null
            serverMetadataObserved = true
            modelRuntimeKey = runtimeId to agentRuntime
            resetModelSettings()
        } finally {
            transportGeneration++
            movingAgent = false
        }
        reloadFromServer()
    }
    val canReply get() = permissions.reply && (!isNative || runtimeObservation?.allows("reply", RuntimeObservation.now()) == true) && !submissionPending
    val canEnqueueSteering get() = !steeringUnconfirmed && permissions.reply && isNative && runtimeObservation?.allows("reply", RuntimeObservation.now()) != true && runtimeObservation?.allows("steer", RuntimeObservation.now()) == true
    val canSteer get() = canEnqueueSteering && !steeringPending
    /** A message typed now joins [queued], for the running turn or behind the one it refused. */
    private val joinsQueued get() = canEnqueueSteering || (behindTurn != null && !canReply)
    // Missing runtime observations may still queue; the server owns admission, as on iOS/Desktop.
    val sendQueues get() = isNative && !canReply && !canEnqueueSteering && runtimeObservation?.allows("send", RuntimeObservation.now()) != true && (runtimeObservation?.mayAcceptLater ?: true)
    private var queueCurrent: () -> Boolean = { false }
    internal val serverQueue = ServerQueueStore(
        current = { queueCurrent() && hasAiAccess && loaded && loadError == null && isNative },
        writable = { permissions.writable && !movingAgent && !isArchived },
        canSteer = { canSteer },
        read = { AgentChatApi.queue(token, teamId, sessionId) },
        remove = { AgentChatApi.unqueue(token, teamId, sessionId, it) },
        steer = { RuntimeApi.steerQueued(token, teamId, sessionId, it.text, it.id); reloadFromServer() },
        onRead = ::showUnprovenOnce,
        onMoved = ::settleMoved,
    )
    internal fun activateQueue(current: () -> Boolean) { serverQueue.invalidate(); queueCurrent = current }
    internal fun deactivateQueue() { queueCurrent = { false }; serverQueue.invalidate() }
    /** A message the server rejected waits for Retry or Edit first, as on iOS: sending something else would lose it. */
    val canSubmit get() = rejectedSubmission == null && canSubmitNow
    private val canSubmitNow get() = !fromDevice && serverQueue.busy.isEmpty() && !movingAgent && !runtimeRecoveryRequired && (!isNative || !steeringUnconfirmed) && permissions.writable && !uploadBusy && (!submissionPending || canEnqueueSteering) && (!isNative || canReply || canEnqueueSteering || runtimeObservation?.allows("send", RuntimeObservation.now()) == true || (runtimeObservation?.mayAcceptLater ?: true))
    val canCancel get() = permissions.cancel && !cancelRequested && (if (isNative) runtimeObservation?.allows("cancel", RuntimeObservation.now()) == true else isStreaming)
    val runtimeLabel get() = if (isNative) {
        val observation = runtimeObservation
        if (observation == null) Words(R.string.convtext_runtime_status_unavailable) else observation.status(observationClock)
    } else null

    /** The runtime says a turn is running, whether or not this device started it. */
    val runtimeTurnActive get() = isNative && runtimeObservation?.let {
        it.fresh(observationClock) && it.snapshot["state"]?.stringValue == "active"
    } == true

    val isNew: Boolean get() = messages.isEmpty() && loaded

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var streamJob: Job? = null
    private var currentStreamId: String? = null
    private var transcriptSyncJob: Job? = null
    private var lastSyncedSignature = 0
    private var autoResumeAttempts = 0
    private var transcriptFullResend = false
    private var transcriptRebasedTo: Int? = null
    /**
     * A run we aborted, or one whose stream ended or is gone. The conversation can go on naming
     * it as active; neither the idle poll nor a reload attaches to it again, or each attach would
     * end the same way (#5266). A connection that failed says nothing about the run, so it stays followable.
     */
    private var endedStreamId: String? = null

    fun updatePermissionMode(mode: PermissionMode) {
        if (!canManage) return
        val previous = permissionMode
        permissionMode = mode
        if (isNew || previous == mode) return
        scope.launch {
            try {
                if (!hasAiAccess) return@launch
                AgentChatApi.setBypass(token, sessionId, mode == PermissionMode.Bypass)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                permissionMode = previous
                showError(e)
            }
        }
    }

    /** The picker's selection: sent with the next message and, in an existing conversation of the owner's, saved now. */
    fun updateCredentials(selection: CredentialSelection) {
        if (!canManage) return
        credentialAccess = selection
        if (isNew || !isOwner) return
        val previous = credentialSave
        credentialSave = scope.launch {
            previous?.join()
            try {
                if (!hasAiAccess) return@launch
                AgentChatApi.updateCredentials(token, teamId, sessionId, selection.json)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                showError(e)
            }
        }
    }

    private var credentialSave: kotlinx.coroutines.Job? = null

    fun presetPermissionMode(mode: PermissionMode) {
        permissionMode = mode
    }

    var draftAccessInvalidated by mutableStateOf(false)
        private set

    /**
     * On screen is the read an earlier launch kept, until `load()` reads the chat again. Nothing can be
     * sent until then, so the kept read is never written back over what the server holds.
     */
    var fromDevice by mutableStateOf(false)
        private set
    /** Not read yet in this launch: opening the chat reads it, even one already showing a kept read. */
    val needsLoad get() = !loaded || fromDevice

    /** How far back a jump had to read, so later reads keep what it found; null for the usual read. */
    private var tail: Int? = null
    private suspend fun readTranscriptDetail(): AgentConversationDetail =
        tail?.let { readBack(token, teamId, sessionId, it) } ?: readDetail(token, teamId, sessionId)

    /** [detail] itself, or a longer read of the same conversation that has the message, when [detail] starts after it. */
    private suspend fun reachingBack(detail: AgentConversationDetail, messageId: String): AgentConversationDetail {
        if (detail.messages.has(messageId)) return detail
        var first = detail.messagesFirstIndex ?: 0
        for (size in BACK) {
            if (first == 0) return detail
            val older = try {
                readBack(token, teamId, sessionId, size)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return detail
            }
            if (older.messages.has(messageId)) {
                tail = size
                return older
            }
            first = older.messagesFirstIndex ?: 0
        }
        return detail
    }

    /** Whether the transcript as read has this message, sent on its own or into a running turn. */
    fun has(messageId: String) = messages.has(messageId)

    private fun List<ChatMessage>.has(messageId: String) = any { message ->
        message.id == messageId || message.parts.any {
            it is ChatPart.Data && it.name == "steering" && it.data["id"]?.stringValue == messageId
        }
    }

    /**
     * Reads again, then further back, for a message not in the transcript as read. Only between turns: a running
     * turn holds its place in the list. One that is gone or cannot be read leaves the transcript as it was.
     */
    suspend fun loadBack(messageId: String) {
        if (!hasAiAccess || needsLoad || loadError != null || !idle || movingAgent || has(messageId)) return
        val generation = transportGeneration
        val short = try { readTranscriptDetail() } catch (e: CancellationException) { throw e } catch (_: Exception) { return }
        val detail = reachingBack(short, messageId)
        if (!detail.messages.has(messageId) || generation != transportGeneration || !hasAiAccess || !idle || movingAgent) return
        val first = detail.messagesFirstIndex ?: 0
        // Messages here the server has not stored yet stay.
        if (!isNative && first + detail.messages.size < baseIndex + messages.size) return
        // A poll already reading the shorter transcript must not put it back.
        transportGeneration += 1
        adoptMessages(detail.messages, first)
        recordReadTranscript(detail)
        lastSyncedSignature = signature()
        keep(detail)
    }

    /** With [reaching], reads far enough back to have that message, if it is still there. */
    suspend fun load(reaching: String? = null) {
        if (!hasAiAccess) return
        recallRows = emptySet()
        readTranscript = null
        readGeneration++
        val detailGeneration = ++detailLoadGeneration
        try {
            val observedAt = RuntimeObservation.now()
            val watchReadRevision = watchRevision
            val read = readTranscriptDetail()
            val detail = if (reaching == null) read else reachingBack(read, reaching)
            if (!hasAiAccess || detailGeneration != detailLoadGeneration) return
            fromDevice = false
            keep(detail)
            refreshMetadata(detail, observedAt, watchReadRevision)
            var msgs = detail.messages
            baseIndex = detail.messagesFirstIndex ?: 0
            isArchived = detail.archivedAt != null
            readOnly = detail.readOnly ?: false
            draftAccessInvalidated = readOnly || isArchived
            detail.title?.takeIf { it.isNotEmpty() }?.let { title = it }
            if (detail.isChannel) markChannel()
            // Nothing stored is still stored: every kind shows, and a save sends back only what changed.
            credentialAccess = CredentialSelection(detail.credentialAccess ?: JsonValue.Obj(emptyMap()))
            followsBot = detail.credentialSource != null
            val run = detail.activeRun?.takeIf { it.streamId != endedStreamId }
            if (run != null) {
                val lastUser = msgs.indexOfLast { it.role == ChatMessage.Role.User }
                if (!isNative && lastUser >= 0) msgs = msgs.take(lastUser + 1)
                messages = msgs
                loaded = true
                startTurn(TurnOptions(streamId = run.streamId, explicitResume = true, resumeFrom = 0))
            } else {
                messages = msgs
                loaded = true
            }
            loadError = null
            recordReadTranscript(detail)
            lastSyncedSignature = signature()
            runCatching { readBypass(token, sessionId) }.getOrNull()?.let {
                if (hasAiAccess) permissionMode = if (it) PermissionMode.Bypass else PermissionMode.Auto
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            if (!hasAiAccess || detailGeneration != detailLoadGeneration) return
            draftAccessInvalidated = e is NuphosApi.Failure.Unauthorized || (e is NuphosApi.Failure.Http && e.code in setOf(403, 404))
            loadError = e.message
            loaded = true
        }
    }

    /** What a read showed, for the next launch to open on; written off the main thread. */
    private suspend fun keep(detail: AgentConversationDetail) {
        val cache = kept ?: return
        runCatching { kotlinx.coroutines.withContext(ioDispatcher) { cache.keep(token, teamId, sessionId, detail) } }
            .exceptionOrNull()?.let { if (it is CancellationException) throw it }
    }

    /**
     * Opens on the read an earlier launch kept, as a messaging app does; `load()` reads it again.
     * Only what the read showed: nothing it said about a run, a runtime or a question still holds.
     */
    private fun openOnKept() {
        if (!hasAiAccess) return
        val detail = kept?.detail(token, sessionId) ?: return
        isBot = detail.avatar != null && !detail.isChannel
        shareable = detail.shareable ?: !isBot
        isArchived = detail.archivedAt != null
        readOnly = detail.readOnly ?: false
        isOwner = detail.isOwner ?: false
        manages = detail.canManage ?: isOwner
        archives = detail.canArchive ?: manages
        agentRuntime = detail.agentRuntime
        runtimeId = detail.runtimeId
        runtimeDeviceLabel = detail.runtimeLabel?.takeIf { it.isNotBlank() }
        timelineEvents = detail.timelineEvents
        detail.title?.takeIf { it.isNotEmpty() }?.let { title = it }
        if (detail.isChannel) markChannel()
        credentialAccess = CredentialSelection(detail.credentialAccess ?: JsonValue.Obj(emptyMap()))
        followsBot = detail.credentialSource != null
        baseIndex = detail.messagesFirstIndex ?: 0
        messages = detail.messages
        loaded = true
        fromDevice = true
        // What the server sent is never written back to it.
        lastSyncedSignature = signature()
    }

    var uploadDraft by mutableStateOf<ComposerSubmission?>(null)
        private set
    var uploadProgress by mutableStateOf<AttachmentTransfers.Progress?>(null)
        private set
    var uploadError by mutableStateOf<String?>(null)
        private set
    var uploadBusy by mutableStateOf(false)
        private set
    private var retainedTransfer: AttachmentTransfers.Pending? = null
    private var uploadJob: Job? = null
    private var uploadGeneration = 0
    private var preparedTransfer: AttachmentTransfers.Pending? = null

    fun send(text: String) = send(ComposerSubmission(text))

    fun failedTurn(userId: String?): ChatRow.FailedTurn? =
        if (isStreaming || hasActiveRun || runtimeTurnActive || submissionPending || !canSubmit) null
        else ChatRow.failedTurn(messages, userId, foreignChat = !isOwner)

    fun retryFailedTurn(userId: String?) {
        val prompt = failedTurn(userId)?.prompt ?: return
        send(prompt)
    }

    /**
     * The secure input card's answer, as on the desktop and iOS: the value goes
     * straight to a file on the agent's runtime, and the reply names only the
     * file's path. The value is never kept, logged or put in the transcript.
     */
    suspend fun provideSecret(value: String, part: ChatPart.Tool) = provideSecrets(listOf(value), part)

    /** A card with several fields saves one file each, in order, and names them all in one reply. */
    suspend fun provideSecrets(values: List<String>, part: ChatPart.Tool) {
        val request = part.secretRequest ?: return
        val names = request.fields?.map { it.name } ?: listOf(request.name)
        if (values.size != names.size) return
        val saved = names.zip(values).map { (name, value) -> name to AgentChatApi.saveSecret(token, teamId, sessionId, name, value) }
        runCatching { AgentChatApi.resolveDecision(token, teamId, sessionId, part.decisionRequestId) }
        send(
            if (request.fields == null) ChatPart.Tool.SecretRequest.savedReply(request.name) + saved.first().second
            else ChatPart.Tool.SecretRequest.fieldsSavedReply(request.name, saved),
        )
    }

    /** The first reply after the message that asked, if anyone replied yet. */
    fun reply(after: String): String? {
        val i = messages.indexOfLast { it.id == after }
        if (i < 0) return null
        val reply = messages.drop(i + 1).firstOrNull { it.role == ChatMessage.Role.User } ?: return null
        return reply.parts.filterIsInstance<ChatPart.Text>().joinToString("") { it.text }
    }
    /** A chat posts through its own route; this session never sends to `/agent/chat` for it. */
    private var isChannel by mutableStateOf(false)
    var isBot by mutableStateOf(false)
        private set
    /** The conversation is known to exist from its list row, though its own read has not landed. */
    private var listRowObserved = false
    /** What the list already knows about this conversation, so it can say what it runs before its
     *  own read lands, and if that read fails. That read replaces all of it. */
    fun seedFromListRow(row: AgentConversation) {
        if (serverMetadataObserved || row.sessionId != sessionId) return
        listRowObserved = true
        agentRuntime = row.agentRuntime
        runtimeDeviceLabel = row.runtimeLabel?.takeIf { it.isNotBlank() }
        isBot = row.isBot
        resetModelSettings(preservePending = true)
    }
    /** Offered Share: a Task a person opened, as the server decides it. */
    var shareable by mutableStateOf(false)
        private set
    private fun markChannel() {
        isChannel = true
        readOnly = true
        draftAccessInvalidated = true
    }

    fun send(submission: ComposerSubmission): Boolean {
        if (isChannel) return false
        observationClock = RuntimeObservation.now()
        if (submission.attachments.isEmpty()) return sendPrepared(submission)
        if (!canSubmit || isStreaming || (isNative && (canReply || joinsQueued))) {
            error = Words(R.string.convtext_attachments_after_run)
            return false
        }
        if (uploadDraft != null) { error = Words(R.string.convtext_retry_attachments_first); return false }
        val pending = try { preparedTransfer?.takeIf { it.attachmentIds == submission.attachments.map { a -> a.id } } ?: transfers.retain(submission.attachments) }
            catch (e: Exception) { if (e is CancellationException) throw e; error = e.message; return false }
        uploadDraft = submission
        retainedTransfer = pending
        beginUpload()
        return true
    }
    fun retryUpload() {
        if (uploadBusy || uploadDraft == null || !canSubmit) return
        if (retainedTransfer == null) retainedTransfer = transfers.retain(uploadDraft!!.attachments)
        beginUpload()
    }
    fun cancelUpload() {
        uploadGeneration += 1
        retainedTransfer?.let { transfers.cancel(it) }
        uploadJob?.cancel()
        uploadJob = null
        retainedTransfer = null
        uploadBusy = false
        uploadError = Words(R.string.convtext_upload_cancelled)
    }
    fun discardUpload() {
        cancelUpload()
        uploadDraft?.attachments?.forEach { it.releaseOwnedCopy() }
        uploadDraft = null
        uploadProgress = null
        uploadError = null
    }
    private fun releaseAcceptedAttachmentCopies() {
        if (!submissionAccepted) return
        pendingSubmission?.attachments?.forEach { it.releaseOwnedCopy() }
        preparedTransfer?.payloads?.forEach { it.source?.release() }
        preparedTransfer = null
    }
    private fun beginUpload() {
        if (!hasAiAccess) return
        val draft = uploadDraft ?: return
        val pending = retainedTransfer ?: return
        val generation = ++uploadGeneration
        uploadBusy = true
        uploadError = null
        uploadJob = scope.launch {
            try {
                val ready = transfers.prepare(token, teamId, pending, allowed = { hasAiAccess }) { if (generation == uploadGeneration) uploadProgress = it }
                if (generation != uploadGeneration || !hasAiAccess) return@launch
                uploadBusy = false
                observationClock = RuntimeObservation.now()
                if (!canSubmit || isStreaming || (isNative && (canReply || joinsQueued))) {
                    uploadError = Words(R.string.convtext_files_ready_wait)
                    return@launch
                }
                // A runtime gets the files from the structured part, as from iOS and Desktop; only the
                // built-in agent is told in words, which every client would otherwise show as typed.
                val transfer = if (isNative) ChatPart.Other(ready.part)
                    else ChatPart.Text(text = ready.instruction, state = ChatPart.StreamState.Done)
                if (sendPrepared(draft, transfer)) {
                    preparedTransfer = pending
                    uploadDraft = null
                    uploadProgress = null
                    retainedTransfer = null
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { uploadError = e.message ?: Words(R.string.convtext_upload_failed) }
            finally { if (generation == uploadGeneration) { uploadBusy = false; uploadJob = null } }
        }
    }

    private fun sendPrepared(submission: ComposerSubmission, transfer: ChatPart? = null): Boolean {
        observationClock = RuntimeObservation.now()
        val trimmed = submission.text.trim()
        val attachments = submission.attachments
        if ((trimmed.isEmpty() && attachments.isEmpty()) || !canSubmit) return false
        suggestedPrompt = null
        if (isNative && joinsQueued) {
            if (attachments.isNotEmpty()) { error = Words(R.string.convtext_steering_text_only); return false }
            queued = queued + trimmed
            if (behindTurn != null) keepWaiting()
            submitSteering()
            return true
        }
        if (!isNative && isStreaming) {
            if (attachments.isNotEmpty()) { error = Words(R.string.convtext_attachments_until_reply); return false }
            if (trimmed.isNotEmpty()) queued = queued + trimmed
            return true
        }
        val reply = isNative && canReply
        if (reply) lockRuntimeReply()
        if (submissionFound) acceptPending()
        submissionPending = true
        pendingSubmission = submission
        rejectedSubmission = null
        val parts = buildList {
            if (trimmed.isNotEmpty()) add(ChatPart.Text(text = trimmed, state = ChatPart.StreamState.Done))
            for (a in attachments) {
                a.dataUrl?.let { add(ChatPart.File(mediaType = "image/jpeg", filename = a.name, url = it)) }
            }
            transfer?.let(::add)
        }
        val message = retryUserMessage?.takeIf { retrySubmission == submission } ?: ChatMessage(role = ChatMessage.Role.User, parts = parts)
        submissionAccepted = false
        scope.launch { dispatch(message, if (trimmed.isEmpty()) Words(R.string.convtext_photo_title) else trimmed, reply) }
        return true
    }

    /**
     * The server took the message, so the same words sent again are a new message with a new id.
     * An unclear failure keeps the id, or the message could be stored twice.
     */
    private fun forgetRetry() {
        retrySubmission = null
        retryUserMessage = null
    }

    fun clearRejectedSubmission() { rejectedSubmission = null }

    /** Retry only dispatches a new turn: while one is live it would queue the text and leave the bubble behind. */
    val canRetryRejected get() = rejectedSubmission != null && canSubmitNow &&
        !(isNative && joinsQueued) && !(!isNative && isStreaming)

    /** Sends the rejected message again, with the id it had. */
    fun retryRejected() {
        val rejected = rejectedSubmission?.takeIf { canRetryRejected } ?: return
        rejectedSubmission = null
        if (!sendPrepared(rejected)) rejectedSubmission = rejected
    }

    /** Takes the rejected message back to edit it; its reason goes with it. */
    fun editRejected(): ComposerSubmission? {
        val rejected = rejectedSubmission ?: return null
        rejectedSubmission = null
        error = null
        blockedError = null
        return rejected
    }

    /** Whether a queued message can still be taken back: the first one may already be on its way into the turn. */
    fun canTakeQueued(index: Int) = permissions.writable && index in queued.indices &&
        !(index == 0 && (steeringPending || steeringUnconfirmed || behindTurn?.let { it.id == unclearBehindTurn } == true))

    fun removeQueued(index: Int) {
        if (!canTakeQueued(index)) return
        queued = queued.toMutableList().also { it.removeAt(index) }
        if (index == 0) nextBehindTurn() else if (behindTurn != null) keepWaiting()
        if (queued.isEmpty()) { steeringRetryRequired = false; if (!steeringUnconfirmed) error = null }
    }

    private suspend fun dispatch(message: ChatMessage, titleText: String, reply: Boolean = false) {
        if (!permissions.writable) { rejectedSubmission = pendingSubmission; pendingSubmission = null; submissionPending = false; return }
        val wasEmpty = messages.isEmpty()
        val lastAssistant = messages.indexOfLast { it.role == ChatMessage.Role.Assistant }
        if (lastAssistant >= 0 && !sendQueues) {
            val updated = messages.toMutableList()
            updated[lastAssistant] = updated[lastAssistant].supersedePendingApprovals().finalizeIncompleteTools()
            messages = updated
        }
        localSenders.record(message.id, localSenderKey, currentLocalSender())
        // A resend keeps the first place: an earlier request may have stored the message there.
        if (pendingUserMessage?.id != message.id) submissionAfter = lastUserId()
        shownUnproven = null
        if (messages.none { it.id == message.id }) messages = messages + message
        pendingUserMessage = message
        if (wasEmpty) {
            title = if (titleText.length > 32) titleText.take(32) + "…" else titleText
        }
        error = null
        stoppedByUser = false
        scrollToLatestRevision += 1
        syncTranscriptNow()
        if (!hasAiAccess) return
        val streamId = newId()
        submissionStreamId = streamId
        startTurn(TurnOptions(streamId = streamId, resumeReason = if (reply) "runtime-reply" else null, permissionMode = if (wasEmpty) permissionMode.raw else null, initialSessionConfig = if (wasEmpty) initialModelPick else null))
    }

    /** iOS `ApprovalDecision`: a call is approved once or denied. */
    enum class ApprovalDecision { Once, Deny }

    fun decide(toolCallId: String, decision: ApprovalDecision) {
        observationClock = RuntimeObservation.now()
        if (!permissions.writable || (isNative && !canReply) || submissionPending) return
        val found = findTool(toolCallId) ?: return
        val (mi, pi, part) = found
        if (part.state != ChatPart.Tool.State.ApprovalRequested) return
        submissionPending = true
        if (isNative) lockRuntimeReply(toolCallId)
        val updated = part.copy(
            state = ChatPart.Tool.State.ApprovalResponded,
            approval = part.approval?.copy(approved = decision != ApprovalDecision.Deny),
            startedAt = Instant.now().toEpochMilli().toDouble(),
        )
        replaceTool(mi, pi, updated)
        error = null
        scope.launch {
            try {
                if (!permissions.writable) {
                    submissionPending = false
                    replySubmissionPending = false
                    replaceTool(mi, pi, part)
                    return@launch
                }
                startTurn(TurnOptions(streamId = newId(), continueAfterInterruption = true, resumeReason = "approval-decision"))
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                submissionPending = false
                replySubmissionPending = false
                replaceTool(mi, pi, part)
                showError(e)
            }
        }
    }

    /** The last sign-in ask from this phone: the runtime it was about, what to say, and whether it went. */
    data class SignInAsk(val runtimeId: String, val status: String, val asked: Boolean)
    var signInAsk by mutableStateOf<SignInAsk?>(null)
        private set

    /** Asks whoever can sign this conversation's agent in, through their Inbox and a push. */
    suspend fun askSignIn(runtimeId: String) {
        signInAsk = try {
            val name = AgentChatApi.runtimeSignInAsk(token, teamId, runtimeId, sessionId)
            SignInAsk(runtimeId, Words(R.string.convtext_sign_in_asked, name), true)
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            SignInAsk(runtimeId, e.message ?: Words(R.string.convtext_sign_in_ask_failed), false)
        }
    }

    suspend fun confirmProposedRule(ruleId: String): Boolean =
        canManage && runCatching { AgentChatApi.activatePolicyRule(token, ruleId) }.isSuccess

    suspend fun dismissProposedRule(ruleId: String): Boolean =
        canManage && runCatching { AgentChatApi.deletePolicyRule(token, ruleId) }.isSuccess

    suspend fun plan(planId: String): Plan {
        check(hasAiAccess) { Words(R.string.convtext_ai_consent_required) }
        return AgentChatApi.plan(token, teamId, planId)
    }

    /** The backend wakes the agent once the approval completes the plan's gate. */
    suspend fun approvePlan(planId: String): Plan {
        check(permissions.writable) { Words(R.string.convtext_read_only) }
        return AgentChatApi.updatePlan(token, teamId, planId, "approved")
    }

    suspend fun rejectPlan(planId: String): Plan {
        check(permissions.writable) { Words(R.string.convtext_read_only) }
        return AgentChatApi.updatePlan(token, teamId, planId, "rejected")
    }

    fun requestPlanChanges(reason: String) {
        send(Words(R.string.convtext_plan_changes_requested, reason))
    }

    /** Whoever may send here may react to any message, as on Desktop; a read-only viewer only sees reactions. */
    val canReact get() = permissions.writable

    /** The viewer's reactions not yet in the server's copy of the transcript. */
    val reactionDrafts = ReactionDrafts()

    /** Adds or removes [viewer]'s [emoji] on a message; false when it could not be saved and was taken back. */
    suspend fun react(messageId: String, emoji: String, viewer: Reactor, add: Boolean): Boolean {
        if (!canReact) return false
        val server = messages.firstOrNull { it.id == messageId }?.reactions ?: return false
        return reactionDrafts.set(messageId, server, emoji, viewer, add) {
            AgentChatApi.setReaction(token, teamId, sessionId, messageId, emoji, add)
        }
    }

    suspend fun rate(messageId: String, rating: String?) {
        if (!permissions.writable) return
        runCatching { AgentChatApi.feedback(token, teamId, sessionId, messageId, rating) }
        if (!hasAiAccess) return
        messages = messages.map { if (it.id == messageId) it.copy(feedback = rating) else it }
    }

    fun stop() {
        observationClock = RuntimeObservation.now()
        if (!canCancel) return
        if (isNative) {
            cancelRequested = true
            scope.launch {
                try {
                    if (!hasAiAccess) return@launch
                    // The runtime never heard the Stop; the server ended the turn on its side. Say so, or the tap looks ignored.
                    if (RuntimeApi.cancel(token, teamId, sessionId) == "runtime_unreachable") {
                        cancelRequested = false
                        error = Words(R.string.convtext_stop_runtime_unreachable)
                        scrollToLatestRevision += 1
                    }
                }
                catch (e: Exception) {
                    if (e is CancellationException) throw e
                    cancelRequested = false
                    showError(e)
                    // The reader asked for this and may be far up the transcript: show them why it didn't happen.
                    scrollToLatestRevision += 1
                }
            }
            return
        }
        stoppedByUser = true
        liveToolOutput = LiveToolOutput()
        streamJob?.cancel()
        streamJob = null
        val i = messages.indexOfLast { it.role == ChatMessage.Role.Assistant }
        if (i >= 0) {
            val finalized = messages[i].finalizeIncompleteTools(Words(R.string.convtext_stopped_by_user)).copy(stoppedByUser = true)
            val r = UIStreamReducer(finalized).also { it.finishStreamingParts() }
            messages = messages.toMutableList().also { it[i] = r.message }
        }
        isStreaming = false
        phaseLabel = null
        queued = emptyList()
        currentStreamId?.let { streamId ->
            endedStreamId = streamId
            scope.launch { if (hasAiAccess) AgentChatApi.abort(token, streamId) }
        }
        scheduleTranscriptSync(250)
    }

    data class TurnOptions(
        val streamId: String,
        val explicitResume: Boolean = false,
        val resumeFrom: Int = 0,
        val continueAfterInterruption: Boolean = false,
        val resumeReason: String? = null,
        val permissionMode: String? = null,
        val initialSessionConfig: Map<String, String>? = null,
    )

    private sealed class TurnResult {
        data class Completed(val sawTurnComplete: Boolean, val paused: Paused?) : TurnResult()
        data class Failed(val message: String, val definiteRejection: Boolean = false, val blocked: AgentChatApi.Conflict.RuntimeBlocked? = null) : TurnResult()
        data object Aborted : TurnResult()
        /** The server holds the message in the session queue; the idle poll follows its turn. */
        data object Queued : TurnResult()
        /** The turn's stream is gone but a run is live: attach to that one. */
        data class Follow(val options: TurnOptions) : TurnResult()
    }

    private data class Paused(val reason: String, val detail: JsonValue?) {
        val autoResumable: Boolean get() = reason == "model-silence" || reason == "tool-execution-timeout"
    }

    private fun startTurn(options: TurnOptions) {
        if (!hasAiAccess) return
        streamJob?.cancel()
        transportGeneration += 1
        val generation = transportGeneration
        isStreaming = true
        error = null
        turnStartedAt = Instant.now()
        currentStreamId = options.streamId
        followingOnly = options.explicitResume && !submissionPending && pendingUserMessage == null
        streamJob = scope.launch {
            var options = options
            while (isActive && hasAiAccess) {
                val result = runTurn(options, generation)
                if (!hasAiAccess) return@launch
                if (result is TurnResult.Completed) endedStreamId = options.streamId
                when (result) {
                    TurnResult.Aborted -> return@launch
                    TurnResult.Queued -> {
                        queuedSends += 1
                        submissionAccepted = true // HTTP 202 transfers ownership even without an SSE frame.
                        forgetRetry()
                        pendingUserMessage?.let { pending -> messages = messages.filterNot { it.id == pending.id } }
                        releaseAcceptedAttachmentCopies()
                        pendingSubmission = null
                        pendingUserMessage = null
                        serverQueue.refresh()
                        finishTurn(null)
                        return@launch
                    }
                    is TurnResult.Failed -> {
                        finishTurn(result.message, result.definiteRejection)
                        blockedError = result.blocked?.let { result.message to it }
                        return@launch
                    }
                    is TurnResult.Follow -> {
                        startTurn(result.options)
                        return@launch
                    }
                    is TurnResult.Completed -> {
                        if (isNative) {
                            // The stream can end, or be gone, without a word about the message: then the server is asked.
                            val unproven = submissionUnproven
                            if (!unproven) { releaseAcceptedAttachmentCopies(); pendingSubmission = null }
                            runtimeRecoveryRequired = unproven && !submissionFound
                            submissionPending = false; replySubmissionPending = false; isStreaming = false; phaseLabel = null
                            reloadFromServer(streamOver = unproven)
                            return@launch
                        }
                        if (!result.sawTurnComplete && (result.paused == null || result.paused.autoResumable) && autoResumeAttempts < 10) {
                            autoResumeAttempts += 1
                            finalizeOrphans()
                            options = TurnOptions(streamId = newId(), continueAfterInterruption = true)
                            currentStreamId = options.streamId
                            continue
                        }
                        if (!result.sawTurnComplete && result.paused != null) {
                            finishTurn(describeStall(result.paused))
                            return@launch
                        }
                        finishTurn(null)
                        return@launch
                    }
                }
            }
        }
    }

    private fun finishTurn(message: String?) = finishTurn(message, false)

    private fun finishTurn(message: String?, definiteRejection: Boolean) {
        submissionPending = false
        if (message != null && pendingSubmission != null) {
            if (definiteRejection && !submissionAccepted) {
                rejectPending()
            } else {
                rejectedSubmission = null
                runtimeRecoveryRequired = true
            }
            isStreaming = false
            phaseLabel = null
            error = message
            scope.launch { reloadFromServer() }
            return
        }
        if (message == null) releaseAcceptedAttachmentCopies()
        if (isNative) {
            pendingSubmission = null
            if (message != null) runtimeRecoveryRequired = true
            isStreaming = false; phaseLabel = null; error = message
            scope.launch { reloadFromServer() }; return
        }
        finalizeOrphans()
        val i = messages.indexOfLast { it.role == ChatMessage.Role.Assistant }
        if (i >= 0) {
            val r = UIStreamReducer(messages[i]).also { it.finishStreamingParts() }
            messages = messages.toMutableList().also { it[i] = r.message }
        }
        isStreaming = false
        phaseLabel = null
        currentStreamId = null
        if (message != null) {
            error = message
            scheduleTranscriptSync(250)
        } else if (messages.lastOrNull()?.let { it.role == ChatMessage.Role.Assistant && !it.hasRenderableContent } == true) {
            error = Words(R.string.convtext_empty_reply)
            scheduleTranscriptSync(250)
        }
        if (message == null && bounceClientOnlyTools()) return
        scope.launch {
            if (message == null) reloadFromServer()
            if (message == null && queued.isNotEmpty()) {
                val next = queued.first()
                queued = queued.drop(1)
                dispatch(ChatMessage.user(next), next)
            }
        }
    }

    /** The server never took it: its bubble goes, and sending the draft again brings it back with the same id. */
    private fun rejectPending() {
        pendingUserMessage?.let { pending -> messages = messages.filterNot { it.id == pending.id } }
        rejectedSubmission = pendingSubmission
        retrySubmission = pendingSubmission
        retryUserMessage = pendingUserMessage
        pendingSubmission = null
        runtimeRecoveryRequired = false
    }

    /** The server has it: nothing is left to recover or to send again. */
    private fun acceptPending() {
        submissionAccepted = true
        forgetRetry()
        releaseAcceptedAttachmentCopies()
        pendingSubmission = null
        runtimeRecoveryRequired = false
    }

    private fun bounceClientOnlyTools(): Boolean {
        val i = messages.indexOfLast { it.role == ChatMessage.Role.Assistant }
        if (isNative || !permissions.writable || i < 0) return false
        var bounced = false
        val parts = messages[i].parts.toMutableList()
        for (pi in parts.indices) {
            val t = parts[pi] as? ChatPart.Tool ?: continue
            if (t.isClientOnlyTool && t.state == ChatPart.Tool.State.InputAvailable &&
                (t.approval == null || t.approval.approved == true)
            ) {
                parts[pi] = t.copy(
                    state = ChatPart.Tool.State.OutputAvailable,
                    output = JsonValue.obj("ok" to JsonValue.Bool(false), "error" to JsonValue.Str("Local tools are not available in the Nuphos Android app.")),
                    completedAt = Instant.now().toEpochMilli().toDouble(),
                )
                bounced = true
            }
        }
        if (!bounced) return false
        messages = messages.toMutableList().also { it[i] = messages[i].copy(parts = parts) }
        startTurn(TurnOptions(streamId = newId(), resumeReason = "client-tool"))
        return true
    }

    private fun refreshMetadata(detail: AgentConversationDetail, observedAt: Double, watchReadRevision: Long) {
        isBot = detail.avatar != null && !detail.isChannel
        shareable = detail.shareable ?: !isBot
        suggestedPrompt = detail.promptSuggestion?.takeIf {
            it.isNotBlank() && it.length <= ai.nuphos.android.data.IncomingShareIntents.MAX_TEXT
        }
        if (watchReadRevision == watchRevision) watching = detail.watching
        isArchived = detail.archivedAt != null
        readOnly = detail.readOnly ?: false
        timelineEvents = detail.timelineEvents
        waitingAnswers = detail.waitingAnswers.associate { it.requestId to it.note }
        isOwner = detail.isOwner ?: false
        if (!isOwner) downloads = emptyList()
        manages = detail.canManage ?: isOwner
        archives = detail.canArchive ?: manages
        hasActiveRun = detail.activeRun != null
        canCancelRun = detail.canCancelRun ?: false
        canRespondToRun = detail.canRespondToRun ?: false
        serverMetadataObserved = true
        runtimeId = detail.runtimeId
        agentRuntime = detail.agentRuntime
        val key = runtimeId to agentRuntime
        if (modelRuntimeKey != key || (modelSettings == null && modelScopeActive)) {
            // The first read keeps what an earlier launch held; a moved runtime drops it.
            val first = modelRuntimeKey == null
            modelRuntimeKey = key
            resetModelSettings(preservePending = first)
        }
        runtimeDeviceLabel = detail.runtimeLabel?.takeIf { it.isNotBlank() }
        detail.runtimeState?.let { receiveRuntime(it, observedAt) }
        detail.title?.takeIf { it.isNotEmpty() }?.let { title = it }
        if (detail.isChannel) markChannel()
        settleUnclear()
        if (isNative && !steeringUnconfirmed && !steeringRetryRequired && queued.isNotEmpty()) submitSteering()
    }

    private fun receiveRuntime(snapshot: JsonValue, observedAt: Double) {
        val next = RuntimeObservation(snapshot, observedAt)
        if (runtimeObservation?.accepts(next) != false) {
            runtimeObservation = next
            liveToolOutput = liveToolOutput.prune(snapshot)
            val now = RuntimeObservation.now()
            if (next.allows("reply", now)) {
                val waitKey = runtimeWaitKey(next)
                val priorWaits = repliedWaitKey?.split("|").orEmpty().toSet()
                val differentWait = waitKey != null && priorWaits.isNotEmpty() && waitKey.split("|").none { it in priorWaits }
                if (!replySubmissionPending || differentWait) {
                    submissionPending = false
                    replySubmissionPending = false
                }
            } else if (next.fresh(now) && snapshot["schemaVersion"]?.numberValue == 2.0 &&
                snapshot["actions"]?.get("reply")?.boolValue == false && replySubmissionPending
            ) {
                submissionPending = false
                replySubmissionPending = false
            }
            if (snapshot["actions"]?.get("cancel")?.boolValue == false) cancelRequested = false
        }
        observationClock = RuntimeObservation.now()
    }

    private fun runtimeWaitKey(observation: RuntimeObservation?): String? {
        val waits = observation?.snapshot?.get("requests")?.arrayValue?.mapNotNull { it["waitId"]?.stringValue }?.sorted().orEmpty()
        return waits.takeIf { it.isNotEmpty() }?.joinToString("|")
    }

    private fun lockRuntimeReply(toolCallId: String? = null) {
        replySubmissionPending = true
        val matched = runtimeObservation?.snapshot?.get("requests")?.arrayValue?.firstOrNull {
            toolCallId != null && (it["ref"]?.stringValue == toolCallId || it["waitId"]?.stringValue == toolCallId)
        }
        repliedWaitKey = matched?.get("waitId")?.stringValue ?: runtimeWaitKey(runtimeObservation)
    }

    private fun submitSteering() {
        if (steeringPending || steeringRetryRequired || queued.isEmpty()) return
        behindTurn?.let { queueBehindTurn(it); return }
        if (!canSteer) return
        val text = queued.first()
        val assistantId = messages.lastOrNull { it.role == ChatMessage.Role.Assistant }?.id
        val generation = transportGeneration
        val pending = PendingSteering(text, assistantId, steeringReceiptIds())
        steeringPending = true
        scope.launch {
            try {
                if (!permissions.reply || runtimeObservation?.allows("steer", RuntimeObservation.now()) != true || steeringUnconfirmed) return@launch
                val id = steerRuntime(token, teamId, sessionId, text)
                if (!hasAiAccess) return@launch
                if (queued.firstOrNull() == text) queued = queued.drop(1)
                addSteering(id, text, assistantId)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (!hasAiAccess) return@launch
                if ((e as? AgentChatApi.Conflict.Other)?.code == "runtime_steering_unavailable") {
                    // This turn does not take it: the message waits for the next one, as on iOS and Desktop.
                    if (queued.firstOrNull() == text) { behindTurn = ChatMessage.user(text); behindTurnAfter = lastUserId(); keepWaiting() }
                } else if (RuntimeApi.definitelyRejected(e)) {
                    steeringRetryRequired = true
                    showError(e, Words(R.string.convtext_steering_rejected))
                } else {
                    steeringHold = pending
                    error = Words(R.string.convtext_steering_unconfirmed)
                    reconcileSteeringReceipts()
                }
            } finally {
                steeringPending = false
            }
            if (behindTurn != null || (generation == transportGeneration && error == null)) submitSteering()
        }
    }

    /** Gives the server a message the running turn refused, on a request of its own: the stream on screen goes on. */
    private fun queueBehindTurn(message: ChatMessage) {
        steeringPending = true
        scope.launch {
            try {
                if (!permissions.writable) return@launch
                // Read first: a message that did arrive and ran would run again.
                val delivery = if (message.id == unclearBehindTurn) delivery(message.id, behindTurnAfter) else Delivery.NotStored
                if (!hasAiAccess) return@launch
                if (delivery == Delivery.Unknown) {
                    steeringRetryRequired = true
                    error = Words(R.string.convtext_delivery_unconfirmed)
                    return@launch
                }
                val failure = if (delivery == Delivery.Stored) null else sendBehindTurn(message)
                if (!hasAiAccess) return@launch
                if (failure != null) {
                    holdUnclear(message.id)
                    error = failure
                    if (!isStreaming) scope.launch { reloadFromServer() }
                    return@launch
                }
                takenBehindTurn(message.id)
                queuedSends += 1
                serverQueue.refresh()
                if (!isStreaming) scope.launch { reloadFromServer() }
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (!hasAiAccess || behindTurn?.id != message.id) return@launch
                if (RuntimeApi.definitelyRejected(e)) {
                    steeringRetryRequired = true
                    showError(e, Words(R.string.convtext_steering_rejected))
                } else {
                    holdUnclear(message.id)
                    error = Words(R.string.convtext_delivery_unconfirmed)
                    if (!isStreaming) scope.launch { reloadFromServer() }
                }
            } finally {
                steeringPending = false
            }
            submitSteering()
        }
    }

    /**
     * Returns once the server has the message, queued or running; a turn it starts goes on without this request.
     * The result is why that turn failed, if it did at once: the message may not be stored then, so it stays here.
     */
    private suspend fun sendBehindTurn(message: ChatMessage): String? {
        val request = AgentChatApi.chatRequest(token, AgentChatApi.ChatRequest(
            id = sessionId,
            teamId = teamId,
            messages = listOf(message.forWire),
            streamId = newId(),
            credentialAccess = credentialAccess?.json,
            clientCapabilities = CLIENT_CAPABILITIES,
        ))
        return try {
            // No proof in time counts as no answer: the message stays, and a later read of the chat can settle it.
            val frame = withTimeoutOrNull(STORED_WITHIN_MS) {
                readEvents(request).map { JsonValue.parse(it.data) }.firstOrNull(::provesStored)
            } ?: throw NuphosApi.Failure.InvalidResponse
            frame.takeIf { it["type"]?.stringValue == "error" && it["errorCode"]?.stringValue != "message_queued" }
                ?.let { it["errorText"]?.stringValue ?: Words(R.string.convtext_agent_error) }
        } catch (_: SseClient.Failure.Queued) {
            null
        } catch (e: SseClient.Failure.BadStatus) {
            val conflict = AgentChatApi.conflict(e.code, e.rawBody ?: e.body)
            if ((conflict as? AgentChatApi.Conflict.Other)?.code != "message_queued") throw conflict
            null
        }
    }

    /** A turn announces itself, and may end or be stopped, before its message is stored; any other frame comes after. */
    private fun provesStored(frame: JsonValue?): Boolean = when (frame?.get("type")?.stringValue) {
        null, "atlas-turn-start", "atlas-turn-complete", "atlas-turn-paused", "atlas-stream-done" -> false
        "phase" -> frame["phase"]?.stringValue !in setOf("request-accepted", "saving-turn")
        else -> true
    }

    /** The server has this message: it stops waiting here, and the next one takes its place. */
    private fun takenBehindTurn(id: String) {
        if (behindTurn?.id != id) return
        queued = queued.drop(1)
        nextBehindTurn()
    }

    private fun nextBehindTurn() {
        if (behindTurn == null) return
        behindTurn = queued.firstOrNull()?.let { ChatMessage.user(it) }
        keepWaiting()
    }

    /** The app may be closed before the server answers: what waits here is on this device until the server has it. */
    private fun keepWaiting() {
        kept?.keepWaiting(token, sessionId, behindTurn?.let { LaunchChats.Waiting(it.id, queued, behindTurnAfter, teamId) })
    }

    /** A message an earlier launch was sending: whether it arrived is not known here. */
    private fun restoreWaiting() {
        if (!hasAiAccess) return
        val waiting = kept?.waiting(token, sessionId) ?: return
        queued = waiting.texts
        behindTurn = ChatMessage.user(waiting.texts.first()).copy(id = waiting.id)
        behindTurnAfter = waiting.after
        holdUnclear(waiting.id)
        error = Words(R.string.convtext_delivery_unconfirmed)
    }

    /** The server may have this message: it stays, and cannot be taken back until a read settles it. */
    private fun holdUnclear(id: String) {
        unclearBehindTurn = id
        steeringRetryRequired = true
        landing?.cancel()
        landing = landingWindow()
    }

    private fun landingWindow() = scope.launch { delay(STORED_WITHIN_MS) }

    private fun lastUserId() = serverMessages().lastOrNull { it.role == ChatMessage.Role.User }?.id

    /** The messages here without the one the server is not known to have. */
    private fun serverMessages() = if (submissionUnproven) messages.filterNot { it.id == shownUnproven } else messages

    /**
     * The [server]'s messages, and last the unproven one if they do not have it: it stays on screen until it is settled.
     * Not when it already shows in the queue, or was found on a page before these.
     */
    private fun withUnproven(server: List<ChatMessage>, first: Int): List<ChatMessage> {
        val kept = pendingUserMessage?.takeIf { pending ->
            submissionUnproven && server.none { it.id == pending.id } && serverQueue.items.none { it.id == pending.id } &&
                (foundSubmission != pending.id || reachesBack(server, first, submissionAfter))
        }
        shownUnproven = kept?.id
        return if (kept == null) server else server + kept
    }

    /** The queue was read: the unproven message shows there or here, not in both. */
    private fun showUnprovenOnce() {
        if (!submissionUnproven) return
        val id = pendingUserMessage?.id
        if (serverQueue.items.any { it.id == id }) foundSubmission = id
        messages = withUnproven(serverMessages(), baseIndex)
    }

    /** The person moved the unproven message out of the server's queue: the server had it, and no longer keeps it under [id]. */
    private fun settleMoved(id: String) {
        if (!submissionUnproven || pendingUserMessage?.id != id) return
        messages = serverMessages()
        acceptPending()
        error = null
    }

    /** Whether [read], which starts at the index [first], has every message after [after]. */
    private fun reachesBack(read: List<ChatMessage>, first: Int?, after: String?) = first == 0 || read.any { it.id == after }

    private enum class Delivery { Stored, NotStored, Unknown }

    /**
     * Whether the server has the message [id], in its queue or in the chat. [Delivery.NotStored] needs a read that goes
     * back to [after], or to the start of the chat. A read that fails, or stops after [OLDER_PAGES], proves nothing.
     */
    private suspend fun delivery(id: String, after: String?): Delivery {
        try {
            // The queue first: a message leaves it only once it is in the chat.
            if (serverQueue.holds(id)) return Delivery.Stored
            var read = readDetail(token, teamId, sessionId)
            for (older in 0..OLDER_PAGES) {
                if (read.messages.any { it.id == id }) return Delivery.Stored
                if (reachesBack(read.messages, read.messagesFirstIndex, after)) return Delivery.NotStored
                val first = read.messagesFirstIndex ?: break
                if (older < OLDER_PAGES) read = readBefore(token, teamId, sessionId, first)
            }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
        }
        return Delivery.Unknown
    }

    /** Lets go of the unclear message if the server has it, and gives it back if it was not stored and no longer can be. */
    private fun settleUnclear() {
        val id = unclearBehindTurn?.takeIf { it == behindTurn?.id && !steeringPending } ?: return
        if (settling?.isActive == true) return
        settling = scope.launch {
            val delivery = delivery(id, behindTurnAfter)
            // Retry may have started meanwhile, and gets an answer of its own.
            if (hasAiAccess && !steeringPending && unclearBehindTurn == id && behindTurn?.id == id) {
                if (delivery == Delivery.Stored) {
                    takenBehindTurn(id)
                    unclearBehindTurn = null
                    steeringRetryRequired = false
                    error = null
                    submitSteering()
                } else if (delivery == Delivery.NotStored && landing?.isActive != true && !hasActiveRun) {
                    unclearBehindTurn = null
                    error = null
                }
            }
            delay(STORED_WITHIN_MS)
        }
    }

    fun retryQueued(): Boolean {
        if (!steeringRetryRequired || (!canSteer && behindTurn == null) || queued.isEmpty()) return false
        steeringRetryRequired = false
        error = null
        submitSteering()
        return true
    }

    fun recoverRuntime(): Boolean {
        if (!hasAiAccess) return false
        val streamId = currentStreamId ?: return false
        if (!runtimeRecoveryRequired || isStreaming || !loaded || loadError != null) return false
        startTurn(TurnOptions(streamId, explicitResume = true, resumeFrom = streamCursors[streamId] ?: 0))
        return true
    }

    private fun followOptions(active: String?): TurnOptions? {
        if (active == null || active == endedStreamId || (isStreaming && active == currentStreamId)) return null
        return TurnOptions(active, explicitResume = true, resumeFrom = if (isNative || runtimeRecoveryRequired) streamCursors[active] ?: 0 else 0)
    }

    private fun addSteering(id: String, text: String, assistantId: String?) = addSteering(id, text, assistantId, null)

    private fun addSteering(id: String, text: String, assistantId: String?, metadata: JsonValue?) {
        messages = RuntimeTranscript.steering(id, text, assistantId, messages, metadata)
        reconcileSteeringReceipts()
    }

    private fun steeringReceiptIds(): Set<String> = messages.flatMap { it.parts }.filterIsInstance<ChatPart.Data>()
        .filter { it.name == "steering" }.mapNotNull { it.data["id"]?.stringValue }.toSet()

    private fun reconcileSteeringReceipts() {
        val pending = steeringHold ?: return
        val confirmed = messages.firstOrNull { it.id == pending.assistantId }?.parts?.filterIsInstance<ChatPart.Data>()?.any {
            it.name == "steering" && it.data["text"]?.stringValue == pending.text &&
                it.data["id"]?.stringValue?.let { id -> id !in pending.existingIds } == true
        } == true
        if (!confirmed) return
        if (queued.firstOrNull() == pending.text) queued = queued.drop(1)
        steeringHold = null
        if (error == Words(R.string.convtext_steering_unconfirmed)) error = null
    }

    private fun adoptMessages(server: List<ChatMessage>, serverBase: Int) {
        if (server.isEmpty()) return
        val old = messages
        val oldBase = baseIndex
        messages = withUnproven(server.mapIndexed { index, message ->
            val matched = old.firstOrNull { it.id == message.id } ?: run {
                val localIndex = serverBase + index - oldBase
                val local = old.getOrNull(localIndex)
                val serverUser = server.take(index).lastOrNull { it.role == ChatMessage.Role.User }
                val localUser = old.take(maxOf(0, localIndex)).lastOrNull { it.role == ChatMessage.Role.User }
                local?.takeIf { message.role == ChatMessage.Role.Assistant && it.role == message.role && serverUser != null && serverUser.id == localUser?.id }
            }
            steeringHold?.takeIf { it.assistantId == matched?.id && matched?.role == ChatMessage.Role.Assistant }?.let { pending ->
                steeringHold = pending.copy(assistantId = message.id)
            }
            if (matched != null) streamAssistantIds.entries.filter { it.value == matched.id }.forEach { it.setValue(message.id) }
            val receipts = matched?.parts?.filter { it is ChatPart.Data && it.name == "steering" }.orEmpty()
            var merged = message
            for (receipt in receipts.filterIsInstance<ChatPart.Data>()) {
                val id = receipt.data["id"]?.stringValue ?: continue
                merged = RuntimeTranscript.steering(id, receipt.data["text"]?.stringValue.orEmpty(), merged.id,
                    listOf(merged), receipt.data["metadata"]).single()
            }
            merged
        }, serverBase)
        baseIndex = serverBase
        reconcileSteeringReceipts()
    }

    /**
     * A reaction changes no message but `transcriptUpdatedAt`, so a read that brings nothing newer
     * still brings who reacted with what; the messages themselves stay as they are here.
     */
    private fun adoptReactions(server: List<ChatMessage>) {
        val byId = server.associate { it.id to it.reactions }
        if (messages.none { m -> byId[m.id]?.let { it != m.reactions } == true }) return
        messages = messages.map { m -> byId[m.id]?.takeIf { it != m.reactions }?.let { m.copy(reactions = it) } ?: m }
    }

    private fun hasReply(detail: AgentConversationDetail, userId: String): Boolean {
        val index = detail.messages.indexOfFirst { it.id == userId && it.role == ChatMessage.Role.User }
        return index >= 0 && detail.messages.drop(index + 1).takeWhile { it.role != ChatMessage.Role.User }.any { it.role == ChatMessage.Role.Assistant && it.hasRenderableContent }
    }

    private fun reconcileAdmission(detail: AgentConversationDetail) {
        // A resend whose run ended while the phone was offline ends quietly, with nothing to recover.
        if (rejectedSubmission == null && retryUserMessage?.let { hasReply(detail, it.id) } == true) {
            retrySubmission?.attachments?.forEach { it.releaseOwnedCopy() }
            forgetRetry()
        }
        if (!runtimeRecoveryRequired && !submissionFound) return
        val userId = pendingUserMessage?.id ?: return
        val canonicalReply = hasReply(detail, userId)
        val idle = detail.activeRun == null && (!isNative || detail.runtimeState?.get("actions")?.get("send")?.boolValue == true)
        if (canonicalReply && idle) {
            acceptPending()
        }
    }

    /**
     * A failed send the server does not have goes back to the person as not sent, before the server's messages replace
     * it here. One the server has, had or may have stays unconfirmed, unless its stream [ended] or its run goes on.
     */
    private suspend fun settleUnsent(detail: AgentConversationDetail, ended: Boolean = false) {
        val id = pendingUserMessage?.id ?: return
        if (!submissionUnproven || (!runtimeRecoveryRequired && !submissionFound) || isStreaming) return
        val running = detail.activeRun?.streamId == submissionStreamId
        if (running && !isNative) return
        // In the chat, with its own run or after the stream it was waiting behind: nothing is left to ask about.
        if ((running || ended || !runtimeRecoveryRequired) && detail.messages.any { it.id == id }) return acceptPending()
        if (running) { foundSubmission = id; runtimeRecoveryRequired = false; return }
        // Once found it is no longer on its way: if it is gone, that shows at once.
        if (!ended && runtimeRecoveryRequired && submissionLanding?.isActive == true && reachesBack(detail.messages, detail.messagesFirstIndex ?: 0, submissionAfter)) return
        val generation = transportGeneration
        val delivery = delivery(id, submissionAfter)
        if (!hasAiAccess || generation != transportGeneration || pendingUserMessage?.id != id || !submissionUnproven) return
        // It is neither waiting nor in the chat any more: now there is something to check.
        if (delivery == Delivery.NotStored && submissionFound) runtimeRecoveryRequired = true
        if (delivery == Delivery.Stored) foundSubmission = id
        when {
            // Still in the queue, or it just left it: it stays on screen until the chat that is read has it.
            delivery == Delivery.Stored && (ended || !runtimeRecoveryRequired) ->
                if (reachesBack(detail.messages, detail.messagesFirstIndex ?: 0, submissionAfter)) runtimeRecoveryRequired = false else acceptPending()
            delivery == Delivery.NotStored && foundSubmission != id && submissionLanding?.isActive != true -> { rejectPending(); error = null }
            // Nothing proven: the next read waits as long again.
            submissionLanding?.isActive != true -> submissionLanding = landingWindow()
        }
    }

    suspend fun reloadFromServer() = reloadFromServer(streamOver = false)

    private suspend fun reloadFromServer(streamOver: Boolean) {
        if (!hasAiAccess) return
        delay(400)
        if (!hasAiAccess || (isStreaming && !isNative)) return
        val generation = transportGeneration
        val observedAt = RuntimeObservation.now()
        val watchReadRevision = watchRevision
        val detail = runCatching { readTranscriptDetail() }.getOrNull()
        if (generation != transportGeneration || movingAgent || !hasAiAccess) return
        if (detail == null) { recallRows = emptySet(); return }
        refreshMetadata(detail, observedAt, watchReadRevision)
        reconcileAdmission(detail)
        settleUnsent(detail, ended = streamOver)
        if (generation != transportGeneration || movingAgent || !hasAiAccess) return
        if (isStreaming) { recallRows = emptySet(); readTranscript = null; return }
        val serverTotal = (detail.messagesFirstIndex ?: 0) + detail.messages.size
        if (isNative || serverTotal >= baseIndex + serverMessages().size) { adoptMessages(detail.messages, detail.messagesFirstIndex ?: 0); keep(detail) }
        else adoptReactions(detail.messages)
        recordReadTranscript(detail)
        lastSyncedSignature = signature()
    }

    private var shownBefore = false
    // The stream is a turn started elsewhere, followed here, not one this app sent.
    private var followingOnly = false

    suspend fun pollWhileIdle() {
        if (!hasAiAccess) return
        // Back on a chat it showed before (or back in the foreground), the first read is at once,
        // not after 3 s (#3526). A first open has just loaded it: reading again then would race that load.
        var wait = !shownBefore
        shownBefore = true
        try {
            while (coroutineContext.isActive && hasAiAccess) {
                if (wait) delay(3_000)
                wait = true
                if (!hasAiAccess) return
                observationClock = RuntimeObservation.now()
                if (!loaded || loadError != null || movingAgent || (!isNative && isStreaming)) continue
                val generation = transportGeneration
                val observedAt = RuntimeObservation.now()
                val watchReadRevision = watchRevision
                val detail = runCatching { readTranscriptDetail() }.getOrNull()
                if (generation != transportGeneration || movingAgent || !hasAiAccess) continue
                if (detail == null) { recallRows = emptySet(); continue }
                refreshMetadata(detail, observedAt, watchReadRevision)
                reconcileAdmission(detail)
                settleUnsent(detail)
                if (generation != transportGeneration || movingAgent || !hasAiAccess) continue
                val run = detail.activeRun
                val follow = followOptions(run?.streamId)
                if (follow != null) {
                    adoptBeforeFollowing(detail)
                    startTurn(follow)
                    continue
                }
                if (!isStreaming) adoptReactions(detail.messages)
                if (!isStreaming && (isNative || (detail.messagesFirstIndex ?: 0) + detail.messages.size > baseIndex + serverMessages().size)) {
                    adoptMessages(detail.messages, detail.messagesFirstIndex ?: 0)
                    recordReadTranscript(detail)
                    lastSyncedSignature = signature()
                    keep(detail)
                } else if (!isStreaming && messages == detail.messages) {
                    recordReadTranscript(detail)
                } else {
                    recallRows = emptySet()
                    readTranscript = null
                }
            }
        } finally {
            stopFollowing()
        }
    }

    /**
     * Off screen (the chat left, or the app in the background): stop following a turn started
     * elsewhere, as Desktop does (#3526). It keeps running on the server, and this app's own
     * sends keep streaming. Back on screen, the poll follows it again from where it is.
     */
    private fun stopFollowing() {
        if (!isStreaming || !followingOnly) return
        transportGeneration += 1
        streamJob?.cancel()
        streamJob = null
        isStreaming = false
        phaseLabel = null
    }

    private fun adoptBeforeFollowing(detail: AgentConversationDetail) {
        recallRows = emptySet()
        readTranscript = null
        if (isNative) adoptMessages(detail.messages, detail.messagesFirstIndex ?: 0)
        else {
            val lastUser = detail.messages.indexOfLast { it.role == ChatMessage.Role.User }
            baseIndex = detail.messagesFirstIndex ?: 0
            messages = withUnproven(if (lastUser >= 0) detail.messages.take(lastUser + 1) else detail.messages, baseIndex)
        }
    }

    private fun resumeAssistantIndex(streamId: String, cursor: Int): Int? {
        if (!isNative || cursor <= 0) return null
        val id = streamAssistantIds[streamId] ?: return null
        return messages.indexOfFirst { it.id == id && it.role == ChatMessage.Role.Assistant }.takeIf { it >= 0 }
    }

    private suspend fun runTurn(options: TurnOptions, generation: Int): TurnResult {
        val cursor = RuntimeFrameCursor(options.resumeFrom)
        var resumeFrom = options.resumeFrom
        var reconnects = 0
        var freshRetries = 0
        var idleTimeouts = 0
        var gatewayRetries = 0
        var notReadyRetries = 0
        var forceFresh = false
        var usedFreshFallback = false
        var accepted = false
        var sendFullTranscript = false
        var rebaseTo: Int? = null
        var toolExecutionMayHaveStarted = false
        var sawTurnComplete = false
        var paused: Paused? = null
        var lastErrorText: String? = null
        var assistantIndex: Int? = resumeAssistantIndex(options.streamId, options.resumeFrom)
        var reducer: UIStreamReducer? = assistantIndex?.let { UIStreamReducer(messages[it]) }

        while (coroutineContext.isActive && hasAiAccess) {
            val shouldResume = !forceFresh && (options.explicitResume || reconnects > 0 || resumeFrom > 0 || (isNative && accepted))
            forceFresh = false
            val window = transcriptWindow(options.streamId, full = sendFullTranscript, rebase = rebaseTo)
            val firstPost = resumeFrom == 0 && !accepted
            // Reading a run again from its start repeats what its commands printed.
            if (resumeFrom == 0 && liveOutputStreamId == options.streamId) liveToolOutput = LiveToolOutput()
            liveOutputStreamId = options.streamId
            val body = AgentChatApi.ChatRequest(
                id = sessionId,
                teamId = teamId,
                messages = window.messages.map { it.forWire },
                baseIndex = window.baseIndex.takeIf { it > 0 },
                streamId = options.streamId,
                resume = shouldResume,
                resumeFrom = resumeFrom,
                continueAfterInterruption = if (options.continueAfterInterruption && firstPost) true else null,
                resumeReason = if (firstPost) options.resumeReason else null,
                permissionMode = options.permissionMode,
                credentialAccess = credentialAccess?.json,
                clientCapabilities = CLIENT_CAPABILITIES,
                runtimeId = if (shouldResume == true) null else outgoingCreationBinding?.runtimeId,
                agentRuntime = if (shouldResume == true) null else outgoingCreationBinding?.agentRuntime,
                initialSessionConfig = if (firstPost && !shouldResume) options.initialSessionConfig else null,
            )
            var needsFreshRetry = false
            // A signed-out or out-of-usage runtime fails every retry the same way.
            var runtimeCannotRun = false
            var terminal = false
            var queuedByServer = false
            var streamError: Throwable? = null
            try {
                if (!hasAiAccess) return TurnResult.Aborted
                val request = AgentChatApi.chatRequest(token, body)
                readEvents(request)
                    .catch { e -> streamError = e }
                    .collect { event ->
                        if (generation != transportGeneration || movingAgent || !hasAiAccess) return@collect
                        if (event.data == "[DONE]") return@collect
                        val frame = JsonValue.parse(event.data) ?: return@collect
                        resumeFrom = cursor.decoded(frame)
                        streamCursors[options.streamId] = resumeFrom
                        val type = frame["type"]?.stringValue ?: return@collect
                        // Another run's output, or a stream that is over or gone, does not say the server took this message.
                        if (pendingSubmission != null && options.streamId == submissionStreamId && type != "atlas-stream-done" &&
                            frame["errorCode"]?.stringValue != "stream_unresumable") submissionAccepted = true
                        accepted = true
                        if (type == "error") {
                            val code = frame["errorCode"]?.stringValue
                            if (code == "stream_unresumable") endedStreamId = options.streamId
                            // The stream is gone, not failed: the server holds what the run did, so the turn ends
                            // quietly and the transcript is read, as for a run that completed.
                            if (code == "stream_unresumable" && (sawTurnComplete || isNative)) return@collect
                            // Another turn took the runtime mid-start; the server put the message back at the head of the queue.
                            if (code == "message_queued") { queuedByServer = true; throw Terminal() }
                            lastErrorText = frame["errorText"]?.stringValue ?: Words(R.string.convtext_agent_error)
                            runtimeCannotRun = code == "runtime_auth_required" || code == "runtime_usage_exhausted"
                            needsFreshRetry = true
                            return@collect
                        }
                        reconnects = 0
                        idleTimeouts = 0
                        if (type == "atlas-stream-done") {
                            if (!needsFreshRetry) terminal = true
                            throw Terminal()
                        }
                        if (type in setOf("tool-input-available", "tool-output-available", "tool-output-error", "tool-approval-request")) {
                            toolExecutionMayHaveStarted = true
                        }
                        if (type == "atlas-turn-complete") sawTurnComplete = true
                        if (type == "atlas-turn-paused") {
                            paused = Paused(frame["reason"]?.stringValue ?: "other", frame["detail"])
                        }
                        autoResumeAttempts = 0
                        if (pendingSubmission != null && options.streamId == submissionStreamId) forgetRetry()
                        handle(frame, type, assistantIndex, reducer).also {
                            assistantIndex = it.first
                            reducer = it.second
                            assistantIndex?.let { index -> messages.getOrNull(index)?.id?.let { id -> streamAssistantIds[options.streamId] = id } }
                        }
                    }
            } catch (_: Terminal) {
                // ended by atlas-stream-done
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                streamError = e
            } finally {
                // However a send ends, also cancelled to follow another run, it may still store the message.
                if (!shouldResume && submissionUnproven) { submissionLanding?.cancel(); submissionLanding = landingWindow() }
            }
            val err = streamError
            if (err is CancellationException) return TurnResult.Aborted
            if (queuedByServer || err is SseClient.Failure.Queued) return TurnResult.Queued
            if (err is SseClient.Failure.BadStatus) {
                if (pendingSubmission != null && !accepted && err.code >= 500) return TurnResult.Failed(Words(R.string.convtext_delivery_unconfirmed))
                val conflict = AgentChatApi.conflict(err.code, err.rawBody ?: err.body)
                val code = (conflict as? AgentChatApi.Conflict.Other)?.code
                when {
                    // The runtime refused the start and the server put the message back in its queue: it wasn't refused.
                    code == "message_queued" -> return TurnResult.Queued
                    // A resume for a conversation the server never created: send it as the first request, as iOS does.
                    shouldResume && resumeFrom == 0 && !options.explicitResume && !usedFreshFallback &&
                        ((err.code == 404 && code == "not_found") ||
                            (!isNative && pendingSubmission == null && conflict is AgentChatApi.Conflict.StreamNotResumable)) -> {
                        usedFreshFallback = true
                        if (conflict is AgentChatApi.Conflict.StreamNotResumable) {
                            val detail = runCatching { readTranscriptDetail() }.getOrNull()
                                ?: return TurnResult.Failed(conflict.message ?: conflict.toString())
                            val sent = messages.lastOrNull { it.role == ChatMessage.Role.User }?.id
                            when (val next = StreamGone.decide(detail.messages, detail.activeRun?.streamId, sent)) {
                                is StreamGone.Follow -> {
                                    val follow = followOptions(next.streamId) ?: return TurnResult.Failed(conflict.message ?: conflict.toString())
                                    adoptBeforeFollowing(detail)
                                    return TurnResult.Follow(follow)
                                }
                                StreamGone.Replied -> {
                                    adoptMessages(detail.messages, detail.messagesFirstIndex ?: 0)
                                    return TurnResult.Completed(sawTurnComplete = true, paused = null)
                                }
                                StreamGone.Resend -> Unit
                            }
                        }
                        forceFresh = true
                        continue
                    }
                    // As with an expired stream frame: the run is gone, not failed, so the turn ends quietly.
                    isNative && conflict is AgentChatApi.Conflict.StreamNotResumable -> {
                        endedStreamId = options.streamId
                        return TurnResult.Completed(sawTurnComplete = true, paused = null)
                    }
                    conflict is AgentChatApi.Conflict.TranscriptOutOfSync && !sendFullTranscript -> {
                        if (conflict.storedMessageCount != null && rebaseTo == null) rebaseTo = conflict.storedMessageCount else sendFullTranscript = true
                        continue
                    }
                    // A send the server queue doesn't take can still meet a runtime that is starting up.
                    code == "runtime_not_accepting_message" && !accepted && notReadyRetries < 30 -> {
                        notReadyRetries += 1
                        phaseLabel = Words(R.string.convtext_phase_waiting_runtime)
                        delay(backoff(notReadyRetries, 0.5, 3.0).toLong())
                        continue
                    }
                    // Messages here the server never stored: take the server's transcript.
                    code == "invalid_message_batch" && !accepted -> {
                        runCatching { readTranscriptDetail() }.getOrNull()?.let { adoptMessages(it.messages, it.messagesFirstIndex ?: 0) }
                        return TurnResult.Failed(Words(R.string.convtext_task_reloaded), definiteRejection = true)
                    }
                    conflict is AgentChatApi.Conflict.Other && reconnects == 0 && err.code in GATEWAY && gatewayRetries < 3 -> {
                        gatewayRetries += 1
                        delay(backoff(gatewayRetries, 0.7, 5.0).toLong())
                        if (!isNative && !options.explicitResume) {
                            forceFresh = true
                            resumeFrom = 0
                            cursor.reset()
                        }
                        continue
                    }
                    else -> {
                        if (conflict is AgentChatApi.Conflict.StreamNotResumable) endedStreamId = options.streamId
                        return TurnResult.Failed(conflict.message ?: conflict.toString(), err.code in 400..499 && err.code != 408 && !accepted && !shouldResume,
                            conflict as? AgentChatApi.Conflict.RuntimeBlocked)
                    }
                }
            }
            if (err is SseClient.Failure.IdleTimeout) {
                if (pendingSubmission != null && !accepted && resumeFrom == 0) return TurnResult.Failed(Words(R.string.convtext_delivery_unconfirmed))
                idleTimeouts += 1
                if (idleTimeouts > 3) return TurnResult.Failed(Words(R.string.convtext_connection_quiet))
                reconnects = 0
                continue
            }
            if (err != null && err !is Terminal) {
                reconnects += 1
                phaseLabel = Words(R.string.convtext_phase_reconnecting)
                if (reconnects > 20) return TurnResult.Failed(err.message ?: Words(R.string.convtext_connection_lost))
                delay(backoff(reconnects, 0.5, 5.0).toLong())
                continue
            }
            if (!coroutineContext.isActive) return TurnResult.Aborted
            if (needsFreshRetry) {
                if (isNative || options.explicitResume || toolExecutionMayHaveStarted || runtimeCannotRun) {
                    return TurnResult.Failed(lastErrorText ?: Words(R.string.convtext_agent_error))
                }
                freshRetries += 1
                if (freshRetries > 3) return TurnResult.Failed(lastErrorText ?: Words(R.string.convtext_agent_error))
                assistantIndex?.let { i ->
                    if (i in messages.indices) messages = messages.toMutableList().also { it.removeAt(i) }
                }
                assistantIndex = null
                reducer = null
                forceFresh = true
                resumeFrom = 0
                cursor.reset()
                delay(backoff(freshRetries, 0.6, 4.0).toLong())
                continue
            }
            if (terminal || sawTurnComplete) return TurnResult.Completed(sawTurnComplete, paused)
            reconnects += 1
            phaseLabel = Words(R.string.convtext_phase_reconnecting)
            if (reconnects > 20) return TurnResult.Failed(Words(R.string.convtext_connection_lost))
            delay(backoff(reconnects, 0.5, 5.0).toLong())
        }
        return TurnResult.Aborted
    }

    private class Terminal : Exception()

    private fun handle(
        frame: JsonValue,
        type: String,
        assistantIndex: Int?,
        reducer: UIStreamReducer?,
    ): Pair<Int?, UIStreamReducer?> {
        var idx = assistantIndex
        var red = reducer
        when (type) {
            "runtime-state" -> {
                if (agentRuntime != "nuphos" && frame["snapshot"] != null) nativeAdmissionObserved = true
                frame["snapshot"]?.let { receiveRuntime(it, RuntimeObservation.frameObservedAt(RuntimeObservation.now(), System.currentTimeMillis().toDouble(), frame["emittedAt"]?.numberValue)) }
                return idx to red
            }
            "tool-output-delta" -> {
                liveToolOutput = liveToolOutput.receive(frame)
                return idx to red
            }
            "tool-output-available", "tool-output-error" ->
                frame["toolCallId"]?.stringValue?.let { liveToolOutput = liveToolOutput.finish(it) }
            "atlas-transcript-snapshot" -> {
                val snapshot = decodeMessages(frame["messages"])
                adoptMessages(snapshot, 0)
                return null to null
            }
            "atlas-turn-start" -> {
                messages = withUnproven(RuntimeTranscript.userTurn(decodeMessages(frame["messages"]), serverMessages()), baseIndex)
                return null to null
            }
            "data-steering" -> {
                val data = frame["data"]
                val id = data?.get("id")?.stringValue
                val target = idx?.let { messages.getOrNull(it)?.id }
                    ?: serverMessages().lastOrNull()?.takeIf { it.role == ChatMessage.Role.Assistant }?.id
                if (id != null) addSteering(id, data["text"]?.stringValue.orEmpty(), target, data["metadata"])
                if (red != null && idx != null) messages.getOrNull(idx)?.let { red.message = it }
                return idx to red
            }
            "phase" -> {
                phaseLabel = phaseLabel(frame["phase"]?.stringValue)
                return idx to red
            }
            "atlas-turn-complete", "atlas-turn-paused" -> {
                if (type == "atlas-turn-complete") releaseAcceptedAttachmentCopies()
                submissionPending = false
                replySubmissionPending = false
                // Another run's end leaves a message the server has not confirmed as it was.
                if (!submissionUnproven) { pendingSubmission = null; runtimeRecoveryRequired = false }
                phaseLabel = null
                return idx to red
            }
            "atlas-autonomous-turn-start" -> {
                val id = frame["messageId"]?.stringValue ?: return idx to red
                messages = withUnproven(RuntimeTranscript.autonomous(id, serverMessages()), baseIndex)
                idx = messages.indexOfFirst { it.id == id }
                red = UIStreamReducer(messages[idx])
                return idx to red
            }
            "authorization-decision" -> {
                val callId = frame["toolCallId"]?.stringValue ?: return idx to red
                val found = findTool(callId) ?: return idx to red
                replaceTool(found.first, found.second, found.third.copy(authorization = frame))
                return idx to red
            }
            "memory-ingest" -> {
                applyMemoryIngest(frame, idx)
                return idx to red
            }
            "memory-provenance" -> {
                val result = applyMemoryProvenance(frame, idx, red)
                return result
            }
        }
        if (type == "start") {
            val messageId = frame["messageId"]?.stringValue
            val existing = messages.indexOfFirst { it.id == messageId && it.role == ChatMessage.Role.Assistant }
            if (existing >= 0) { idx = existing; red = UIStreamReducer(messages[existing]) }
        }
        if (idx == null) {
            val m = ChatMessage(role = ChatMessage.Role.Assistant, parts = emptyList())
            messages = withUnproven(serverMessages() + m, baseIndex)
            idx = messages.indexOfLast { it.id == m.id }
            red = UIStreamReducer(m)
        }
        val i = idx ?: return idx to red
        if (i !in messages.indices) return idx to red
        if (red == null) red = UIStreamReducer(messages[i])
        if (type == "start") phaseLabel = phaseLabel ?: Words(R.string.convtext_phase_thinking)
        if (type in setOf("text-delta", "reasoning-delta", "tool-input-start")) phaseLabel = null
        if (type in setOf("tool-output-available", "tool-output-denied")) phaseLabel = null
        val outcome = red.apply(frame)
        val updated = red.message.copy(createdAt = messages[i].createdAt ?: Instant.now(), turnOrigin = messages[i].turnOrigin)
        messages = messages.toMutableList().also { it[i] = updated }
        if (outcome == UIStreamReducer.Outcome.Error) error = red.errorText
        return idx to red
    }

    private fun decodeMessages(value: JsonValue?): List<ChatMessage> = value?.arrayValue?.mapNotNull {
        runCatching { Http.json.decodeFromString(ChatMessage.serializer(), Http.json.encodeToString(JsonValue.serializer(), it)) }.getOrNull()
    }.orEmpty()

    private fun applyMemoryProvenance(frame: JsonValue, assistantIndex: Int?, reducer: UIStreamReducer?): Pair<Int?, UIStreamReducer?> {
        val recalled = (frame["recalledPersonalIds"]?.arrayValue?.size ?: 0) + (frame["recalledTeamIds"]?.arrayValue?.size ?: 0)
        val fetched = frame["fetchedIds"]?.arrayValue?.size ?: 0
        var idx = assistantIndex
        var red = reducer
        if (idx == null) {
            val m = ChatMessage(role = ChatMessage.Role.Assistant, parts = emptyList())
            messages = withUnproven(serverMessages() + m, baseIndex)
            idx = messages.indexOfLast { it.id == m.id }
            red = UIStreamReducer(m)
        }
        val i = idx ?: return idx to red
        val key = "${frame["sessionId"]?.stringValue.orEmpty()}/${frame["turnKey"]?.stringValue.orEmpty()}"
        val parts = messages[i].parts.filter { part ->
            if (part is ChatPart.Other && part.value["type"]?.stringValue == "memory-provenance") {
                val k = "${part.value["sessionId"]?.stringValue.orEmpty()}/${part.value["turnKey"]?.stringValue.orEmpty()}"
                k != key
            } else true
        }.toMutableList()
        if (recalled + fetched > 0) parts.add(0, ChatPart.Other(frame))
        messages = messages.toMutableList().also { it[i] = messages[i].copy(parts = parts) }
        if (red != null) red.message = red.message.copy(parts = parts)
        return idx to red
    }

    private fun applyMemoryIngest(frame: JsonValue, assistantIndex: Int?) {
        val i = assistantIndex ?: messages.indexOfLast { it.role == ChatMessage.Role.Assistant }
        if (i < 0) return
        val eventId = frame["eventId"]?.stringValue ?: UUID.randomUUID().toString()
        val created = frame["memoriesCreated"]?.numberValue ?: 0.0
        val updatedCount = frame["memoriesUpdated"]?.numberValue ?: 0.0
        val ok = frame["status"]?.stringValue == "ok" && frame["jobStatus"]?.stringValue == "succeeded" && created + updatedCount > 0
        val parts = messages[i].parts.filterNot {
            it is ChatPart.Other && it.value["type"]?.stringValue == "memory-ingest" && it.value["eventId"]?.stringValue == eventId
        }.toMutableList()
        if (ok) parts += ChatPart.Other(frame)
        messages = messages.toMutableList().also { it[i] = messages[i].copy(parts = parts) }
    }

    private data class Window(val messages: List<ChatMessage>, val baseIndex: Int)

    private fun transcriptWindow(streamId: String, full: Boolean, rebase: Int?): Window {
        // Only its own request may hand the server the unproven message.
        val messages = if (streamId == submissionStreamId) messages else serverMessages()
        val base = rebase ?: baseIndex
        val lastUser = messages.indexOfLast { it.role == ChatMessage.Role.User }
        val from = if (full || lastUser <= 0) 0 else lastUser
        // The server keeps its first `baseIndex` messages and replaces the rest with what's sent. Starting
        // after any message this app can't read is what keeps that message there.
        val start = maxOf(from, messages.indexOfLast { it.isIncomplete } + 1)
        return Window(messages.drop(start), base + start)
    }

    private fun signature(): Int {
        var h = sessionId.hashCode()
        h = 31 * h + title.hashCode()
        h = 31 * h + baseIndex
        for (m in messages) {
            h = 31 * h + m.id.hashCode()
            h = 31 * h + m.role.hashCode()
            h = 31 * h + m.wireParts.joinToString { it.json.compact }.hashCode()
        }
        return h
    }

    private fun scheduleTranscriptSync(afterMs: Long) {
        transcriptSyncJob?.cancel()
        transcriptSyncJob = scope.launch {
            delay(afterMs)
            syncTranscriptNow()
        }
    }

    suspend fun syncTranscriptNow() {
        if (!canManage || isNative || serverOwnedTranscript || messages.isEmpty()) return
        // Writing this list back would replace messages on the server that this app can't read.
        if (messages.any { it.isIncomplete }) return
        val sig = signature()
        if (sig == lastSyncedSignature) return
        val wire = serverMessages().map { it.forWire }
        try {
            val skipped = writeTranscript(token, teamId, sessionId, title, wire, if (transcriptFullResend) null else (transcriptRebasedTo ?: baseIndex))
            if (skipped in setOf("server_authoritative", "slack_bound")) serverOwnedTranscript = true
            lastSyncedSignature = sig
        } catch (e: AgentChatApi.Conflict.TranscriptOutOfSync) {
            if (e.storedMessageCount != null && transcriptRebasedTo == null && !transcriptFullResend) {
                transcriptRebasedTo = e.storedMessageCount
            } else {
                transcriptFullResend = true
            }
            if (!hasAiAccess) return
            runCatching {
                writeTranscript(token, teamId, sessionId, title, wire, if (transcriptFullResend) null else transcriptRebasedTo)
            }.onSuccess { lastSyncedSignature = sig }
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            Log.d(TAG, "transcript sync failed: $e")
        }
    }

    private fun findTool(callId: String): Triple<Int, Int, ChatPart.Tool>? {
        for (mi in messages.indices.reversed()) {
            for (pi in messages[mi].parts.indices) {
                val t = messages[mi].parts[pi] as? ChatPart.Tool
                if (t?.toolCallId == callId) return Triple(mi, pi, t)
            }
        }
        return null
    }

    private fun replaceTool(mi: Int, pi: Int, part: ChatPart.Tool) {
        val parts = messages[mi].parts.toMutableList()
        parts[pi] = part
        messages = messages.toMutableList().also { it[mi] = messages[mi].copy(parts = parts) }
    }

    private fun finalizeOrphans() {
        val i = messages.indexOfLast { it.role == ChatMessage.Role.Assistant }
        if (i >= 0) messages = messages.toMutableList().also { it[i] = messages[i].finalizeIncompleteTools() }
    }

    /** Revoke local work and unsent copies without cancelling the server run. */
    fun disposeForConsent() {
        suggestedPrompt = null
        localSenders.clear()
        localSenderKey = null
        currentLocalSender = { null }
        deactivateQueue()
        downloads = emptyList()
        timelineEvents = emptyList()
        waitingAnswers = emptyMap()
        modelScopeActive = false
        resetModelSettings()
        initialModelPick = null
        linkedResources.invalidate()
        recallRows = emptySet()
        readTranscript = null
        readGeneration++
        detailLoadGeneration++
        consentDisposed = true
        transportGeneration += 1
        uploadGeneration += 1
        scope.cancel()
        retainedTransfer?.let { transfers.cancel(it) }
        val unsent = listOfNotNull(uploadDraft, rejectedSubmission, retrySubmission) +
            listOfNotNull(pendingSubmission.takeIf { !submissionAccepted })
        unsent.flatMap { it.attachments }.distinctBy { it.id }.forEach { it.releaseOwnedCopy() }
        if (!submissionAccepted) preparedTransfer?.payloads?.forEach { it.source?.release() }
        uploadDraft = null
        rejectedSubmission = null
        pendingSubmission = null
        pendingUserMessage = null
        retrySubmission = null
        retryUserMessage = null
        retainedTransfer = null
        preparedTransfer = null
        queued = emptyList()
        uploadBusy = false
        uploadProgress = null
        uploadError = null
        isStreaming = false
        phaseLabel = null
        submissionPending = false
        replySubmissionPending = false
        steeringPending = false
        steeringHold = null
        behindTurn = null
        unclearBehindTurn = null
        credentialAccess = null
    }

    private fun newId() = UUID.randomUUID().toString().lowercase()

    private fun backoff(attempt: Int, base: Double, cap: Double): Double =
        min(cap, base * 2.0.pow(maxOf(0, attempt - 1).toDouble())) * 1000

    private fun describeStall(paused: Paused) = when (paused.reason) {
        "model-silence" -> Words(R.string.convtext_stall_model_silence)
        "tool-execution-timeout" -> Words(R.string.convtext_stall_tool_timeout)
        "output-budget" -> Words(R.string.convtext_stall_output_budget)
        "turn-deadline" -> Words(R.string.convtext_stall_turn_deadline)
        "content-filter" -> Words(R.string.convtext_stall_content_filter)
        "shutdown" -> Words(R.string.convtext_stall_shutdown)
        else -> Words(R.string.convtext_stall_interrupted)
    }

    companion object {
        private const val TAG = "nuphos.chat"
        private const val STORED_WITHIN_MS = 30_000L
        /** How many pages of 100 messages to read behind the last 100 while looking for an unclear message. */
        private const val OLDER_PAGES = 10
        /** How far back a jump reads, in turn; the server gives no more than the last in one read. */
        private val BACK = listOf(300, 1_000)
        private val GATEWAY = setOf(502, 503, 504, 520, 521, 522, 523, 524)
        private val CLIENT_CAPABILITIES = mapOf("localTools" to false, "serverQueue" to true, "secretCard" to true)

        /** A chat that does not exist yet. It keeps what it holds where every chat does (#5636). */
        fun fresh(token: String, teamId: String, binding: ai.nuphos.android.data.RuntimeBinding? = null, kept: LaunchChats? = null) =
            ChatSession(token, teamId, creationRuntimeBinding = binding, kept = kept).also { it.loaded = true }

        fun phaseLabel(phase: String?): String? = when (phase) {
            "request-accepted" -> Words(R.string.convtext_phase_starting)
            "saving-turn" -> Words(R.string.convtext_phase_saving)
            "building-context" -> Words(R.string.convtext_phase_building_context)
            "loading-credentials" -> Words(R.string.convtext_phase_loading_credentials)
            "preparing-tools" -> Words(R.string.convtext_phase_preparing_tools)
            "building-prompt" -> Words(R.string.convtext_phase_building_prompt)
            "recalling-memory" -> Words(R.string.convtext_phase_recalling_memory)
            "preparing-model" -> Words(R.string.convtext_phase_preparing_model)
            "connecting-model" -> Words(R.string.convtext_phase_connecting)
            "thinking" -> Words(R.string.convtext_phase_thinking)
            else -> null
        }
    }

    // Last, once every property above holds its first value.
    init { openOnKept(); restoreWaiting() }
}

private val HELD_PICK = kotlinx.serialization.builtins.MapSerializer(
    kotlinx.serialization.serializer<String>(), kotlinx.serialization.serializer<String>())
