package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource

import android.Manifest
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.runtime.rememberUpdatedState
import ai.nuphos.android.voice.*

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.content.ReceiveContentListener
import androidx.compose.foundation.content.contentReceiver
import androidx.compose.foundation.content.consume
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.OutputTransformation
import androidx.compose.foundation.text.input.KeyboardActionHandler
import kotlinx.coroutines.Job
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.Photo
import androidx.compose.material.icons.outlined.PlayArrow
import ai.nuphos.android.ui.components.NuphosDisc
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChangeIgnoreConsumed
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.ComposerSubmission
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.PermissionMode
import ai.nuphos.android.model.PersonMention
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.session.RuntimeSelections
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.agent.ComposerSettingsChip
import ai.nuphos.android.ui.agent.agentRuntimeLabel
import ai.nuphos.android.ui.components.NuphosPopover
import ai.nuphos.android.ui.components.NuphosPopoverPickerRow
import ai.nuphos.android.ui.components.NuphosPopoverRow
import java.io.ByteArrayOutputStream
import ai.nuphos.android.ui.chats.VideoFrames
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ai.nuphos.android.data.AttachmentTransfers
import ai.nuphos.android.data.AttachmentRetention
import kotlinx.coroutines.isActive
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.io.File
import java.io.InputStream
import java.io.FilterInputStream
import kotlin.math.abs

/**
 * A send [ChatComposer] runs once per request, to [send] instead of its own `onSend` (#5751).
 * Every outcome other than [send] accepting it ends in [refused], so the requester can try again.
 */
class SendRequest(val refused: () -> Unit = {}, val send: (ComposerSubmission) -> Boolean)

/**
 * Collapsed this is a single-line capsule; once focused (or holding
 * text/attachments) it opens into runtime controls, the input on its own line,
 * attachment tiles, then Photos/Files/Paste and send/stop.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ChatComposer(
    isStreaming: Boolean,
    onSend: (ComposerSubmission) -> Boolean,
    canSubmit: Boolean = true,
    sendQueues: Boolean = false,
    /** A native runtime's turn is running. iOS folds this into `isStreaming`; here that stays the transport's stream. */
    runtimeTurnActive: Boolean = false,
    /** The running turn takes a message as it is, as iOS `sendsDuringTurn`: a native runtime that isn't queueing. */
    sendsDuringTurn: Boolean = false,
    /** The running turn takes messages mid-flight, as iOS `canSteer`. */
    canSteer: Boolean = false,
    recalledFiles: List<ComposerAttachment> = emptyList(),
    onRecalledFilesRestored: () -> Unit = {},
    draft: ai.nuphos.android.session.ComposerDrafts.Lease? = null,
    mentions: SessionMentionSource? = null,
    devices: DeviceMentionSource? = null,
    /** The agent's own commands, offered when `/` starts a word, as Desktop's `/` menu. */
    slashCommands: List<AgentCommand> = emptyList(),
    draftingEnabled: Boolean = true,
    rejectedSubmission: ComposerSubmission? = null,
    promptSuggestion: () -> String? = { null },
    onRejectedRestored: () -> Unit = {},
    /** A share sent here: taken in once, above any draft, as iOS does. */
    sharedSubmission: ComposerSubmission? = null,
    onSharedTaken: () -> Unit = {},
    onStop: (() -> Unit)? = null,
    /** A native runtime's turn isn't a stream here, but [onStop] still ends it. */
    stopsRuntimeTurn: Boolean = false,
    showControls: Boolean = false,
    taskComposer: Boolean = false,
    selection: CredentialSelection? = null,
    onSelectionChange: ((CredentialSelection) -> Unit)? = null,
    mode: PermissionMode? = null,
    onModeChange: ((PermissionMode) -> Unit)? = null,
    /** A Task under a Bot uses the Bot's credentials, computers and permission mode, so it offers none. */
    followsBot: Boolean = false,
    agent: RuntimeSelections.Selection? = null,
    agentEnabled: Boolean = true,
    modelSettings: ai.nuphos.android.session.ModelSettingsStore? = null,
    agentProvider: String? = null,
    agentLabel: String? = null,
    agentDescription: String? = null,
    agentQuota: ai.nuphos.android.data.RuntimeQuota? = null,
    onChooseAgent: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    /** Who the message goes to, e.g. "Message #release-planning" in a chat. */
    placeholder: String? = null,
    bottomPadding: Dp = 8.dp,
    /** Each change raises the keyboard, as choosing to reply does. */
    focusRequest: Int = 0,
    /** Each new nonzero value starts voice input once, as the system assist gesture asks for. */
    voiceRequest: Long = 0,
    autoFocus: Boolean = false,
    /**
     * Each new request hands what is in the composer to its own handler, through the same
     * checks as the send button, without needing [canSubmit]: a share moving to a Bot's chat (#5751).
     */
    sendRequest: SendRequest? = null,
    /** Starts a live voice call in this 1:1 Bot chat; with nothing typed, the send button becomes the call button (iOS `onStartCall`). */
    onStartCall: (() -> Unit)? = null,
    /** Why the call button is off (the Bot is offline), read as its hint; null when a call can start. */
    callDisabledReason: String? = null,
) {
    val store = LocalAgentStore.current
    val context = LocalContext.current
    val resources = androidx.compose.ui.platform.LocalResources.current
    val incomingShares = (context.applicationContext as ai.nuphos.android.NuphosApplication).incomingShares
    val scope = rememberCoroutineScope()
    val shareReady by incomingShares.ready.collectAsState()
    val shareRevision by incomingShares.revision.collectAsState()
    val storageError by incomingShares.persistenceError.collectAsState()
    // Reading the projection revision makes restored/committed text observable without any disk access.
    @Suppress("UNUSED_VARIABLE") val observedShareRevision = shareRevision
    val effectiveDraftingEnabled = draftingEnabled && shareReady && (draft == null || incomingShares.isBound(draft.key.accountId))
    // A turn is ahead of what is typed: one is running, or the send would wait in the queue.
    val turnAhead = effectiveDraftingEnabled && (isStreaming || runtimeTurnActive || sendQueues)
    val prompt = ComposerPrompt.current(turnAhead, sendsDuringTurn)
    var savingSend by remember { mutableStateOf(false) }
    val latestSendAllowed by rememberUpdatedState(effectiveDraftingEnabled && canSubmit)
    val latestDraftingEnabled by rememberUpdatedState(effectiveDraftingEnabled)
    val latestSendKey by rememberUpdatedState(draft?.key)
    val latestOnSend by rememberUpdatedState(onSend)
    var showSettings by remember { mutableStateOf(false) }
    var picking by remember(draft) { mutableStateOf(false) }
    var pickerError by remember(draft) { mutableStateOf<String?>(null) }
    var focused by remember { mutableStateOf(false) }
    var localText by remember(draft) { mutableStateOf("") }
    val fieldState = remember(draft, effectiveDraftingEnabled) {
        val initial = if (effectiveDraftingEnabled) draft?.let { incomingShares.text(it.key) ?: it.text } ?: localText else ""
        TextFieldState(initial, TextRange(initial.length))
    }
    val text = fieldState.text.toString()
    // Where the `/` menu was closed with Back; it stays closed until that `/` goes or the text is replaced.
    var slashDismissedAt by remember(draft) { mutableIntStateOf(-1) }
    fun updateText(value: String) {
        if (!effectiveDraftingEnabled || savingSend) return
        try { draft?.key?.let { incomingShares.writeText(it, value) } }
        catch (_: Exception) { pickerError = resources.getString(R.string.composer_draft_save_failed); return }
        fieldState.edit {
            replace(0, length, value)
            this.selection = TextRange(value.length)
        }
        slashDismissedAt = -1
        if (draft != null) draft.write(value) else localText = value
    }
    val externalText = if (effectiveDraftingEnabled) draft?.let { incomingShares.text(it.key) ?: it.text } ?: localText else ""
    LaunchedEffect(draft, externalText) {
        if (effectiveDraftingEnabled && draft != null && incomingShares.text(draft.key) != null) draft.write(externalText)
        if (externalText != fieldState.text.toString()) {
            fieldState.edit {
                replace(0, length, externalText)
                this.selection = TextRange(externalText.length)
            }
            slashDismissedAt = -1
        }
    }
    val fieldValue = TextFieldValue(text, fieldState.selection)
    var dismissedAt by remember(draft, mentions?.teamId) { mutableIntStateOf(-1) }
    // The `@Title`s picked into the draft, and the links they are sent as.
    val mentionLinks = remember(draft, mentions?.teamId) { mutableStateMapOf<String, String>() }
    // The people picked into the draft, in the order they were.
    val pickedPeople = remember(draft, mentions?.teamId) { mutableStateListOf<PersonMention>() }
    val mentionQuery = if (effectiveDraftingEnabled && focused && mentions != null) SessionMention.query(fieldValue) else null
    val activeMention = mentionQuery?.takeUnless { text.lastIndexOf('@') == dismissedAt }
    // What `@` offers is listed whenever the composer is focused, so every
    // `@` opens on it at once and typing only filters it (#3739).
    var listedSessions by remember(mentions) { mutableStateOf<List<ai.nuphos.android.model.AgentConversation>?>(null) }
    LaunchedEffect(mentions, focused) {
        val source = mentions?.takeIf { focused } ?: return@LaunchedEffect
        try {
            listedSessions = source.list()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A failed refresh keeps what was listed.
            listedSessions = listedSessions ?: emptyList()
        }
    }
    // On its own: a chat whose people cannot be read still offers its Bots.
    var listedPeople by remember(mentions) { mutableStateOf<List<ai.nuphos.android.model.TeamMember>?>(null) }
    LaunchedEffect(mentions, focused) {
        val source = mentions?.takeIf { focused } ?: return@LaunchedEffect
        try {
            listedPeople = source.people()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A failed refresh keeps who was listed.
            listedPeople = listedPeople ?: emptyList()
        }
    }
    // As on desktop, people and Bots show together once both are read, so no row moves under a finger.
    val mentionsListed = listedPeople != null && listedSessions != null
    val mentionPeople = if (activeMention == null || !mentionsListed) emptyList() else SessionMention.people(listedPeople.orEmpty(), activeMention)
    val mentionRows = if (activeMention == null || mentions == null || !mentionsListed) emptyList()
    else SessionMention.results(listedSessions.orEmpty(), mentions, activeMention)
    var listedDevices by remember(devices, mentions?.teamId) { mutableStateOf<List<ai.nuphos.android.model.CredentialCatalog.Item>?>(null) }
    var devicePickFailed by remember(activeMention, draft, devices) { mutableStateOf(false) }
    LaunchedEffect(devices, mentions?.teamId, focused) {
        if (!focused || devices == null || devices.teamId != mentions?.teamId) return@LaunchedEffect
        try {
            listedDevices = devices.load()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // A failed refresh keeps what was listed.
        }
    }
    val deviceRows = listedDevices.orEmpty()
    // The `/` menu: the agent's commands matching what follows a `/` at the caret.
    val slashQuery = if (effectiveDraftingEnabled && focused && slashCommands.isNotEmpty()) SlashCommands.query(fieldValue) else null
    val activeSlash = slashQuery?.takeUnless { text.lastIndexOf('/') == slashDismissedAt || activeMention != null }
    val slashRows = activeSlash?.let { SlashCommands.matches(slashCommands, it) }.orEmpty()
    val attachments = remember(draft, effectiveDraftingEnabled) {
        mutableStateListOf<ComposerAttachment>().apply { if (effectiveDraftingEnabled) draft?.key?.let { addAll(incomingShares.attachments(it)) } }
    }
    var attachmentJob by remember(draft) { mutableStateOf<Job?>(null) }
    DisposableEffect(draft, attachments) {
        onDispose {
            attachmentJob?.cancel()
            // Successful Send clears this list after ownership moves to the session.
            val abandoned = attachments.toList()
            attachments.clear()
            incomingShares.releaseLater(abandoned)
        }
    }
    var menu by remember { mutableStateOf(false) }
    var showAgentUsage by remember { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current
    val fieldFocus = remember { FocusRequester() }
    // Only a new request focuses: a chat reopened after a reply starts with a nonzero one.
    val firstFocusRequest = remember { focusRequest }
    var initiallyFocused by remember { mutableStateOf(false) }
    LaunchedEffect(autoFocus, effectiveDraftingEnabled) {
        if (autoFocus && effectiveDraftingEnabled && !initiallyFocused) {
            androidx.compose.runtime.withFrameNanos { }
            runCatching { fieldFocus.requestFocus() }
            initiallyFocused = true
        }
    }
    // Not attached while dictating; then there is nothing to focus.
    LaunchedEffect(focusRequest) { if (focusRequest != firstFocusRequest) runCatching { fieldFocus.requestFocus() } }
    val keyboard = LocalSoftwareKeyboardController.current
    val haptics = LocalHapticFeedback.current
    val injectedVoice = LocalVoiceServices.current
    val voiceServices = remember(context, injectedVoice) { injectedVoice ?: deviceVoiceServices(context) }
    val latestText by rememberUpdatedState(text)
    val latestWrite by rememberUpdatedState<(String) -> Boolean> { words ->
        if (!effectiveDraftingEnabled || savingSend) false else {
            val appended = appendDictation(latestText, words)
            updateText(appended)
            fieldState.text.toString() == appended
        }
    }
    val voiceAuth = ai.nuphos.android.ui.LocalAuthSession.current
    val voiceToken = voiceAuth.token.orEmpty()
    val voiceAccount = voiceAuth.user?.id
    val voiceTeam = draft?.key?.teamId ?: store.selectedTeam?.id
    val voiceConsentRevision = ai.nuphos.android.session.AiAccess.revision
    val latestVoiceAllowed by rememberUpdatedState(effectiveDraftingEnabled)
    val voice = remember(draft, voiceServices, voiceToken, voiceAccount, voiceTeam,
        voiceAuth.generation, store.workspaceRevision, voiceConsentRevision) {
        val authGeneration = voiceAuth.generation
        val workspaceRevision = store.workspaceRevision
        fun current() = latestVoiceAllowed && voiceToken.isNotBlank() && voiceAccount != null && voiceTeam != null &&
            voiceAuth.token == voiceToken && voiceAuth.generation == authGeneration && voiceAuth.user?.id == voiceAccount &&
            store.workspaceRevision == workspaceRevision && store.selectedTeam?.id == voiceTeam &&
            ai.nuphos.android.session.AiAccess.allows(voiceToken) &&
            (draft == null || draft.key.accountId == voiceAccount)
        val access = ai.nuphos.android.voice.VoiceAccess(voiceToken, voiceTeam.orEmpty(), ::current,
            unauthorized = { if (current()) voiceAuth.signOut(ai.nuphos.android.data.NuphosApi.Failure.Unauthorized.message) })
        VoiceInput(voiceServices, scope, access) { latestWrite(it) }
    }
    var voiceSendRequested by remember(draft, voice) { mutableStateOf(false) }
    var permissionTarget by remember { mutableStateOf<VoiceInput?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionTarget?.permissionResult(granted)
        permissionTarget = null
    }
    fun recordVoice() {
        try {
            voice.awaitingPermission()
            if (voiceServices.microphonePermissionGranted()) voice.permissionResult(true)
            else if (permissionTarget == null) { permissionTarget = voice; permission.launch(Manifest.permission.RECORD_AUDIO) }
            else voice.cancel()
        } catch (_: Exception) { voice.cancel(); voice.error = resources.getString(R.string.composer_voice_start_failed) }
    }
    fun startVoice() {
        if (voice.active || !effectiveDraftingEnabled || picking) return
        if (!voice.available) { voice.error = resources.getString(R.string.composer_voice_unavailable); return }
        focusManager.clearFocus()
        keyboard?.hide()
        voice.checkAccess(::recordVoice)
    }
    var answeredVoiceRequest by remember { mutableStateOf(0L) }
    LaunchedEffect(voiceRequest, effectiveDraftingEnabled) {
        if (voiceRequest != 0L && voiceRequest != answeredVoiceRequest && effectiveDraftingEnabled) {
            answeredVoiceRequest = voiceRequest
            startVoice()
        }
    }
    val voiceView = androidx.compose.ui.platform.LocalView.current
    DisposableEffect(voice.phase == VoiceInput.Phase.Recording, voiceView) {
        val previous = voiceView.keepScreenOn
        if (voice.phase == VoiceInput.Phase.Recording) voiceView.keepScreenOn = true
        onDispose { voiceView.keepScreenOn = previous }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(voice, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) { voice.cancel() }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); voice.cancel() }
    }
    LaunchedEffect(effectiveDraftingEnabled) { if (!effectiveDraftingEnabled) attachmentJob?.cancel() }
    LaunchedEffect(effectiveDraftingEnabled) { if (!effectiveDraftingEnabled) voice.cancel() }
    BackHandler(enabled = voice.active) { voice.cancel() }
    voice.error?.let { message ->
        NuphosAlertDialog(onDismissRequest = { voice.error = null }, title = { Text(stringResource(R.string.composer_voice_failed)) },
            text = { Column {
                Text(message)
                voice.pendingText?.let { words -> androidx.compose.foundation.text.selection.SelectionContainer { Text(words) } }
            } },
            confirmButton = {
                if (voice.pendingText != null) NuphosDialogButton(onClick = voice::retryText) { Text(stringResource(R.string.composer_add_to_draft)) }
                else NuphosDialogButton(onClick = { voice.error = null }) { Text(stringResource(R.string.composer_ok)) }
            },
            dismissButton = if (voice.pendingText != null) ({ NuphosDialogButton(onClick = voice::discardText) { Text(stringResource(R.string.composer_discard_transcript)) } }) else null)
    }
    val hasText = text.isNotBlank()
    val hasPayload = hasText || attachments.isNotEmpty()
    val expanded = (focused || hasPayload)
    LaunchedEffect(rejectedSubmission, effectiveDraftingEnabled, savingSend) {
        val rejected = rejectedSubmission ?: return@LaunchedEffect
        if (savingSend || !effectiveDraftingEnabled) return@LaunchedEffect
        // The unsent message goes above anything already typed, as on iOS.
        val merged = listOf(rejected.text, text).filter { it.isNotEmpty() }.joinToString("\n\n")
        updateText(merged)
        // A draft that could not be saved keeps the message where it is.
        if (fieldState.text.toString() != merged) return@LaunchedEffect
        attachments.addAll(0, rejected.attachments)
        pickedPeople.addAll(0, rejected.mentions)
        onRejectedRestored()
    }

    LaunchedEffect(sharedSubmission, effectiveDraftingEnabled, savingSend) {
        val shared = sharedSubmission ?: return@LaunchedEffect
        if (savingSend || !effectiveDraftingEnabled) return@LaunchedEffect
        val merged = listOf(shared.text, text).filter { it.isNotEmpty() }.joinToString("\n\n")
        updateText(merged)
        // A draft that could not be saved keeps the share where it is.
        if (fieldState.text.toString() != merged) return@LaunchedEffect
        attachments.addAll(0, shared.attachments)
        onSharedTaken()
    }

    LaunchedEffect(recalledFiles, effectiveDraftingEnabled, savingSend, attachments.size) {
        if (effectiveDraftingEnabled && !savingSend && recalledFiles.isNotEmpty()) {
            try {
                val missing = recalledFiles.filter { file -> attachments.none { it.id == file.id } }
                AttachmentTransfers().retain(attachments.toList() + missing)
                attachments.addAll(missing)
                onRecalledFilesRestored()
            } catch (error: Exception) {
                pickerError = resources.getString(R.string.composer_recalled_files_failed)
            }
        }
    }

    // Picker results and suspended reads belong to the exact draft/access scope that started them.
    val selectionScope = remember(draft, effectiveDraftingEnabled, voiceAuth.generation, voiceAuth.user?.id,
        store.workspaceRevision, store.selectedTeam?.id, ai.nuphos.android.session.AiAccess.revision) { Any() }
    val latestSelectionScope by rememberUpdatedState(selectionScope)
    val latestDraftingAllowed by rememberUpdatedState(effectiveDraftingEnabled && !savingSend)
    var pickerTarget by remember { mutableStateOf<Any?>(null) }
    fun loadSelection(uris: List<Uri>, images: Boolean, permissionOwner: Any? = null) {
        if (!effectiveDraftingEnabled || savingSend || voice.active) return
        if (picking) { pickerError = resources.getString(R.string.composer_files_still_loading); return }
        if (uris.isEmpty()) return
        picking = true
        pickerError = null
        val existing = attachments.toList()
        attachmentJob = scope.launch {
            var loaded: List<ComposerAttachment> = emptyList()
            try {
                require(existing.size + uris.size <= AttachmentTransfers.MAX_FILES) { resources.getString(R.string.composer_max_files) }
                withContext(Dispatchers.IO) {
                    val work = currentCoroutineContext()
                    val inputs = uris.map { selectionInput(context, it, images) }
                    loaded = AttachmentRetention(File(context.filesDir, "chat-attachments")).retain(
                        existing, inputs, check = { work.ensureActive() }, prepareImage = ::loadImage,
                    )
                }
                check(latestSelectionScope === selectionScope && latestDraftingAllowed) {
                    resources.getString(R.string.composer_draft_changed_reading)
                }
                AttachmentTransfers().retain(attachments.toList() + loaded)
                attachments.addAll(loaded)
            } catch (e: Exception) {
                loaded.forEach { it.releaseOwnedCopy() }
                if (e is CancellationException) throw e
                pickerError = e.message ?: resources.getString(R.string.composer_read_files_failed)
            } finally {
                java.lang.ref.Reference.reachabilityFence(permissionOwner)
                picking = false
            }
        }
    }
    fun pickerResult(uris: List<Uri>, images: Boolean) {
        val target = pickerTarget
        pickerTarget = null
        if (uris.isEmpty()) return
        if (target !== selectionScope || !effectiveDraftingEnabled || savingSend || voice.active) {
            pickerError = resources.getString(R.string.composer_draft_changed_choosing)
            return
        }
        loadSelection(uris, images)
    }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(PhotoLimit)) { pickerResult(it, true) }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.GetMultipleContents()) { pickerResult(it, false) }

    val receiveContent = ReceiveContentListener { content ->
        if (!effectiveDraftingEnabled || voice.active) content else {
            val uris = mutableListOf<Uri>()
            val remaining = content.consume { item ->
                val uri = item.uri
                if (uri?.scheme == "content") {
                    uris += uri
                    true
                } else false
            }
            if (uris.isNotEmpty()) loadSelection(uris, false, content)
            remaining
        }
    }

    val incomingShare by incomingShares.state.collectAsState()
    LaunchedEffect(incomingShare, draft, effectiveDraftingEnabled, store.selectedTeam?.id, savingSend) {
        val shared = incomingShare ?: return@LaunchedEffect
        val lease = draft ?: return@LaunchedEffect
        if (savingSend || !effectiveDraftingEnabled || store.selectedTeam?.id != lease.key.teamId || shared.destination != lease.key || shared.loading || shared.error != null) return@LaunchedEffect
        var staged = emptyList<ComposerAttachment>()
        val before = attachments.toList()
        try {
            require(before.size + shared.attachments.size <= AttachmentTransfers.MAX_FILES)
            if (before.isNotEmpty() || shared.attachments.isNotEmpty()) AttachmentTransfers().retain(before + shared.attachments)
            withContext(Dispatchers.IO) {
                val work = currentCoroutineContext()
                staged = incomingShares.prepare(before + shared.attachments) { work.ensureActive() }
            }
            withContext(Dispatchers.Main.immediate) {
                if (!effectiveDraftingEnabled || store.selectedTeam?.id != lease.key.teamId || incomingShares.state.value?.id != shared.id ||
                    attachments.map { it.id } != before.map { it.id }) throw CancellationException("Draft changed")
                val merged = listOf(fieldState.text.toString(), shared.text).filter { it.isNotEmpty() }.joinToString("\n\n")
                // Durable transaction consumes the share and publishes text+files together before any preference update.
                val receivingJob = currentCoroutineContext()
                if (!incomingShares.consumed(shared.id, lease.key, merged, staged) {
                        // Publish the IO-committed projection and update this composer before clearing the pending-share flow.
                        if (receivingJob.isActive && effectiveDraftingEnabled && store.selectedTeam?.id == lease.key.teamId &&
                            attachments.map { it.id } == before.map { it.id } && lease.write(merged)) {
                            fieldState.edit { replace(0, length, merged); this.selection = TextRange(merged.length) }
                            slashDismissedAt = -1
                            attachments.clear()
                            attachments.addAll(staged)
                            incomingShares.releaseLater(before.filter { old -> staged.none { it === old } })
                        }
                    }) throw CancellationException("Share changed")
            }
        } catch (failure: Exception) {
            withContext(kotlinx.coroutines.NonCancellable + Dispatchers.Main.immediate) {
                // Queue cleanup after any already-enqueued consumption/deletion, so cancellation cannot unlink an in-flight commit.
                incomingShares.releaseUnowned(staged.filter { file -> before.none { it === file } && shared.attachments.none { it === file } })
                if (failure !is CancellationException)
                    incomingShares.failed(shared.id, resources.getString(R.string.composer_share_save_failed), retryable = true)
            }
            if (failure is CancellationException) throw failure
        }
    }

    val resolvedSelection = selection ?: store.credentialSelection
    val resolvedMode = mode ?: store.permissionMode

    fun send(request: SendRequest? = null) {
        if (!hasPayload || (request == null && !canSubmit) || !effectiveDraftingEnabled || picking || savingSend || incomingShare != null || voice.active) {
            request?.refused()
            return
        }
        val key = draft?.key
        val submittedText = text
        val submittedFiles = attachments.toList()
        savingSend = true
        scope.launch {
            var accepted = false
            try {
                key?.let { incomingShares.checkWritable(it) }
                if (!(if (request == null) latestSendAllowed else latestDraftingEnabled) || latestSendKey != key || incomingShares.state.value != null ||
                    (key != null && (!incomingShares.isBound(key.accountId) || store.selectedTeam?.id != key.teamId)) ||
                    fieldState.text.toString() != submittedText || attachments.map { it.id } != submittedFiles.map { it.id }) return@launch
                val submission = ComposerSubmission(SessionMention.expand(submittedText, mentionLinks, pickedPeople).trim(), submittedFiles,
                    SessionMention.mentioned(submittedText, pickedPeople, mentionLinks))
                accepted = request?.send?.invoke(submission) ?: latestOnSend(submission)
                if (accepted) {
                    if (key != null) incomingShares.sent(key, submittedFiles) else incomingShares.handoff(submittedFiles)
                }
            } catch (failure: Exception) {
                if (failure is CancellationException) throw failure
                pickerError = if (accepted) resources.getString(R.string.composer_sent_cleanup_failed)
                    else resources.getString(R.string.composer_drafts_update_failed)
            } finally {
                if (accepted) {
                    haptics.performHapticFeedback(HapticFeedbackType.ContextClick)
                    if (draft != null) draft.submitted(true, submittedText) else localText = ""
                    mentionLinks.clear()
                    pickedPeople.clear()
                    // The sent message took the `/`, even when the draft sync already emptied the field.
                    slashDismissedAt = -1
                    if (fieldState.text.toString() == submittedText) fieldState.edit { replace(0, length, "") }
                    attachments.removeAll { file -> submittedFiles.any { it.id == file.id } }
                } else request?.refused()
                savingSend = false
            }
        }
    }

    LaunchedEffect(voice, voiceSendRequested) {
        if (voiceSendRequested) {
            voiceSendRequested = false
            send() // Read the recomposed transcript and recheck the normal send guards.
        }
    }

    // Once a share has landed and nothing else is in progress; a request is handled once.
    var handledRequest by remember { mutableStateOf<SendRequest?>(null) }
    LaunchedEffect(sendRequest, incomingShare, savingSend, picking, voice.active, effectiveDraftingEnabled) {
        val request = sendRequest ?: return@LaunchedEffect
        if (request === handledRequest || incomingShare != null || savingSend || picking || voice.active || !effectiveDraftingEnabled) return@LaunchedEffect
        handledRequest = request
        // Nothing to hand over: the destination opens with an empty composer.
        if (hasPayload) send(request) else if (!request.send(ComposerSubmission("", emptyList()))) request.refused()
    }

    BackHandler(enabled = activeMention != null) {
        dismissedAt = text.lastIndexOf('@')
    }
    BackHandler(enabled = slashRows.isNotEmpty()) {
        slashDismissedAt = text.lastIndexOf('/')
    }

    val colors = MaterialTheme.colorScheme
    // iOS sets the field in `.body` (17) and its placeholder on one line (ChatComposerBar.swift:268-305).
    val fieldStyle = IosText.body.copy(color = colors.onSurface)

    var promptScopeActive by remember(selectionScope) { mutableStateOf(false) }
    DisposableEffect(selectionScope) {
        promptScopeActive = true
        onDispose { promptScopeActive = false }
    }
    val promptOwnerGeneration = voiceAuth.generation
    val promptWorkspaceRevision = store.workspaceRevision
    fun ownsPromptDraft() = promptScopeActive && latestSelectionScope === selectionScope &&
        voiceAuth.generation == promptOwnerGeneration && voiceAuth.token == voiceToken &&
        voiceAuth.user?.id == voiceAccount && voiceAccount != null && voiceTeam != null &&
        store.workspaceRevision == promptWorkspaceRevision && store.selectedTeam?.id == voiceTeam &&
        ai.nuphos.android.session.AiAccess.revision == voiceConsentRevision &&
        ai.nuphos.android.session.AiAccess.allows(voiceToken) &&
        (draft == null || draft.key.accountId == voiceAccount)
    fun canFillPrompt() = effectiveDraftingEnabled && latestSendAllowed && !isStreaming &&
        fieldState.text.isEmpty() && attachments.isEmpty() && recalledFiles.isEmpty() &&
        !savingSend && !picking && !voice.active && voice.pendingText == null && voice.error == null &&
        rejectedSubmission == null && storageError == null && pickerError == null && ownsPromptDraft()
    val suggestion = promptSuggestion()?.takeIf {
        it.isNotBlank() && it.length <= ai.nuphos.android.data.IncomingShareIntents.MAX_TEXT && canFillPrompt()
    }
    val suggestedNextLabel = stringResource(R.string.composer_suggested_next)
    // What the corner does with a draft; Stop keeps its own button beside it, as on iOS.
    val sendAction = ComposerAction.current(isStreaming = turnAhead, hasPayload = hasPayload,
        canSteer = canSteer && canSubmit, sendsDuringTurn = sendsDuringTurn, canStop = false)
    val fieldLabel = if (prompt == ComposerPrompt.Ask) placeholder ?: stringResource(prompt.label) else stringResource(prompt.label)
    val muted = LocalMuted.current
    val showExpandedChrome = expanded && (!taskComposer || !voice.active)
    Column(modifier.fillMaxWidth().imePadding().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = bottomPadding),
        verticalArrangement = Arrangement.spacedBy(if (taskComposer) 6.dp else 8.dp)) {
    if (suggestion != null) {
        // iOS `SuggestionChip` (ConversationView.swift:1245-1269): start-aligned pill, sunken fill, 12x7 padding.
        Surface(
            onClick = {
                // Check the live session and ownership again; tapping a stale chip never submits anything.
                if (canFillPrompt() && promptSuggestion() == suggestion) {
                    try { updateText(suggestion) }
                    catch (_: Exception) { pickerError = resources.getString(R.string.composer_draft_save_failed) }
                }
            },
            shape = CircleShape,
            color = colors.surfaceContainerHigh,
            modifier = Modifier
                .testTag("composer-suggestion-chip")
                .semantics { contentDescription = suggestedNextLabel },
        ) {
            Row(
                Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    painterResource(R.drawable.composer_lucide_sparkles),
                    contentDescription = null,
                    modifier = Modifier.size(12.dp),
                    tint = colors.secondary,
                )
                Text(
                    suggestion,
                    style = IosText.footnote,
                    color = colors.secondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
    // iOS `ChatComposerBar` (ChatComposerBar.swift:158-168): one 24pt glass card floating over the transcript, in every
    // composer. Drawn as the bar's title capsule is: the raised surface, a 1dp ring of the label colour at 8% and a soft
    // drop shadow, with no tonal tint, so it reads as a single capsule rather than a grey band around a field.
    val composerShape = RoundedCornerShape(24.dp)
    Surface(
        modifier = Modifier.fillMaxWidth().testTag("chat-composer-surface")
            .shadow(3.dp, composerShape, ambientColor = Color.Black.copy(alpha = 0.03f), spotColor = Color.Black.copy(alpha = 0.05f))
            // A pull down puts the keyboard away, as on iOS (ChatComposerBar.swift:244-249).
            .pullDownToDismiss(enabled = focused, keepsDragsOnField = hasText) { focusManager.clearFocus(); keyboard?.hide() },
        shape = composerShape,
        color = IosColor.raised,
        border = BorderStroke(1.dp, colors.primary.copy(alpha = 0.08f)),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                // iOS `.padding(.top, expanded ? 12 : 0)` in every composer (ChatComposerBar.swift:161): with the field's
                // 4dp that puts the text 16dp below the card's top, as far as it sits from the leading edge.
                .padding(top = if (showExpandedChrome) 12.dp else 0.dp),
            verticalArrangement = Arrangement.spacedBy(if (showExpandedChrome || !taskComposer) 8.dp else 0.dp),
        ) {
            if (showControls) {
                AnimatedVisibility(
                    visible = showExpandedChrome,
                    enter = fadeIn() + expandVertically(),
                    exit = fadeOut() + shrinkVertically(),
                ) {
                    // iOS `ComposerControls` (#7494): one chip for runtime and model; its popover holds Runtime,
                    // Model with Effort and Fast, then Permissions, Credentials and Computers when not under a Bot.
                    Row(
                        Modifier
                            .padding(horizontal = 12.dp)
                            .testTag("composer-controls-row"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val hasRuntime = onChooseAgent != null || agentLabel != null
                        val hasModel = modelSettings != null && modelSettings.config?.status != "unsupported"
                        if (hasRuntime || hasModel || !followsBot) {
                            val runtimeTitle = agentRuntimeLabel(agent, agentLabel)
                            val modelTitle = modelSettings?.config?.modelTitle ?: stringResource(R.string.composer_model)
                            // iOS `ComposerControls.summary`: the runtime, and the model once there is one.
                            val summary = when {
                                hasRuntime && hasModel -> "$runtimeTitle · $modelTitle"
                                hasRuntime -> runtimeTitle
                                hasModel -> modelTitle
                                else -> stringResource(R.string.composer_settings)
                            }
                            // The popover closes before the sheet of a row opens.
                            fun open(action: () -> Unit) { showSettings = false; action() }
                            Box {
                                ComposerSettingsChip(
                                    selection = agent,
                                    summary = summary,
                                    onClick = { showSettings = true },
                                    provider = agentProvider,
                                )
                                if (showSettings) ComposerSettingsSheet(
                                    onDismiss = { showSettings = false },
                                    page = { settingsPage, back ->
                                        when (settingsPage) {
                                            ComposerSettingsPage.Model -> if (modelSettings != null) ModelSettingsSheet(modelSettings, onDismiss = { showSettings = false }, embedded = true, onBack = back)
                                            ComposerSettingsPage.Credentials -> if (store != null) CredentialPickerSheet(
                                                selection = resolvedSelection,
                                                onSelectionChange = { onSelectionChange?.invoke(it) ?: store.updateCredentialSelection(it) },
                                                onDismiss = { showSettings = false },
                                                embedded = true, onBack = back,
                                            )
                                            ComposerSettingsPage.Computers -> if (store != null) {
                                                var pending by remember(draft, store.workspaceRevision, resolvedSelection) { mutableStateOf(resolvedSelection) }
                                                CredentialPickerSheet(
                                                    selection = pending,
                                                    onSelectionChange = { pending = it },
                                                    onDismiss = { showSettings = false },
                                                    computersOnly = true,
                                                    onConfirm = {
                                                        if (effectiveDraftingEnabled && showControls) onSelectionChange?.invoke(pending) ?: store.updateCredentialSelection(pending)
                                                        showSettings = false
                                                    },
                                                    embedded = true, onBack = back,
                                                )
                                            }
                                        }
                                    },
                                    rows = { push ->
                                    if (hasRuntime) {
                                        NuphosPopoverRow(
                                            title = stringResource(R.string.agent_runtime),
                                            value = runtimeTitle,
                                            onClick = ai.nuphos.android.ui.components.rememberAnimatedDismiss { open(onChooseAgent ?: { showAgentUsage = true }) },
                                            enabled = agentEnabled,
                                            contentDescription = agentDescription,
                                            modifier = Modifier.testTag("composer-setting-runtime"),
                                        )
                                    }
                                    if (hasModel) {
                                        NuphosPopoverRow(
                                            title = stringResource(R.string.composer_model),
                                            value = modelTitle,
                                            onClick = { push(ComposerSettingsPage.Model) },
                                            modifier = Modifier.testTag("composer-setting-model"),
                                            // An in-place change that failed or waits shows here; the sheet retries or cancels it.
                                            detail = pendingModelSettingsNotice(modelSettings) ?: modelSettings.error,
                                            detailColor = if (modelSettings.error != null) MaterialTheme.colorScheme.error else Color.Unspecified,
                                        )
                                        // Effort and fast: the choices the runtime reports, set in place.
                                        modelSettings.config?.options.orEmpty().filter { it.kind != "model" }.forEach { option ->
                                            NuphosPopoverPickerRow(
                                                title = option.name,
                                                choices = option.visibleChoices.map { it.value to it.name },
                                                selected = modelSettings.pending[option.id] ?: option.currentValue,
                                                onSelect = { value -> scope.launch { modelSettings.select(option.id, value) } },
                                                enabled = modelSettings.canEdit,
                                                modifier = Modifier.testTag("composer-setting-${option.kind}"),
                                            )
                                        }
                                    }
                                    if (!followsBot) {
                                        val credentialCount = resolvedSelection.count(devices = false)
                                        val computerCount = resolvedSelection.count(devices = true)
                                        NuphosPopoverPickerRow(
                                            title = stringResource(R.string.composer_permissions),
                                            choices = PermissionMode.entries.map { it.raw to it.title },
                                            selected = resolvedMode.raw,
                                            onSelect = { raw ->
                                                val picked = PermissionMode.entries.first { it.raw == raw }
                                                onModeChange?.invoke(picked) ?: store.updatePermissionMode(picked)
                                            },
                                            modifier = Modifier.testTag("composer-setting-permissions"),
                                        )
                                        NuphosPopoverRow(
                                            title = stringResource(R.string.composer_credentials),
                                            value = if (resolvedSelection.allCredentials) stringResource(R.string.composer_all_credentials)
                                                else if (credentialCount == 0) stringResource(R.string.composer_none)
                                                else credentialCount.toString(),
                                            onClick = { push(ComposerSettingsPage.Credentials) },
                                            modifier = Modifier.testTag("composer-setting-credentials"),
                                        )
                                        NuphosPopoverRow(
                                            title = stringResource(R.string.composer_computers),
                                            value = if (resolvedSelection.allDevices) stringResource(R.string.composer_all_computers)
                                                else if (computerCount == 0) stringResource(R.string.composer_none)
                                                else computerCount.toString(),
                                            onClick = { push(ComposerSettingsPage.Computers) },
                                            modifier = Modifier.testTag("composer-setting-computers"),
                                        )
                                    }
                                })
                            }
                        }
                    }
                }
            }

            // As on iOS (ChatComposerBar.swift:107-110, 341-375): below controls, a chat's people, matching computers, then Bots and Tasks.
            val showMentions = !taskComposer || !voice.active
            val mentionComputers = if (showMentions && activeMention != null && devices != null && mentions != null && devices.teamId == mentions.teamId)
                DeviceMention.results(deviceRows, activeMention, resolvedSelection).take(3) else emptyList()
            if (showMentions && activeMention != null && mentions != null && (mentionPeople.isNotEmpty() || mentionComputers.isNotEmpty() || mentionRows.isNotEmpty())) {
                Column(Modifier.fillMaxWidth().heightIn(max = 240.dp).verticalScroll(rememberScrollState()).testTag("composer-mentions")) {
                    mentionPeople.forEach { person ->
                        val called = SessionMention.personName(person)
                        // The email tells two people with one name apart.
                        MentionRow(called, detail = person.email.takeIf { it != called }, longDetail = true, onClick = {
                            if (SessionMention.query(fieldValue) == activeMention && effectiveDraftingEnabled) {
                                mentionLinks.remove("@$called")
                                pickedPeople += PersonMention(person.id, called)
                                updateText(SessionMention.insert(text, "@$called"))
                            }
                        }) { Box(Modifier.clearAndSetSemantics {}) { NuphosAvatar(person.asUser(), 20.dp) } }
                    }
                    mentionComputers.forEach { device ->
                        // Two computers with one name keep the short id that tells them apart; an offline one stays
                        // listed but cannot be picked, as before.
                        MentionRow(device.label, enabled = !device.unavailable, detail = DeviceMention.identity(device, deviceRows), onClick = {
                            if (SessionMention.query(fieldValue) == activeMention && effectiveDraftingEnabled) {
                                // Do not insert text on rejected selection; never interpret typed @text as IAM.
                                if (devices!!.pick(device)) updateText(SessionMention.insert(text, "@" + device.label))
                                else devicePickFailed = true
                            }
                        }) {
                            val icon = if (taskComposer) painterResource(R.drawable.bot_access_laptop) else rememberVectorPainter(Icons.Outlined.Computer)
                            Icon(icon, null, Modifier.size(13.dp), tint = if (taskComposer) muted else colors.onSurfaceVariant)
                        }
                    }
                    mentionRows.forEach { row ->
                        MentionRow(row.displayTitle, detail = row.agentRuntime?.let(ai.nuphos.android.model.RuntimeIdentity::name), onClick = {
                            // Recheck the current draft; never insert a result from a replaced query.
                            if (SessionMention.query(fieldValue) == activeMention && effectiveDraftingEnabled) {
                                val name = "@" + row.displayTitle
                                // A chat's own agent is sent as its name, kept here so `@Ann Lee` is not read as a person called Ann.
                                mentionLinks[name] = SessionMention.pickedLink(mentions, row.sessionId) ?: name
                                pickedPeople.removeAll { "@" + it.name == name }
                                updateText(SessionMention.insert(text, name))
                            }
                        }) { AgentAvatar(row.sessionId, row.agentRuntime, 20.dp) }
                    }
                }
            }
            if (slashRows.isNotEmpty()) {
                Column(Modifier.fillMaxWidth().heightIn(max = 240.dp).verticalScroll(rememberScrollState()).testTag("composer-slash")) {
                    slashRows.forEach { command ->
                        SlashRow(command) {
                            // Recheck the current draft; never write a command over a replaced query.
                            if (SlashCommands.query(fieldValue) == activeSlash && effectiveDraftingEnabled) updateText(SlashCommands.insert(text, command))
                        }
                    }
                }
            }
            if (devicePickFailed) Text(stringResource(R.string.composer_computer_pick_failed), style = IosText.footnote,
                color = colors.error, modifier = Modifier.padding(horizontal = 16.dp))
            if (picking) Text(stringResource(R.string.composer_reading_files), modifier = Modifier.padding(horizontal = 12.dp))
            (pickerError ?: storageError)?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(horizontal = 12.dp)) }

            // One text field, always in the same place: moving it between
            // expanded/collapsed branches recreates it and drops focus.
            Row(
                Modifier.padding(
                    start = if (taskComposer && voice.active) 6.dp else if (expanded) 16.dp else 18.dp,
                    end = if (taskComposer && voice.active) 6.dp else if (expanded) 16.dp else 6.dp,
                    top = if (showExpandedChrome) 0.dp else 4.dp,
                    bottom = if (showExpandedChrome) 0.dp else 4.dp,
                ),
                // iOS `HStack(spacing: 8)` between the field, the microphone and send (ChatComposerBar.swift:118).
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                if (voice.active) VoiceRecordingBar(voice, taskComposer = taskComposer, canSend = canSubmit && effectiveDraftingEnabled && !savingSend && !picking, onSendReady = { voiceSendRequested = true }) else BasicTextField(
                    state = fieldState,
                    inputTransformation = InputTransformation {
                        if (!effectiveDraftingEnabled || savingSend) revertAllChanges()
                        else {
                            val value = asCharSequence().toString()
                            if (SessionMention.query(value) == null) dismissedAt = -1
                            if (SlashCommands.query(value) == null) slashDismissedAt = -1
                            try {
                                draft?.key?.let { incomingShares.writeText(it, value) }
                                if (draft != null) draft.write(value) else localText = value
                            } catch (_: Exception) {
                                revertAllChanges()
                                pickerError = resources.getString(R.string.composer_draft_save_failed)
                            }
                        }
                    },
                    enabled = effectiveDraftingEnabled && !savingSend,
                    modifier = Modifier
                        .weight(1f)
                        .contentReceiver(receiveContent)
                        .then(if (expanded) Modifier.heightIn(max = 192.dp) else Modifier)
                        .padding(vertical = if (expanded) 4.dp else 8.dp)
                        .focusRequester(fieldFocus)
                        // A hardware Return sends and Shift-Return breaks the line, as on iOS (ComposerReturn.swift:13-15);
                        // the on-screen keyboard keeps its own Return.
                        .onPreviewKeyEvent { event ->
                            val hardware = event.nativeKeyEvent.device?.isVirtual == false
                            if (!composerReturnSends(event.key, event.isShiftPressed, hardware, fieldState.composition != null)) false
                            else {
                                // A held Return sends once, not once per key repeat.
                                if (event.type == KeyEventType.KeyDown && event.nativeKeyEvent.repeatCount == 0) send()
                                true
                            }
                        }
                        .onFocusChanged { state ->
                            focused = state.isFocused
                        }
                        .semantics {
                            contentDescription = fieldLabel
                        },
                    textStyle = fieldStyle,
                    // A command the agent knows, opening the message, reads as one token, as the menu wrote it.
                    outputTransformation = OutputTransformation {
                        SlashCommands.leading(asCharSequence().toString(), slashCommands)?.let { range ->
                            addStyle(SpanStyle(fontFamily = FontFamily.Monospace, color = colors.primary, background = colors.primary.copy(alpha = 0.12f)),
                                range.first, range.last + 1)
                        }
                    },
                    cursorBrush = SolidColor(colors.primary),
                    // Keep the scroll orientation stable when focus or payload changes.
                    lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = if (expanded) 8 else 1),
                    keyboardOptions = KeyboardOptions(
                        capitalization = KeyboardCapitalization.Sentences,
                        imeAction = if (expanded) ImeAction.Default else ImeAction.Send,
                    ),
                    onKeyboardAction = KeyboardActionHandler { send() },
                    decorator = { inner ->
                        Box(contentAlignment = Alignment.CenterStart) {
                            if (text.isEmpty()) {
                                Text(
                                    if (prompt == ComposerPrompt.Ask) placeholder ?: stringResource(prompt.hint) else stringResource(prompt.hint),
                                    style = IosText.body,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    color = muted,
                                )
                            }
                            inner()
                        }
                    },
                )
                if (!expanded && !voice.active) {
                    VoiceMic(taskComposer = taskComposer, enabled = effectiveDraftingEnabled && !picking && !voice.active, onClick = ::startVoice)
                    TrailingButton(taskComposer = taskComposer, isStreaming = isStreaming || (stopsRuntimeTurn && onStop != null), hasPayload = hasPayload && canSubmit && !picking && !voice.active,
                        onStop = onStop, onSend = ::send, action = sendAction,
                        onStartCall = onStartCall, callDisabledReason = callDisabledReason)
                }
            }

            AnimatedVisibility(
                visible = showExpandedChrome && attachments.isNotEmpty(),
                enter = fadeIn() + expandVertically(),
                exit = fadeOut() + shrinkVertically(),
            ) {
                LazyRow(
                    Modifier.padding(horizontal = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(attachments, key = { it.id }) { attachment ->
                        AttachmentTile(attachment, taskComposer) {
                            if (!savingSend) scope.launch {
                                try {
                                    draft?.key?.let { incomingShares.forgetAttachment(it, attachment.id) }
                                    attachments.removeAll { it.id == attachment.id }
                                    withContext(Dispatchers.IO) { attachment.releaseOwnedCopy() }
                                } catch (failure: Exception) {
                                    if (failure is CancellationException) throw failure
                                    pickerError = resources.getString(R.string.composer_remove_attachment_failed)
                                }
                            }
                        }
                    }
                }
            }

            if (showExpandedChrome) Row(
                Modifier
                    .fillMaxWidth()
                    .padding(start = 6.dp, end = 6.dp, bottom = 6.dp)
                    .testTag("composer-bottom-bar"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val attachEnabled = effectiveDraftingEnabled && !savingSend && !picking && !voice.active
                Row(horizontalArrangement = Arrangement.spacedBy(0.dp), verticalAlignment = Alignment.CenterVertically) {
                    AttachButton(if (taskComposer) painterResource(R.drawable.composer_lucide_image) else rememberVectorPainter(Icons.Outlined.Photo), stringResource(R.string.composer_photos), attachEnabled) {
                        pickerTarget = selectionScope; photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo))
                    }
                    AttachButton(if (taskComposer) painterResource(R.drawable.bot_paperclip) else rememberVectorPainter(Icons.Outlined.AttachFile), stringResource(R.string.composer_files), attachEnabled) {
                        pickerTarget = selectionScope; files.launch("*/*")
                    }
                    AttachButton(if (taskComposer) painterResource(R.drawable.composer_lucide_clipboard_list) else rememberVectorPainter(Icons.Outlined.ContentPaste), stringResource(R.string.composer_paste), attachEnabled) {
                        try {
                            val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
                            val clip = clipboard.primaryClip
                            val uris = mutableListOf<Uri>()
                            val pasted = StringBuilder()
                            if (clip != null) for (index in 0 until clip.itemCount) {
                                val item = clip.getItemAt(index)
                                val uri = item.uri
                                if (uri != null) {
                                    require(uri.scheme == "content") { "Choose this file from Files instead." }
                                    uris += uri
                                } else item.text?.let { pasted.append(it) }
                            }
                            if (pasted.isNotEmpty()) updateText(text + pasted)
                            if (uris.isNotEmpty()) loadSelection(uris, false, clip)
                        } catch (_: Exception) { pickerError = resources.getString(R.string.composer_paste_failed) }
                    }
                }
                Spacer(Modifier.weight(1f))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    VoiceMic(taskComposer = taskComposer, enabled = effectiveDraftingEnabled && !picking && !voice.active, onClick = ::startVoice)
                    val stoppable = onStop != null && (isStreaming || stopsRuntimeTurn)
                    Row(horizontalArrangement = Arrangement.spacedBy(if (taskComposer) 6.dp else 0.dp), verticalAlignment = Alignment.CenterVertically) {
                        // With a draft, Stop steps left so the corner keeps sending, as on iOS (6pt apart).
                        if (stoppable && hasPayload) TrailingButton(taskComposer = taskComposer, isStreaming = true, hasPayload = false, onStop = onStop, onSend = {}, secondary = true)
                        TrailingButton(
                            taskComposer = taskComposer,
                            isStreaming = isStreaming || (stoppable && !hasPayload),
                            hasPayload = hasPayload && canSubmit && !picking && !voice.active,
                            onStop = if (hasPayload) null else onStop,
                            onSend = ::send,
                            action = sendAction,
                            // Typed text that cannot be sent keeps the (disabled) send button, as iOS `primaryButton` (`!hasPayload`).
                            onStartCall = if (hasPayload) null else onStartCall,
                            callDisabledReason = callDisabledReason,
                        )
                    }
                }
            }
        }
    }
    if (showAgentUsage) {
        NuphosAlertDialog(onDismissRequest = { showAgentUsage = false },
            title = { Text(agentLabel ?: stringResource(R.string.composer_runtime_usage)) },
            text = { ai.nuphos.android.ui.agent.RuntimeUsage(agentQuota) },
            confirmButton = { NuphosDialogButton(onClick = { showAgentUsage = false }) { Text(stringResource(R.string.done)) } })
    }
    }
}

/**
 * Whether a key sends the draft: Return or keypad Enter from a hardware keyboard, without Shift and
 * outside an IME composition (iOS ComposerReturn.swift:13-15). Shift-Return and the on-screen
 * keyboard's Return still break the line.
 */
internal fun composerReturnSends(key: Key, shift: Boolean, hardware: Boolean, composing: Boolean): Boolean =
    (key == Key.Enter || key == Key.NumPadEnter) && hardware && !shift && !composing

/** iOS `mentionRow` (ChatComposerBar.swift:363-378): the icon, then the title in `.subheadline`, 16 by 8 in.
 *  A [longDetail], such as an email, takes all the width the title leaves; the title then stops at half, so both can be read. */
@Composable
private fun MentionRow(title: String, onClick: () -> Unit, enabled: Boolean = true, detail: String? = null, longDetail: Boolean = false, icon: @Composable () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.fillMaxWidth().clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 16.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        icon()
        val titleWidth = if (longDetail && detail != null) Modifier.layout { measurable, constraints ->
            val placeable = measurable.measure(constraints.copy(maxWidth = constraints.maxWidth / 2))
            layout(placeable.width, placeable.height) { placeable.placeRelative(0, 0) }
        } else Modifier.weight(1f, fill = false)
        Text(title, titleWidth, style = IosText.subheadline, color = if (enabled) colors.onSurface else colors.onSurfaceVariant,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
        detail?.let { Text(it, if (longDetail) Modifier.weight(1f, fill = false) else Modifier, style = IosText.footnote,
            color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

/** A `/` menu row, 48dp at least: the command in monospace with its hint, and what it does on one line under it. */
@Composable
private fun SlashRow(command: AgentCommand, onClick: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Column(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 6.dp).testTag("composer-slash-row"),
        verticalArrangement = Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("/" + command.name, Modifier.weight(1f, fill = false), style = IosText.subheadline, fontFamily = FontFamily.Monospace,
                color = colors.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            command.hint?.let { Text(it, style = IosText.footnote, color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        }
        if (command.description.isNotBlank()) Text(command.description, style = IosText.footnote, color = colors.onSurfaceVariant,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * A small pill control for the composer's top row, matching iOS `ComposerChip`
 * (`ChatComposerBar.swift:702-727`): `CircleShape`, `10dp x 6dp` padding, `5dp` gap,
 * `12sp` medium label, and trailing `chevron-down` in `LocalMuted`.
 */
@Composable
internal fun ComposerChip(
    title: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    showsChevron: Boolean = true,
    modifier: Modifier = Modifier,
    labelModifier: Modifier = Modifier,
    leadingIcon: (@Composable () -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    val fill = colors.surfaceContainerHigh
    val contentAlpha = if (enabled) 1f else 0.38f
    val fg = colors.onSurface.copy(alpha = contentAlpha)
    androidx.compose.runtime.CompositionLocalProvider(
        androidx.compose.material3.LocalContentColor provides fg,
    ) {
        Row(
            modifier = modifier
                .clip(CircleShape)
                .background(fill, CircleShape)
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .padding(horizontal = 10.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            leadingIcon?.invoke()
            Text(
                text = title,
                style = IosText.caption.copy(fontWeight = FontWeight.Medium),
                color = fg,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = labelModifier,
            )
            if (showsChevron) {
                Icon(
                    painterResource(R.drawable.home_toolbar_chevron_down),
                    contentDescription = null,
                    modifier = Modifier.size(9.dp),
                    tint = LocalMuted.current.copy(alpha = contentAlpha),
                )
            }
        }
    }
}

/** iOS `attachButton` (ChatComposerBar.swift:552-557): a 34 circle with a 17 Lucide glyph in `Theme.body`. */
@Composable
private fun AttachButton(icon: androidx.compose.ui.graphics.painter.Painter, label: String, enabled: Boolean, onClick: () -> Unit) {
    NuphosTapIcon(onClick = onClick, enabled = enabled, modifier = Modifier.size(34.dp),
        tint = MaterialTheme.colorScheme.secondary) {
        Icon(icon, label, Modifier.size(17.dp))
    }
}

/**
 * A downward drag that starts on the composer puts the keyboard away, as iOS does with a 12pt
 * vertical drag (ChatComposerBar.swift:240-249). While there is text, drags that start on the field
 * stay with it so it can still scroll and select; this watches without consuming them.
 */
private fun Modifier.pullDownToDismiss(enabled: Boolean, keepsDragsOnField: Boolean, onDismiss: () -> Unit): Modifier =
    if (!enabled) this else pointerInput(keepsDragsOnField) {
        val threshold = 12.dp.toPx()
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            var dx = 0f
            var dy = 0f
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Final)
                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) break
                // A drag the field took for its own scrolling or selection is not a dismissal.
                if (keepsDragsOnField && change.isConsumed) break
                // Read past a consumption the field made while the draft is empty and its drags are not kept.
                val delta = change.positionChangeIgnoreConsumed()
                dx += delta.x
                dy += delta.y
                if (dy > threshold && dy > abs(dx)) {
                    onDismiss()
                    break
                }
            }
        }
    }

/**
 * iOS `trailingButton` and `primaryButton` (ChatComposerBar.swift:580-622): a 34 circle filled in the
 * heading colour with a surface glyph while there is something to send or a turn to stop, and a 60%
 * muted one otherwise. A Stop stepped aside for a draft is the muted 18% disc with a heading glyph.
 */
@Composable
private fun TrailingButton(
    taskComposer: Boolean,
    isStreaming: Boolean,
    hasPayload: Boolean,
    onStop: (() -> Unit)?,
    onSend: () -> Unit,
    action: ComposerAction = ComposerAction.Send,
    secondary: Boolean = false,
    onStartCall: (() -> Unit)? = null,
    callDisabledReason: String? = null,
) {
    val colors = MaterialTheme.colorScheme
    val muted = if (taskComposer) LocalMuted.current else colors.onSurfaceVariant
    val chatCanvas = if (taskComposer) LocalChatCanvas.current else colors.surface
    val stop = isStreaming && onStop != null
    // With nothing typed and no turn to stop, the primary button starts a call (iOS `primaryButton`).
    if (!stop && !hasPayload && !secondary && onStartCall != null) {
        val off = callDisabledReason != null
        val container = if (off) muted.copy(alpha = 0.45f) else colors.onSurface
        NuphosDisc(
            onClick = onStartCall,
            enabled = !off,
            modifier = Modifier.size(34.dp).testTag("live-voice-call"),
            shape = CircleShape,
            container = container,
            ink = chatCanvas,
        ) {
            Icon(painterResource(R.drawable.live_voice_lucide_audio_lines), contentDescription = stringResource(R.string.live_voice_start),
                modifier = Modifier.size(16.dp).semantics { callDisabledReason?.let { stateDescription = it } })
        }
        return
    }
    val filled = stop || hasPayload
    val container = when {
        secondary -> muted.copy(alpha = 0.18f)
        filled -> colors.onSurface
        else -> muted.copy(alpha = 0.6f)
    }
    val content = if (secondary) colors.onSurface else chatCanvas
    NuphosDisc(
        onClick = if (stop) onStop else onSend,
        enabled = stop || hasPayload,
        modifier = Modifier.size(34.dp).testTag(if (stop) "composer-stop" else "composer-send"),
        shape = CircleShape,
        container = container,
        ink = content,
    ) {
        // iOS draws every action with a 16pt Lucide glyph (`LucideIcon`, ChatComposerBar.swift:584, 602).
        val shown = if (stop) ComposerAction.Stop else action
        Icon(painterResource(shown.icon), contentDescription = stringResource(shown.label), modifier = Modifier.size(16.dp))
    }
}

/**
 * Mirrors iOS `ComposerAttachment`: a 64dp thumbnail with an 18dp remove disc
 * nudged past its top-end corner. The disc is a plain clickable rather than an
 * [IconButton], whose 48dp minimum touch target drew a ripple over a quarter of
 * the thumbnail; the invisible hit area is widened to 34dp instead. The tile
 * pads by the hit box's full overhang, because touches outside a parent's
 * bounds are not delivered and would otherwise shave 8dp off two sides.
 */
/** The most photos and videos picked at once, as iOS (ChatComposerBar.swift:208). */
internal const val PhotoLimit = 6

@Composable
private fun AttachmentTile(attachment: ComposerAttachment, taskComposer: Boolean, onRemove: () -> Unit) {
    Box(Modifier.padding(top = RemoveBadgeHitOverhang, end = RemoveBadgeHitOverhang)) {
        AttachmentThumbnail(attachment, taskComposer = taskComposer)
        Box(
            Modifier
                .align(Alignment.TopEnd)
                .offset(x = RemoveBadgeHitOverhang, y = -RemoveBadgeHitOverhang)
                .size(RemoveBadgeHitSize)
                .clickable(
                    interactionSource = null,
                    indication = null,
                    role = Role.Button,
                    onClick = onRemove,
                ),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.size(RemoveBadgeSize).clip(CircleShape).background(MaterialTheme.colorScheme.onSurface),
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.dock_lucide_x), contentDescription = stringResource(R.string.composer_remove), tint = MaterialTheme.colorScheme.background, modifier = Modifier.size(9.dp))
            }
        }
    }
}

private val RemoveBadgeSize = 18.dp
private val RemoveBadgeHitSize = 34.dp
/** How far the badge pokes out past the thumbnail corner. */
private val RemoveBadgeOverhang = 5.dp
/** Offset of the hit box so its centered badge lands at [RemoveBadgeOverhang]. */
private val RemoveBadgeHitOverhang = (RemoveBadgeHitSize - RemoveBadgeSize) / 2 + RemoveBadgeOverhang

/**
 * iOS `AttachmentPreview`: a photo's or video's [size] square, or a file's extension on a plain card, 12 corners.
 * [ring] adds the composer's hairline (ComposerAttachment.swift:135); a sending message's thumbnails have none.
 */
@Composable
internal fun AttachmentThumbnail(attachment: ComposerAttachment, size: Dp = 64.dp, ring: Boolean = true, taskComposer: Boolean = false) {
    Box(Modifier.size(size).then(if (ring) Modifier.border(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f), RoundedCornerShape(12.dp)) else Modifier)) {
        val retainedImage = (attachment.kind as? ComposerAttachment.Kind.RetainedFile)?.takeIf { it.image }
        // A video shows as its posted tile will, as on iOS: its first frame under a play glyph.
        // The frame is read off the main thread; until then, or if it can't be read, the tile stays black.
        val video = (attachment.kind as? ComposerAttachment.Kind.RetainedFile)?.takeIf { it.mime.startsWith("video/") }
        val frame by produceState<ImageBitmap?>(null, video) {
            value = video?.let { withContext(Dispatchers.IO) { VideoFrames.first(it.source.file, { error("Local video only") }, 256) } }
        }
        if (video != null) {
            Box(Modifier.size(size).clip(RoundedCornerShape(12.dp)).background(Color.Black).testTag("composer-video"), contentAlignment = Alignment.Center) {
                frame?.let { Image(it, contentDescription = attachment.name, modifier = Modifier.size(size).testTag("composer-video-frame"), contentScale = ContentScale.Crop) }
                Box(Modifier.size(28.dp).background(Color.Black.copy(alpha = .6f), CircleShape), contentAlignment = Alignment.Center) {
                    Icon(Icons.Outlined.PlayArrow, null, Modifier.size(16.dp), tint = Color.White)
                }
            }
        } else if (retainedImage != null) {
            coil3.compose.AsyncImage(model = retainedImage.source.file, contentDescription = attachment.name,
                modifier = Modifier.size(size).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop)
        } else when (val kind = attachment.kind) {
            is ComposerAttachment.Kind.Image -> {
                val bmp = remember(kind) { BitmapFactory.decodeByteArray(kind.jpeg, 0, kind.jpeg.size)?.asImageBitmap() }
                if (bmp != null) {
                    Image(bmp, contentDescription = attachment.name, modifier = Modifier.size(size).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop)
                }
            }
            is ComposerAttachment.Kind.File, is ComposerAttachment.Kind.RetainedFile -> {
                if (!taskComposer) {
                    Column(
                        Modifier.size(size).clip(RoundedCornerShape(12.dp))
                            .background(MaterialTheme.colorScheme.surfaceContainerHighest),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Icon(Icons.Outlined.InsertDriveFile, contentDescription = null)
                        Text(attachment.fileExtension, style = MaterialTheme.typography.labelSmall)
                    }
                } else Column(
                    Modifier
                        .size(size)
                        .clip(RoundedCornerShape(12.dp))
                        .background(MaterialTheme.colorScheme.surfaceContainerHigh),
                    verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        painterResource(R.drawable.composer_lucide_file),
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                        tint = MaterialTheme.colorScheme.secondary,
                    )
                    Text(
                        attachment.fileExtension.ifBlank { "FILE" },
                        style = TextStyle(fontSize = 9.sp, lineHeight = 11.sp, fontWeight = FontWeight.SemiBold),
                        color = LocalMuted.current,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

internal fun selectionInput(context: android.content.Context, uri: Uri, images: Boolean): AttachmentRetention.Input {
    require(uri.scheme == "content") { context.getString(R.string.composer_content_only) }
    var name = "attachment"
    var size: Long? = null
    context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst()) {
            val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
            if (nameColumn >= 0 && !cursor.isNull(nameColumn)) name = cursor.getString(nameColumn)?.takeIf { it.isNotBlank() } ?: name
            if (sizeColumn >= 0 && !cursor.isNull(sizeColumn)) size = cursor.getLong(sizeColumn).takeIf { it >= 0 }
        }
    }
    val mime = context.contentResolver.getType(uri) ?: "application/octet-stream"
    return AttachmentRetention.Input(name, mime, size, (images && !mime.startsWith("video/")) || mime.startsWith("image/")) {
        requireNotNull(context.contentResolver.openInputStream(uri)) { context.getString(R.string.composer_open_file_failed) }
    }
}

private fun imageInput(input: AttachmentRetention.Input): InputStream = object : FilterInputStream(input.open()) {
    private var readBytes = 0L
    private fun count(size: Int): Int {
        if (size > 0) {
            readBytes += size
            require(readBytes <= AttachmentTransfers.MAX_FILE_BYTES) { "Image exceeds 100 MiB." }
        }
        return size
    }
    override fun read(): Int = super.read().also { if (it >= 0) count(1) }
    override fun read(bytes: ByteArray, offset: Int, length: Int): Int = count(`in`.read(bytes, offset, minOf(length.toLong(), AttachmentTransfers.MAX_FILE_BYTES - readBytes + 1).toInt()))
    override fun skip(count: Long): Long {
        val skipped = `in`.skip(minOf(count, AttachmentTransfers.MAX_FILE_BYTES - readBytes + 1))
        readBytes += skipped
        require(readBytes <= AttachmentTransfers.MAX_FILE_BYTES) { "Image exceeds 100 MiB." }
        return skipped
    }
}

internal fun loadImage(input: AttachmentRetention.Input, remaining: Long): ComposerAttachment {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    imageInput(input).use { BitmapFactory.decodeStream(it, null, bounds) }
    require(bounds.outWidth > 0 && bounds.outHeight > 0) { "This image cannot be read." }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 3136) sample *= 2
    val bitmap = requireNotNull(imageInput(input).use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }) { "This image cannot be read." }
    val scale = minOf(1f, 1568f / maxOf(bitmap.width, bitmap.height))
    var resized = bitmap
    val out = object : ByteArrayOutputStream() {
        override fun write(value: Int) {
            require(size().toLong() + 1 <= remaining) { "Image exceeds the remaining attachment size limit." }
            super.write(value)
        }
        override fun write(bytes: ByteArray, offset: Int, length: Int) {
            require(size().toLong() + length <= remaining) { "Image exceeds the remaining attachment size limit." }
            super.write(bytes, offset, length)
        }
    }
    try {
        if (scale < 1f) resized = Bitmap.createScaledBitmap(bitmap, (bitmap.width * scale).toInt().coerceAtLeast(1), (bitmap.height * scale).toInt().coerceAtLeast(1), true)
        check(resized.compress(Bitmap.CompressFormat.JPEG, 80, out)) { "Could not prepare the image." }
    } finally { if (resized !== bitmap) resized.recycle(); bitmap.recycle() }
    val name = input.name.substringBeforeLast('.', input.name) + ".jpg"
    return ComposerAttachment(name = name, kind = ComposerAttachment.Kind.Image(out.toByteArray()))
}
