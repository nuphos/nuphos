package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.model.refKind
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.model.RefKind
import androidx.compose.ui.text.AnnotatedString
import ai.nuphos.android.ui.chats.ChannelFiles
import ai.nuphos.android.ui.chats.ChatDecisions
import ai.nuphos.android.ui.chats.DecisionBubble
import ai.nuphos.android.ui.chats.rememberQuestionConnect
import ai.nuphos.android.session.BotQuestions
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.components.rememberAttachmentRefs
import ai.nuphos.android.ui.components.annotate
import ai.nuphos.android.ui.components.attachmentChips
import ai.nuphos.android.ui.components.AttachmentRefState
import ai.nuphos.android.ui.components.NuphosScaffold
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.HorizontalDivider

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.windowInsetsBottomHeight
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import ai.nuphos.android.readaloud.ReadAloudSource
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.Fold
import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.chevronSpec
import ai.nuphos.android.ui.theme.foldSize
import androidx.compose.foundation.border
import androidx.compose.material3.ButtonDefaults
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.composed
import androidx.compose.runtime.produceState
import androidx.compose.foundation.layout.heightIn
import androidx.compose.ui.graphics.luminance
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.material.icons.outlined.TextFields
import androidx.compose.ui.input.pointer.PointerEventPass
import kotlinx.coroutines.withTimeoutOrNull
import androidx.compose.material.icons.outlined.AddReaction
import ai.nuphos.android.ui.components.NuphosMenu
import ai.nuphos.android.ui.components.NuphosMenuItem
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Error
import androidx.compose.material.icons.outlined.Handyman
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.AccountTree
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.BarChart
import androidx.compose.material.icons.outlined.Checklist
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.EditNote
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.Memory
import androidx.compose.material.icons.outlined.PanTool
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import ai.nuphos.android.ui.components.NuphosFadeEdge
import ai.nuphos.android.ui.components.nuphosBackdropSource
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.withFrameNanos
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.session.ConversationReads
import ai.nuphos.android.session.AiAccess
import androidx.compose.runtime.key
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import ai.nuphos.android.ui.theme.NuphosRadius
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.ComposerSubmission
import ai.nuphos.android.model.ChatTime
import ai.nuphos.android.model.MessageAttribution
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.components.LocalVisualizePrompt
import ai.nuphos.android.ui.components.MarkdownText
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource

@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun ConversationScreen(
    sessionId: String,
    fresh: Boolean,
    onBack: () -> Unit,
    nav: NavHostController,
    newChat: Boolean = false,
) {
    val store = LocalAgentStore.current
    val selectedTeamId = store.selectedTeam?.id
    val conversation = store.conversations.firstOrNull { it.sessionId == sessionId && (it.teamId == null || it.teamId == selectedTeamId) }
    val newTaskTitle = stringResource(R.string.chat_new_task)
    val taskTitle = stringResource(R.string.chat_task_fallback_title)
    val session = remember(store, sessionId, selectedTeamId) {
        if (fresh) store.session(sessionId, newTaskTitle)
        else conversation?.let { store.session(it) } ?: store.session(sessionId, taskTitle)
    }
    val auth = LocalAuthSession.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var resumed by remember(lifecycle) { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) }
    val reads = remember(session) { ConversationReads() }
    // Read aloud plays only while this conversation is on screen and the app is in the foreground.
    ReadAloudLifecycle(session.sessionId)
    val readTarget = ConversationReads.Target("${auth.generation}:${AiAccess.revision}", session.teamId, session.sessionId)
    val visible = resumed && auth.aiAllowed && store.selectedTeam?.id == session.teamId
    DisposableEffect(lifecycle, reads) {
        val observer = LifecycleEventObserver { _, _ ->
            resumed = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
            if (!resumed) reads.hidden()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); reads.hidden() }
    }
    DisposableEffect(reads, visible, readTarget) {
        if (visible) reads.visible(readTarget) else reads.hidden()
        onDispose { reads.hidden() }
    }
    val app = androidx.compose.ui.platform.LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication
    val push = app.pushNotifications
    val notificationTarget = ai.nuphos.android.notifications.LocalNotificationTarget.from(auth.user?.id, session.teamId, session.sessionId)
    DisposableEffect(push, visible, notificationTarget) {
        if (visible && notificationTarget != null) push.reading(notificationTarget)
        onDispose { if (notificationTarget != null) push.hidden(notificationTarget) }
    }
    val transcript = session.readTranscript
    LaunchedEffect(session, transcript, session.messages, visible, readTarget) {
        if (!visible || transcript == null || !session.readAllowed || transcript.messages != session.messages) return@LaunchedEffect
        withFrameNanos { }
        repeat(2) { attempt ->
            if (!visible || !session.readAllowed || session.readTranscript != transcript || transcript.messages != session.messages) return@LaunchedEffect
            val ticket = reads.begin(readTarget, transcript.generation, transcript.seq) ?: return@LaunchedEffect
            try {
                val state = store.markRead(session.teamId, session.sessionId, ticket.seq)
                if (reads.accepts(ticket, readTarget, session.readTranscript?.generation ?: -1, session.readAllowed && transcript.messages == session.messages)) {
                    store.applyRead(session.teamId, session.sessionId, ticket.seq, state)
                    reads.completed(ticket)
                }
                return@LaunchedEffect
            } catch (e: kotlinx.coroutines.CancellationException) {
                reads.failed(ticket)
                throw e
            } catch (_: Exception) {
                reads.failed(ticket)
                if (attempt == 0) delay(1_000)
            }
        }
    }
    var toolDetail by remember { mutableStateOf<ChatPart.Tool?>(null) }
    var editing by remember(session) { mutableStateOf<ComposerSubmission?>(null) }

    // Opened from an Inbox mention: the message to go to, until it is in view or known to be gone.
    var jumpTo by remember(session) { mutableStateOf(ai.nuphos.android.model.ChannelPostJump.pending[sessionId]) }
    LaunchedEffect(session) {
        ai.nuphos.android.model.ChannelPostJump.pending.remove(sessionId)
        val prompt = store.pendingPrompt
        store.pendingPrompt = null
        if (fresh && prompt != null) {
            session.send(prompt)
        } else if (session.needsLoad) {
            session.load(reaching = jumpTo)
        }
    }
    // An older message in a chat already read: read back to it, once no turn is running.
    LaunchedEffect(session, jumpTo, session.needsLoad, session.idle) {
        val target = jumpTo ?: return@LaunchedEffect
        if (session.needsLoad || !session.idle) return@LaunchedEffect
        session.loadBack(target)
        if (!session.has(target)) jumpTo = null
    }
    // Picks up turns started elsewhere, only while on screen and in the foreground.
    LaunchedEffect(session, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { session.pollWhileIdle() }
    }

    // Initial entry and foreground work even during an active turn; the Task summary refreshes by hand.
    // Turn completion is a separate event, never a resource polling loop.
    val resourcesAllowed = resumed && auth.aiAllowed && selectedTeamId == session.teamId && session.loaded && session.loadError == null
    LaunchedEffect(session, resourcesAllowed, auth.generation, AiAccess.revision) {
        if (resourcesAllowed) session.refreshResources()
        else session.linkedResources.invalidate(clear = resumed)
    }
    LaunchedEffect(session, session.isStreaming, session.messages.size) {
        if (resourcesAllowed && !session.isStreaming && session.linkedResources.hasLoaded) session.refreshResources()
    }
    DisposableEffect(session) {
        onDispose { session.linkedResources.invalidate() }
    }

    var showAgent by remember(session) { mutableStateOf(false) }
    var showRuntimeManagement by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    LaunchedEffect(session, session.loaded, session.isOwner, visible, resourcesAllowed, session.isStreaming, session.messages.size) {
        if (!visible || !resourcesAllowed) return@LaunchedEffect
        while (kotlinx.coroutines.currentCoroutineContext()[kotlinx.coroutines.Job]?.isActive == true) {
            session.refreshDownloads()
            delay(15_000)
        }
    }
    val senderKey = "${auth.generation}:${AiAccess.revision}:${auth.user?.id}:${session.teamId}"
    DisposableEffect(session, senderKey) {
        val user = auth.user
        val generation = auth.generation
        val revision = AiAccess.revision
        session.bindLocalSender(senderKey) {
            user?.takeIf { auth.aiAllowed && auth.generation == generation &&
                AiAccess.revision == revision && auth.user?.id == it.id && store.selectedTeam?.id == session.teamId
            }?.let { ai.nuphos.android.model.MessageAttribution(it.id, it.displayName, "user", "nuphos",
                avatarURL = ai.nuphos.android.model.SenderAvatar.trusted(it.avatarURL)) }
        }
        onDispose { session.bindLocalSender(null) { null } }
    }
    // What this Task's agent is waiting to hear, drawn where it can be answered.
    val questions = remember(session, auth.token) { auth.token?.let { OpenQuestions(OpenQuestions.Api(it, session.teamId)) } }
    var shownQuestion by remember(questions) { mutableStateOf<String?>(null) }
    // The Task summary answers them too, so closing it reads the list again.
    var showSummary by remember(session, selectedTeamId) { mutableStateOf(false) }
    // Both outlive the sheet, which closes as soon as an answer is sent.
    val questionScope = rememberCoroutineScope()
    val questionDrafts = rememberSaveableStateHolder()
    LaunchedEffect(questions, resourcesAllowed, session.isNew, session.isStreaming, showSummary) {
        if (questions == null || !resourcesAllowed || session.isNew) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                questions.refresh { rows -> BotQuestions.open(rows.filter { it.sessionId == session.sessionId }) }
                delay(20_000)
            }
        }
    }
    val rows = ChatRow.withQuestions(
        ChatRow.rows(session, ai.nuphos.android.ui.agent.rememberComputerPresence(auth.token, session.teamId, session.runtimeId)),
        questions?.list.orEmpty(), session.messages)
    val openLink = rememberLinkHandler(nav)

    val shown = shownQuestion
    if (shown != null && questions != null) {
        val consent = remember { AiAccess.revision }
        val allowed = { AiAccess.revision == consent && store.selectedTeam?.id == session.teamId && auth.aiAllowed }
        ChatDecisions(questions, questions.list, session.sessionId, listOf(shown), questionScope, allowed,
            rememberQuestionConnect(questions, allowed), openLink, { openLink(it.link(session.teamId)) }, questionDrafts) { shownQuestion = null }
    }

    var showTriggers by remember(sessionId) { mutableStateOf(false) }
    // A Trigger's Edit starts a message to the agent; the composer below picks it up.
    var triggerEditDraft by remember(sessionId) { mutableStateOf<String?>(null) }
    if (showTriggers && auth.token != null) {
        ConversationTriggersSheet(auth.token!!, session.teamId, sessionId, onEdit = { triggerEditDraft = it }) { showTriggers = false }
    }
    val summaryToken = auth.token
    val summaryAllowed = session.readAllowed && (!fresh || !session.isNew) && !newChat && auth.aiAllowed && selectedTeamId == session.teamId &&
        summaryToken != null && conversation?.isBot != true && ai.nuphos.android.model.BotFaces.face(sessionId) == null
    if (showSummary && summaryAllowed && summaryToken != null) {
        TaskSummarySheet(
            session = session,
            token = summaryToken,
            children = store.conversations.filter {
                it.parentSessionId == sessionId && (it.teamId == null || it.teamId == session.teamId)
            }.sortedByDescending { it.lastActiveAt },
            allowed = { auth.aiAllowed && store.selectedTeam?.id == session.teamId },
            onOpen = { child ->
                showSummary = false
                nav.navigate("conversation/${android.net.Uri.encode(child)}")
            },
            onDismiss = { showSummary = false },
            onLink = openLink,
            // As iOS `editTrigger`: the draft starts in the composer and the summary steps aside.
            onEditTrigger = { triggerEditDraft = it; showSummary = false },
            // As the Task menu's Archive: once it is archived, the summary closes and the Task is left.
            onArchive = {
                store.archive(session, true)
                showSummary = false
                onBack()
            },
        )
    }
    val chatCanvas = ai.nuphos.android.ui.theme.LocalChatCanvas.current
    var desktop by remember(session, store.workspaceRevision) { mutableStateOf(false) }
    ai.nuphos.android.desktop.ConversationDesktopLayout(session, store, desktop, onClose = { desktop = false }) {
    // The transcript runs under the translucent bar, as it does under iOS's navigation bar.
    Box(Modifier.fillMaxSize()) {
    NuphosScaffold(
        containerColor = chatCanvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            ai.nuphos.android.ui.components.NuphosTopBar(
                background = chatCanvas,
                softEdge = true,
                navigation = {
                    ai.nuphos.android.ui.components.NuphosBackButton(onClick = onBack, contentDescription = stringResource(R.string.chat_back))
                },
                actions = {
                    ConversationMenu(session, store, onBack, onOpenDesktop = { desktop = true }, onOpenConversation = rememberLinkHandler(nav),
                        onOpenConnectors = { nav.navigate("dock-connectors") { launchSingleTop = true } }, onChooseRuntime = { showAgent = true })
                },
            ) {
                // The avatar and both lines are one button that opens the Task summary, which lists its Triggers, on the
                // same capsule as a Bot's chat. Where there is no summary (a Bot's chat), it still opens the Triggers.
                val opensSummary = summaryAllowed && session.loaded
                val label = session.runtimeDeviceLabel
                val detail = ai.nuphos.android.model.RuntimeIdentity.detail(session.agentRuntime, label)
                val runtimeLabel = stringResource(R.string.chat_runtime_description, detail)
                val known = session.loaded || label != null
                ai.nuphos.android.ui.components.NuphosTitleCapsule(
                    title = session.title,
                    leading = { ai.nuphos.android.ui.components.AgentAvatar(session.sessionId, session.agentRuntime, 32.dp) },
                    enabled = session.loaded && (opensSummary || !session.isNew),
                    onClick = { if (opensSummary) showSummary = true else showTriggers = true },
                    onClickLabel = stringResource(if (opensSummary) R.string.chat_summary_open else R.string.chat_show_task_triggers),
                    buttonModifier = Modifier.testTag("conversation-trigger-entry"),
                    // The avatar carries the runtime mark, so the line under the title is text only, as on iOS.
                    subtitle = {
                        // Blank while the Task loads, so the capsule does not change shape.
                        Text(if (known) detail else " ", style = ai.nuphos.android.ui.components.NuphosTitleCapsuleSubtitle,
                            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
                            overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                            modifier = if (known) Modifier.semantics { contentDescription = runtimeLabel } else Modifier.clearAndSetSemantics { })
                    },
                )
            }
        },
    ) { padding ->
        ai.nuphos.android.ui.components.NuphosScrollUnderColumn(
            padding,
            Modifier
                .wrapContentWidth(Alignment.CenterHorizontally)
                .widthIn(max = 720.dp),
        ) {
            // The transcript runs on behind what's laid over its bottom edge, down to the composer's rounded card.
            var bottomInset by remember { mutableStateOf(0.dp) }
            val density = LocalDensity.current
            // While one of its replies is read aloud, a capsule above the transcript stops it, as iOS's ReadAloudBar.
            // It takes its own room, so it never covers a reply.
            ReadAloudStatus(session.sessionId)
            Box(Modifier.weight(1f).fillMaxWidth()) {
                // The transcript fills the page; the header and the composer are laid over it.
                Box(Modifier.fillMaxSize()) { when {
                    // iOS `ProgressView().tint(Theme.muted)` (ConversationView.swift:155).
                    !session.loaded -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        NuphosSpinner(Modifier.testTag("task-loading"), color = LocalMuted.current)
                    }
                    // iOS `ContentUnavailableView("Couldn't load this task")` (ConversationView.swift:158), with no retry of its own.
                    session.loadError != null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        ChatLoadFailed(stringResource(R.string.chat_load_failed_title), session.loadError.orEmpty())
                    }
                    else -> CompositionLocalProvider(LocalVisualizePrompt provides { triggerEditDraft = it }) { key(session) {
                        TranscriptList(
                            rows = rows,
                            latestRequest = session.scrollToLatestRevision,
                            modifier = Modifier.fillMaxSize(),
                            bottomInset = bottomInset,
                            jumpTo = jumpTo?.let { ChatRow.rowId(rows, it) },
                            onJumped = { jumpTo = null },
                        ) { row ->
                            ChatRowView(
                                row = row,
                                session = session,
                                onLink = openLink,
                                onOpenTool = { toolDetail = it },
                                onOpenConnectors = { nav.navigate("dock-connectors") { launchSingleTop = true } },
                                onEditRejected = { editing = session.editRejected() },
                                onSwitchRuntime = if (session.canManage) ({ showAgent = true }) else null,
                                onOpenChannel = { channelId ->
                                    nav.navigate("channel/${android.net.Uri.encode(channelId)}") { launchSingleTop = true }
                                },
                                onOpenQuestion = { shownQuestion = it },
                                questionFailures = questions?.failures.orEmpty(),
                            )
                        }
                    } }
                } }
                Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                    // The card floats over the transcript, which fades out into the canvas above it, as iOS's bottom
                    // scroll edge effect does under a `safeAreaInset` composer. One smooth wash, no blur: a blur here
                    // smeared the bubbles into a grey band with a hard lower edge.
                    // Everything under the fade band is the canvas, so no sliver of the transcript shows around the card.
                    .drawBehind {
                        val band = ai.nuphos.android.ui.components.NuphosEdgeFadeDefaults.ComposerFadeBand.toPx()
                        drawRect(chatCanvas, topLeft = androidx.compose.ui.geometry.Offset(0f, band),
                            size = androidx.compose.ui.geometry.Size(size.width, (size.height - band).coerceAtLeast(0f)))
                    }
                    .onSizeChanged {
                        // The fade band lies over the transcript and takes no room: leave it out of the inset.
                        bottomInset = with(density) {
                            (it.height.toDp() - ai.nuphos.android.ui.components.NuphosEdgeFadeDefaults.ComposerFadeBand -
                                COMPOSER_TOP_MARGIN).coerceAtLeast(0.dp)
                        }
                    }) {
                    // A band over the card: the transcript fades out into it rather than meeting the card's top edge.
                    ai.nuphos.android.ui.components.NuphosComposerFadeBand(chatCanvas)
                    Column(Modifier.fillMaxWidth().background(chatCanvas)) {
                        if (session.runtimeRecoveryRequired) {
                            Text(stringResource(R.string.chat_delivery_check_needed), modifier = Modifier.padding(horizontal = 16.dp))
                            NuphosTextButton(enabled = session.loaded && !session.readOnly, onClick = session::recoverRuntime) { Text(stringResource(R.string.chat_check_delivery)) }
                        }
                        if (session.steeringRetryRequired) {
                            Text(stringResource(R.string.chat_steering_rejected), modifier = Modifier.padding(horizontal = 16.dp))
                            NuphosTextButton(enabled = session.loaded && !session.readOnly, onClick = session::retryQueued) { Text(stringResource(R.string.chat_retry_steering)) }
                        }
                        session.uploadDraft?.let { draft ->
                            Column(Modifier.padding(horizontal = 16.dp)) {
                                Text(draft.text.ifBlank { stringResource(R.string.chat_attachment_message) }, maxLines = 2)
                                Text(draft.attachments.joinToString(", ") { it.name }, maxLines = 2)
                                session.uploadProgress?.let { progress -> Text(uploadProgressText(progress)) }
                                session.uploadError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                                Row {
                                    if (session.uploadBusy) NuphosTextButton(onClick = session::cancelUpload) { Text(stringResource(R.string.chat_upload_cancel)) }
                                    else NuphosTextButton(enabled = session.canSubmit, onClick = session::retryUpload) { Text(stringResource(R.string.chat_upload_retry)) }
                                    NuphosTextButton(onClick = session::discardUpload) { Text(stringResource(R.string.chat_upload_remove)) }
                                }
                            }
                        }
                    }
                    val draftAuth = ai.nuphos.android.ui.LocalAuthSession.current
                    val draftAccount = draftAuth.user?.id
                    val draftTeam = session.teamId
                    val draft = remember(draftAccount, draftTeam, sessionId, draftAuth.generation, ai.nuphos.android.session.AiAccess.revision) {
                        draftAccount?.let { draftAuth.composerDrafts.bind(it, draftTeam, ai.nuphos.android.session.ComposerDrafts.Destination.Chat(sessionId), ai.nuphos.android.session.AiAccess.bind(draftAuth.token.orEmpty())) }
                    }
                    val draftApp = androidx.compose.ui.platform.LocalContext.current.applicationContext as ai.nuphos.android.NuphosApplication
                    LaunchedEffect(session.draftAccessInvalidated, draft) {
                        if (session.draftAccessInvalidated && draft != null && draftApp.incomingShares.hasDraft(draft.key)) {
                            draftApp.incomingShares.drop(draft.key)
                            draft.write("")
                        }
                    }
                    LaunchedEffect(triggerEditDraft, draft) {
                        val text = triggerEditDraft ?: return@LaunchedEffect
                        if (draft != null) runCatching {
                            // Put the request in front of what the person already typed instead of dropping it.
                            val existing = draftApp.incomingShares.text(draft.key) ?: draft.text
                            val merged = if (existing.startsWith(text)) existing else text + existing.trimStart()
                            draftApp.incomingShares.writeText(draft.key, merged)
                            draft.write(merged)
                        }
                        triggerEditDraft = null
                    }
                    val quotas = ai.nuphos.android.ui.agent.rememberRuntimeQuotas(draftAuth.token, session.teamId)
                    if (showAgent && draftAuth.token != null && draftAuth.aiAllowed) {
                        val generation = draftAuth.generation
                        val workspaceRevision = store.workspaceRevision
                        ConversationAgentSheet(session, draftAuth.token!!, quotas,
                            isCurrent = { draftAuth.generation == generation && draftAuth.aiAllowed &&
                                store.workspaceRevision == workspaceRevision && store.selectedTeam?.id == session.teamId },
                            onDismiss = { showAgent = false },
                            onManage = { showAgent = false; showRuntimeManagement = true })
                    }
                    if (showRuntimeManagement && draftAuth.token != null && draftAuth.aiAllowed && store.selectedTeam?.id == session.teamId) {
                        ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = { showRuntimeManagement = false; showAgent = true },
                            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                            containerColor = MaterialTheme.colorScheme.background) {
                            Column(Modifier.fillMaxWidth().fillMaxHeight()) {
                                ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { ai.nuphos.android.ui.agent.RuntimePickerHeader(title = stringResource(R.string.chat_computers_and_runtimes),
                                    onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss { showRuntimeManagement = false; showAgent = true }) }) {
            Column(Modifier.fillMaxSize()) {
ai.nuphos.android.ui.agent.RuntimesPage()
            }
        }
                            }
                        }
                    }
                    androidx.compose.runtime.DisposableEffect(session, store.workspaceRevision, draftAuth.generation) {
                        val modelWorkspaceRevision = store.workspaceRevision
                        val modelAuthGeneration = draftAuth.generation
                        session.activateModelSettings(store.selectedTeam?.id == session.teamId && draftAuth.aiAllowed) {
                            store.workspaceRevision == modelWorkspaceRevision && store.selectedTeam?.id == session.teamId &&
                                draftAuth.generation == modelAuthGeneration && draftAuth.aiAllowed
                        }
                        onDispose { session.activateModelSettings(false) }
                    }
                    LaunchedEffect(session.modelSettings, session.isStreaming, session.runtimeObservation?.phase) {
                        session.modelSettings?.refresh()
                    }
                    LaunchedEffect(session.modelSettings, session.modelSettings?.pending?.isNotEmpty()) {
                        val settings = session.modelSettings
                        while (settings != null && settings.pending.isNotEmpty() && settings.error == null) {
                            kotlinx.coroutines.delay(2500)
                            settings.refresh()
                        }
                    }
                    val queueGeneration = draftAuth.generation
                    val queueWorkspace = store.workspaceRevision
                    val queueConsent = ai.nuphos.android.session.AiAccess.revision
                    androidx.compose.runtime.DisposableEffect(session, queueGeneration, queueWorkspace, queueConsent, draft) {
                        session.activateQueue {
                            draft != null && draftAuth.generation == queueGeneration && draftAuth.aiAllowed &&
                                ai.nuphos.android.session.AiAccess.revision == queueConsent &&
                                store.workspaceRevision == queueWorkspace && store.selectedTeam?.id == session.teamId
                        }
                        onDispose { session.deactivateQueue() }
                    }
                    LaunchedEffect(session, resumed, queueGeneration, queueWorkspace, queueConsent, session.loaded, session.isStreaming, session.queuedSends, session.sendQueues, session.runtimeObservation?.phase, session.messages) {
                        if (resumed) while (true) {
                            session.serverQueue.refresh()
                            if (session.serverQueue.items.isEmpty() && !session.isStreaming && !session.sendQueues) break
                            kotlinx.coroutines.delay(3_000)
                        }
                    }
                    var recalledFiles by remember(session, queueGeneration, queueWorkspace, queueConsent) {
                        mutableStateOf(emptyList<ai.nuphos.android.model.ComposerAttachment>())
                    }
                    // Puts a queued message back into the composer, after whatever is already typed.
                    val recall: (ai.nuphos.android.data.AgentChatApi.QueueRecall) -> Boolean = { recalled ->
                            if (draft == null) false else runCatching {
                                val files = recalled.files.map { file ->
                                    require(file.mediaType == "image/jpeg" && file.url.startsWith("data:image/jpeg;base64,")) {
                                        "This queued attachment cannot be edited on this device."
                                    }
                                    require(file.url.length <= 30_000_000)
                                    ai.nuphos.android.model.ComposerAttachment(
                                        id = "recalled-${file.url.hashCode()}-${file.filename}", name = file.filename ?: "Queued photo.jpg",
                                        kind = ai.nuphos.android.model.ComposerAttachment.Kind.Image(java.util.Base64.getDecoder().decode(file.url.substringAfter(','))))
                                }
                                val existing = draftApp.incomingShares.text(draft.key) ?: draft.text
                                val merged = if (existing == recalled.text || existing.endsWith("\n\n${recalled.text}")) existing
                                    else listOf(existing, recalled.text).filter { it.isNotBlank() }.joinToString("\n\n")
                                draftApp.incomingShares.writeText(draft.key, merged)
                                val saved = draft.write(merged)
                                if (saved) recalledFiles = (recalledFiles + files).distinctBy { it.id }
                                saved
                            }.getOrDefault(false)
                        }
                    // One strip for what this device holds and what the server queued, as on iOS (ConversationView.swift:417-431).
                    val serverQueue = session.serverQueue
                    val queueScope = rememberCoroutineScope()
                    val queueReady = !session.readOnly && !session.isArchived && serverQueue.busy.isEmpty()
                    QueuedStrip(
                        // The composer keeps its height on a short screen with the keyboard up; the queue scrolls in what is left.
                        modifier = Modifier.weight(1f, fill = false).background(chatCanvas),
                        items = queuedStripItems(session.queued, serverQueue.items, serverQueue.steering, held = serverQueue.held != null,
                            inChat = { id -> session.messages.any { it.id == id } }) { !session.canTakeQueued(it) },
                        hold = usageHoldNotice(serverQueue.held),
                        canSteer = session.canSteer && !session.readOnly && !session.isArchived,
                        enabled = queueReady,
                        canEdit = queueReady && draft != null && serverQueue.recoveredText == null,
                        onEdit = { item ->
                            val index = item.localIndex
                            if (index == null) queueScope.launch { serverQueue.take(item.id, recall) }
                            // The text goes back first, so a draft that cannot be saved leaves the message queued.
                            else if (session.canTakeQueued(index) &&
                                recall(ai.nuphos.android.data.AgentChatApi.QueueRecall(session.queued[index]))) session.removeQueued(index)
                        },
                        onSteer = { item -> queueScope.launch { serverQueue.sendIntoTurn(item.id) } },
                        onRemove = { item ->
                            val index = item.localIndex
                            if (index == null) queueScope.launch { serverQueue.take(item.id) } else session.removeQueued(index)
                        },
                        notices = if (serverQueue.error == null && serverQueue.recoveredText == null) null else ({
                            QueueNotices(serverQueue, onRefresh = { queueScope.launch { serverQueue.refresh() } }, onRestore = { serverQueue.restoreRecovered(recall) })
                        }),
                    )
                    val runtimeChipTitle = when {
                        session.isNew -> null
                        session.agentRuntime == null && session.runtimeDeviceLabel == null -> stringResource(R.string.agent_choose_runtime)
                        else -> ai.nuphos.android.model.RuntimeIdentity.detail(session.agentRuntime, session.runtimeDeviceLabel)
                    }
                    ChatComposer(
                        promptSuggestion = { session.promptSuggestion },
                        modelSettings = session.modelSettings,
                        followsBot = session.followsBot,
                        agentProvider = if (session.isNew) null else session.agentRuntime,
                        agentLabel = runtimeChipTitle,
                        agentDescription = runtimeChipTitle?.let { stringResource(R.string.composer_switch_runtime_label, it) },
                        agentEnabled = session.loaded && draftAuth.aiAllowed && !session.isStreaming &&
                            !session.runtimeTurnActive && !session.movingAgent,
                        onChooseAgent = if (session.isNew) null else ({ showAgent = true }),
                        recalledFiles = recalledFiles,
                        onRecalledFilesRestored = { recalledFiles = emptyList() },
                        slashCommands = session.runtimeObservation?.snapshot.let { snapshot ->
                            remember(snapshot, session.runtimeId) { SlashCommands.offered(snapshot, session.runtimeId) }
                        },
                        mentions = if (store.selectedTeam?.id != draftTeam) null else remember(store, draftTeam, sessionId) {
                            SessionMentionSource(draftTeam, sessionId) {
                                store.mentionableSessions(draftTeam)
                            }
                        },
                        // Mentioning a computer selects it, and a Task under a Bot has no selection of its own.
                        devices = if (!session.canManage || session.followsBot || store.selectedTeam?.id != draftTeam) null
                        else remember(store, session, draftTeam, store.workspaceRevision) {
                            DeviceMentionSource(draftTeam,
                                load = { store.mentionableComputers(draftTeam) },
                                pick = { device ->
                                    if (!session.canManage || store.selectedTeam?.id != draftTeam || !draftAuth.aiAllowed) false
                                    else DeviceMention.select(session.credentialAccess ?: ai.nuphos.android.model.CredentialSelection(), device)?.let {
                                        session.credentialAccess = it
                                        true
                                    } ?: false
                                },
                            )
                        },
                        draft = draft,
                        draftingEnabled = draft != null && draftAuth.aiAllowed && store.selectedTeam != null &&
                            session.loaded && session.loadError == null && !session.readOnly && !session.isArchived,
                        isStreaming = session.isStreaming && !session.isNative,
                        onSend = session::send,
                        canSubmit = session.canSubmit && session.uploadDraft == null,
                        sendQueues = session.sendQueues,
                        // iOS: `isStreaming` is the runtime's turn for a native runtime, and it takes a message
                        // unless the send would queue (ConversationView.swift:433-439).
                        runtimeTurnActive = session.runtimeTurnActive,
                        sendsDuringTurn = session.isNative && !session.sendQueues,
                        canSteer = session.canSteer,
                        rejectedSubmission = editing,
                        onRejectedRestored = { editing = null },
                        onStop = if (session.canCancel) session::stop else null,
                stopsRuntimeTurn = session.isNative,
                        showControls = session.canManage,
                        taskComposer = true,
                        selection = (session.credentialAccess ?: ai.nuphos.android.model.CredentialSelection())
                            .reaching(store.credentialCatalog),
                        onSelectionChange = session::updateCredentials,
                        mode = session.permissionMode,
                        onModeChange = session::updatePermissionMode,
                    )
                }
            }
        }
    }
    // The system navigation bar's strip is the canvas, not the transcript showing through below the composer.
    androidx.compose.foundation.layout.Spacer(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
        .windowInsetsBottomHeight(WindowInsets.navigationBars).background(chatCanvas))
    }

    }

    toolDetail?.let { part ->
        ToolDetailDialog(part, onDismiss = { toolDetail = null })
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun ChatRowView(
    row: ChatRow,
    session: ChatSession,
    onLink: (String) -> Unit,
    onOpenTool: (ChatPart.Tool) -> Unit,
    onSwitchRuntime: (() -> Unit)? = null,
    onOpenChannel: ((String) -> Unit)? = null,
    onEditRejected: () -> Unit = {},
    onOpenConnectors: (() -> Unit)? = null,
    onOpenQuestion: (String) -> Unit = {},
    questionFailures: Map<String, String> = emptyMap(),
) {
    when (row) {
        is ChatRow.Question -> Column {
            DecisionBubble(row.question) { onOpenQuestion(row.question.id) }
            questionFailures[row.question.id]?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
        is ChatRow.Timestamp -> TimestampLabel(row.date)
        is ChatRow.Event -> AgentEventRow(row, onLink, onOpenChannel) {
            UserAttachments(row.content, session, userRefs(row.content, session.canReadAttachments))
        }
        is ChatRow.Answered -> AnsweredLine(row, onLink)
        is ChatRow.User -> {
            val refs = userRefs(row, session.canReadAttachments)
            if (row.reactable) MessageActions(row.messageId, session, selectable = row.text.isNotEmpty()) { selecting ->
                UserMessageContent(row.sender, row.text, selectable = selecting, refs = refs) { UserAttachments(row, session, refs) }
            } else UserMessageContent(row.sender, row.text, refs = refs) { UserAttachments(row, session, refs) }
        }
        is ChatRow.AssistantText -> if (row.reactable || row.finished) MessageActions(
            messageId = row.messageId,
            session = session,
            selectable = !row.streaming && row.text.isNotBlank(),
            copyText = row.text.takeIf { !row.streaming && it.isNotBlank() },
            canReact = row.reactable,
            readAloud = if (row.finished) rememberReadAloudEntry(row.messageId, session.sessionId) { ReadAloudSource.reply(session.messages, row.messageId) } else null,
        ) { selecting ->
            MarkdownText(row.text, streaming = row.streaming, onLink = onLink, selectable = selecting)
        } else MarkdownText(row.text, streaming = row.streaming, onLink = onLink, selectable = !row.streaming && row.text.isNotBlank())
        is ChatRow.Downloads -> {
            val agents = LocalAgentStore.current
            val auth = LocalAuthSession.current
            val allowed = { session.canReadDownloads && auth.aiAllowed && agents.selectedTeam?.id == session.teamId }
            if (allowed()) TransferCard(
                ai.nuphos.android.model.TransferUpload(row.group.groupId, row.group.files.map { it.fileName }),
                { session.transferGroup(row.group.groupId) }, allowed(), allowed, compact = true, onLink = onLink)
        }
        is ChatRow.Reasoning -> ReasoningTile(row.part)
        is ChatRow.Tool -> {
            val reference = ai.nuphos.android.model.ThreadReference.from(row.part)
            val card = remember(row.part) { ai.nuphos.android.model.ToolCard.from(row.part) }
            if (row.part.secretRequest != null) SecretCard(row.part, session.reply(after = row.messageId), session)
            else if (row.part.isIntegrationRequest && !isAnswered(session.messages, row.part)) IntegrationCard(row.part, session, onOpenConnectors)
            else if (card != null) ToolCardView(card, onLink)
            else if (reference == null) ToolCallRow(row.part, row.canDecide, session, onOpenTool)
            else {
                val target = LocalAgentStore.current.conversations.firstOrNull { it.sessionId == reference.id }
                Surface(onClick = { onLink(SessionMention.link(session.teamId, reference.id)) },
                    shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainerLow) {
                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        ai.nuphos.android.ui.components.AgentAvatar(reference.id, target?.agentRuntime, 24.dp)
                        Column(Modifier.weight(1f)) {
                            Text(target?.displayTitle ?: reference.title ?: stringResource(R.string.chat_agent_fallback_title), maxLines = 1, style = MaterialTheme.typography.bodyMedium)
                            Text(reference.verb, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text("›", style = MaterialTheme.typography.titleMedium)
                    }
                }
            }
        }
        is ChatRow.ToolRun -> ToolRunGroup(row, session, onOpenTool)
        is ChatRow.Work -> WorkGroup(row) { child -> ChatRowView(child, session, onLink, onOpenTool, onSwitchRuntime, onOpenChannel, onEditRejected) }
        is ChatRow.Memory -> Surface(shape = androidx.compose.foundation.shape.CircleShape, color = MaterialTheme.colorScheme.surfaceContainer) {
            Row(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Outlined.Memory, contentDescription = null, modifier = Modifier.size(14.dp))
                Text(stringResource(R.string.chat_memory_updated), modifier = Modifier.padding(start = 6.dp), style = MaterialTheme.typography.labelMedium)
            }
        }
        is ChatRow.MemoryRecall -> MemoryRecallRow(
            row,
            MemoryRecallAccess(
                loaded = session.canShowRecall(row),
                allowed = LocalAuthSession.current.aiAllowed,
                originTeamId = session.teamId,
                selectedTeamId = LocalAgentStore.current.selectedTeam?.id,
            ),
        )
        is ChatRow.Activity -> Row(verticalAlignment = Alignment.CenterVertically) {
            if (!row.text.isNullOrEmpty()) ActivityText(row.text, row.live, style = IosText.footnote,
                color = if (row.live) MaterialTheme.colorScheme.secondary else LocalMuted.current)
            else if (row.live) NuphosSpinner(Modifier.size(20.dp))
        }
        is ChatRow.Hint -> Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(row.text, color = if (row.isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.bodySmall)
            val auth = LocalAuthSession.current
            val store = LocalAgentStore.current
            val context = androidx.compose.ui.platform.LocalContext.current
            val workspace = store.workspaceRevision
            val consent = AiAccess.revision
            val viewer = auth.user?.id
            val generation = auth.generation
            val valid = { auth.aiAllowed && session.readAllowed && store.selectedTeam?.id == session.teamId &&
                store.workspaceRevision == workspace && AiAccess.revision == consent && auth.generation == generation }
            val report = ChatRow.failureReport(row.id, session.messages)?.takeIf { valid() }
            val retry = session.failedTurn(viewer)?.takeIf { it.rowId == row.id && valid() }
            var copied by remember(row.id, report) { mutableStateOf(false) }
            if (retry != null || report != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (retry != null) NuphosTonalButton(onClick = { if (valid()) session.retryFailedTurn(auth.user?.id) },
                    modifier = Modifier.testTag("failed-turn-retry:${row.id}")) {
                    Icon(androidx.compose.ui.res.painterResource(R.drawable.failed_turn_retry), null, Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(R.string.failed_turn_retry))
                }
                if (report != null) NuphosTonalButton(onClick = copy@{
                    if (!valid()) return@copy
                    val current = ChatRow.failureReport(row.id, session.messages) ?: return@copy
                    (context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager)
                        .setPrimaryClip(android.content.ClipData.newPlainText(row.text, current))
                    copied = true
                }, modifier = Modifier.testTag("failed-turn-copy:${row.id}")) {
                    Icon(androidx.compose.ui.res.painterResource(if (copied) R.drawable.failed_turn_check else R.drawable.failed_turn_copy), null, Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text(stringResource(if (copied) R.string.failed_turn_copied else R.string.failed_turn_copy))
                }
            }
            // A signed-out agent the viewer can't sign in: whoever can is asked through their Inbox, as from the refused message.
            val switch = onSwitchRuntime?.takeIf { (session.runtimeBlock != null && row.isError) || row.id == "runtime-offline" }
            // A runtime that can't take the turn: moving the conversation is the way on.
            SignInAskButton(session, row, trailing = switch?.let { { SwitchRuntimeButton(it) } })
        }
        is ChatRow.Failed -> Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
            FailedSubmission(row, session.canRetryRejected, session::retryRejected, onEditRejected)
            // Refused because its agent is signed out: whoever can sign it in is asked, as from the error line.
            SignInAskButton(session, row)
        }
        is ChatRow.Reactions -> MessageReactionsRow(row, session)
        ChatRow.Bottom -> Spacer(Modifier.height(1.dp))
    }
}

/**
 * A message's reactions, under it on its side, as on Desktop: a row only once it has some, with the add
 * button at its end. The first one comes from a long press on the message ([MessageActions]).
 */
@Composable
private fun MessageReactionsRow(row: ChatRow.Reactions, session: ChatSession) {
    val viewer = LocalAuthSession.current.user?.let { ai.nuphos.android.model.Reactor("user", it.id, it.name) }
    val canReact = session.canReact && viewer != null
    val shown = session.reactionDrafts.shown(row.messageId, row.reactions)
    var picking by remember(row.messageId) { mutableStateOf(false) }
    val set = rememberReactionSetter { emoji, add -> viewer != null && session.react(row.messageId, emoji, viewer, add) }
    ReactionChips(shown, viewer, if (canReact) set else null, if (canReact) ({ picking = true }) else null,
        Modifier.fillMaxWidth(), alignEnd = row.mine)
    if (picking && viewer != null) ReactionPicker(onPick = { emoji ->
        picking = false
        // Picking one the viewer already gave keeps it: the chip takes it back.
        if (shown.none { it.emoji == emoji && it.reactedBy(viewer) }) set(emoji, true)
    }, onDismiss = { picking = false })
}

/**
 * A long press on a finished message opens its menu, as on a channel post: Add reaction, Copy (when provided),
 * and Select Text. Select Text enables text selection on the message so a long press picks a passage instead
 * of opening the menu, while quick taps still dispatch links/images and exit selection mode.
 */
@Composable
private fun MessageActions(
    messageId: String,
    session: ChatSession,
    selectable: Boolean,
    copyText: String? = null,
    /** The viewer may react; a read-only viewer still gets Read aloud, Copy and Select Text. */
    canReact: Boolean = true,
    /** Read aloud for a finished agent reply (#6007), first after Add reaction as on iOS. */
    readAloud: ReadAloudEntry? = null,
    content: @Composable (selecting: Boolean) -> Unit,
) {
    val viewer = LocalAuthSession.current.user?.let { ai.nuphos.android.model.Reactor("user", it.id, it.name) }
    val haptics = LocalHapticFeedback.current
    val context = androidx.compose.ui.platform.LocalContext.current
    var menu by remember(messageId) { mutableStateOf(false) }
    var picking by remember(messageId) { mutableStateOf(false) }
    var selecting by remember(messageId) { mutableStateOf(false) }
    val set = rememberReactionSetter { emoji, add -> viewer != null && session.react(messageId, emoji, viewer, add) }
    val add = stringResource(R.string.reactions_add)
    val selectText = stringResource(R.string.chats_select_text)
    val copy = stringResource(R.string.chats_copy)
    val readAloudLabel = stringResource(R.string.read_aloud)
    val stopReading = stringResource(R.string.read_aloud_stop)
    val copyToClipboard = {
        copyText?.let { text ->
            val clipboard = context.getSystemService(android.content.Context.CLIPBOARD_SERVICE) as android.content.ClipboardManager
            clipboard.setPrimaryClip(android.content.ClipData.newPlainText(copy, text))
        }
    }
    Box(Modifier
        .pointerInput(selecting) {
            if (selecting) {
                // While selecting, presses go to the words; a quick tap anywhere on the message ends it, as on a channel post.
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) { waitForUpOrCancellation(PointerEventPass.Initial) }
                    if (up != null) selecting = false
                }
            } else detectTapGestures(onLongPress = {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                menu = true
            })
        }
        .semantics {
            customActions = listOfNotNull(
                if (canReact) CustomAccessibilityAction(add) { picking = true; true } else null,
                readAloud?.let { entry -> CustomAccessibilityAction(if (entry.reading) stopReading else readAloudLabel) { entry.toggle(); true } },
                if (copyText != null) CustomAccessibilityAction(copy) { copyToClipboard(); true } else null,
                if (selectable) CustomAccessibilityAction(selectText) { selecting = true; true } else null,
            )
        }
        .testTag("message-actions:$messageId")) {
        content(selecting)
        NuphosMenu(expanded = menu, onDismissRequest = { menu = false }) {
            if (canReact) NuphosMenuItem(text = add,
                leadingIcon = { Icon(Icons.Outlined.AddReaction, null, tint = it) },
                onClick = { menu = false; picking = true }, modifier = Modifier.testTag("message-add-reaction"))
            readAloud?.let { ReadAloudMenuItem(it) { menu = false } }
            if (copyText != null) NuphosMenuItem(
                text = copy,
                leadingIcon = { Icon(painterResource(R.drawable.failed_turn_copy), null, Modifier.size(18.dp), tint = it) },
                onClick = { menu = false; copyToClipboard() },
                modifier = Modifier.testTag("message-copy-text"),
            )
            if (selectable) NuphosMenuItem(text = selectText, leadingIcon = { Icon(Icons.Outlined.TextFields, null, tint = it) },
                onClick = { menu = false; selecting = true }, modifier = Modifier.testTag("message-select-text"))
        }
    }
    if (picking && viewer != null) ReactionPicker(onPick = { emoji ->
        picking = false
        val shown = session.reactionDrafts.shown(messageId, session.messages.firstOrNull { it.id == messageId }?.reactions.orEmpty())
        // Picking one the viewer already gave keeps it: the chip takes it back.
        if (shown.none { it.emoji == emoji && it.reactedBy(viewer) }) set(emoji, true)
    }, onDismiss = { picking = false })
}

/** A message the server never took, in the transcript with the reason, as on iOS. */
@Composable
internal fun FailedSubmission(row: ChatRow.Failed, canRetry: Boolean, onRetry: () -> Unit, onEdit: () -> Unit) {
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceVariant,
            modifier = Modifier.testTag("failed-submission")) {
            Text(row.text, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.failed_message_not_sent), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.labelMedium)
            if (canRetry) NuphosTonalButton(onClick = onRetry, modifier = Modifier.testTag("failed-submission-retry")) { Text(stringResource(R.string.failed_turn_retry)) }
            NuphosTextButton(onClick = onEdit, modifier = Modifier.testTag("failed-submission-edit")) { Text(stringResource(R.string.failed_message_edit)) }
        }
        row.reason?.let { Text(it, color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.End) }
    }
}

/**
 * Asks whoever can sign the conversation's signed-out agent in, when the viewer can't; once asked, says so.
 * [trailing] sits beside the ask, and shows without it.
 */
@Composable
private fun SignInAskButton(session: ChatSession, row: ChatRow, trailing: (@Composable () -> Unit)? = null) {
    val runtimeId = session.runtimeId
    val agents = LocalAgentStore.current
    val signedOut = session.runtimeBlock?.signedOut == true
    if (AgentChatApi.asksSignIn(row, signedOut)) LaunchedEffect(runtimeId) { agents.refreshRuntimeDevices() }
    val askLabel = AgentChatApi.signInAsk(row, signedOut, runtimeId, agents.creationRuntimes, agents.agentDevices,
        agents.teams.firstOrNull { it.id == session.teamId }?.isAdministrator == true)
    val ask = session.signInAsk?.takeIf { askLabel != null && it.runtimeId == runtimeId }
    if (ask != null) Text(ask.status, color = MaterialTheme.colorScheme.outline, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.End)
    val asking = runtimeId?.takeIf { askLabel != null && ask?.asked != true }
    if (asking != null || trailing != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (asking != null && askLabel != null) {
            val scope = rememberCoroutineScope()
            NuphosFilledButton(onClick = { scope.launch { session.askSignIn(asking) } },
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
                Text(askLabel, style = MaterialTheme.typography.labelMedium)
            }
        }
        trailing?.invoke()
    }
}

/** What the turn is doing. A band of light moves across it while it's live, as on iOS. A Bot's chat says its work on it too. */
@Composable
internal fun ActivityText(
    text: String,
    live: Boolean,
    modifier: Modifier = Modifier,
    maxLines: Int = Int.MAX_VALUE,
    style: androidx.compose.ui.text.TextStyle = MaterialTheme.typography.bodySmall,
    color: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.onSurfaceVariant,
    tag: String? = "activity-live",
    /** How long the band takes to cross, in ms. */
    period: Int = 1400,
) {
    val base = color
    val overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis
    if (!live) { Text(text, modifier, style = style, color = base, maxLines = maxLines, overflow = overflow); return }
    val highlight = MaterialTheme.colorScheme.onSurface
    // Read only while drawing, so the band repaints each frame without recomposing the row.
    val band = rememberInfiniteTransition(label = "activity").animateFloat(
        initialValue = -0.3f, targetValue = 1.3f,
        animationSpec = androidx.compose.animation.core.infiniteRepeatable(
            androidx.compose.animation.core.tween(period, easing = androidx.compose.animation.core.LinearEasing)),
        label = "activity-band",
    )
    Text(text, color = base, style = style, maxLines = maxLines, overflow = overflow, modifier = modifier.then(if (tag != null) Modifier.testTag(tag) else Modifier)
        .graphicsLayer { compositingStrategy = androidx.compose.ui.graphics.CompositingStrategy.Offscreen }
        .drawWithContent {
            drawContent()
            val center = band.value * size.width
            val half = size.width * 0.15f
            drawRect(
                androidx.compose.ui.graphics.Brush.horizontalGradient(
                    0f to androidx.compose.ui.graphics.Color.Transparent, 0.5f to highlight, 1f to androidx.compose.ui.graphics.Color.Transparent,
                    startX = center - half, endX = center + half,
                ),
                blendMode = androidx.compose.ui.graphics.BlendMode.SrcAtop,
            )
        })
}

/** iOS system tint `.orange` in light and dark. */
private val dark @Composable get() = MaterialTheme.colorScheme.surface.luminance() < 0.5f
private val IosOrange @Composable get() = androidx.compose.ui.graphics.Color(if (dark) 0xFFFF9F0A else 0xFFFF9500)

/** The empty space above the composer's rounded card: the transcript can show through it. */
private val COMPOSER_TOP_MARGIN = 8.dp

/** Sender, attachments and text, the same 6 dp apart as iOS. A part that isn't there takes no space. */
@Composable
internal fun UserMessageContent(sender: MessageAttribution?, text: String, selectable: Boolean = true, refs: AttachmentRefState? = null, attachments: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp), horizontalAlignment = Alignment.End) {
        sender?.let { MessageSenderLabel(it) }
        attachments()
        if (text.isNotEmpty()) UserMessageBubble(text, selectable, refs)
    }
}

/** Inline pictures first, then uploads in order, as Desktop numbers them; an unnamed picture still counts. */
@Composable
private fun userRefs(row: ChatRow.User, canRead: Boolean): AttachmentRefState {
    // An upload this reader may not open gets no chip: its token stays as typed.
    val names = remember(row.images, row.imageNames, row.uploads, canRead) {
        List(row.images.size) { row.imageNames.getOrNull(it)?.takeIf { name -> refKind(name) == RefKind.Image } ?: "image.png" } +
            if (canRead) row.uploads.flatMap { it.names } else emptyList()
    }
    return rememberAttachmentRefs(names, row.text)
}

@Composable
private fun UserAttachments(row: ChatRow.User, session: ChatSession, refs: AttachmentRefState) {
    MessageImages(row.images, row.messageId, alignEnd = true, names = row.imageNames, refs = refs)
    if (row.uploads.isEmpty()) return
    if (!session.canReadAttachments) {
        Text(stringResource(R.string.composer_attachments_unavailable), style = MaterialTheme.typography.bodySmall)
    } else key(session) {
        ChannelFiles(row.uploads, mine = true, session::transferGroup, { session.canReadAttachments }, remember { TransferDownloads() },
            refs = refs, refOffset = row.images.size)
    }
}

/**
 * Thinking in the work trace: one muted line, "Thought for 12s" and the summary's first line, that opens to
 * the summary as written, in italics. Steps carry a kind icon and darker text, so the two read apart.
 */
@Composable
private fun ReasoningTile(part: ChatPart.Reasoning) {
    var expanded by remember { mutableStateOf(false) }
    val thinking = part.state == ChatPart.StreamState.Streaming
    val muted = LocalMuted.current
    val now by produceState(java.time.Instant.now(), thinking) {
        while (thinking) { tick(); value = java.time.Instant.now() }
    }
    val seconds = part.startedAt?.let { java.time.Duration.between(it, part.endedAt ?: now).seconds.toInt() } ?: 0
    val title = when {
        thinking && seconds > 0 -> stringResource(R.string.chat_reasoning_thinking_seconds, seconds)
        thinking -> stringResource(R.string.chat_reasoning_thinking)
        seconds > 0 -> stringResource(R.string.chat_reasoning_thought_seconds, seconds)
        else -> stringResource(R.string.chat_reasoning_thought)
    }
    val headline = remember(part.text) { ai.nuphos.android.model.ReasoningText.headline(part.text) }
    Column(Modifier.testTag("reasoning-tile")) {
        DisclosureLine(expanded, { expanded = !expanded }, Modifier.heightIn(min = TRACE_ROW_HEIGHT), spacing = 0.dp) {
            Icon(painterResource(R.drawable.chat_lucide_brain), null, Modifier.size(TRACE_ICON_SIZE), tint = muted)
            Row(Modifier.weight(1f).padding(start = TRACE_ICON_GAP), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                ActivityText(title, live = thinking, style = IosText.footnote, color = muted, maxLines = 1, tag = null)
                headline?.let { Text(it, Modifier.weight(1f, fill = false), style = IosText.footnote, color = muted.copy(alpha = 0.8f),
                    maxLines = 1, overflow = TextOverflow.Ellipsis) }
                DisclosureChevron(expanded)
            }
        }
        Fold(expanded) {
            SelectionContainer {
                Text(part.text, Modifier.fillMaxWidth().padding(start = TRACE_ICON_SIZE + TRACE_ICON_GAP, bottom = 6.dp),
                    style = IosText.footnote.copy(fontStyle = androidx.compose.ui.text.font.FontStyle.Italic), color = MaterialTheme.colorScheme.secondary)
            }
        }
    }
}

/**
 * The work trace's shared measures, as a compact timeline: a 26 dp line, a 14 dp icon and 8 dp to the label.
 * A tappable line still takes touches 48 dp tall, reaching over its neighbours rather than spacing them out.
 */
private val TRACE_ROW_HEIGHT = 26.dp
private val TRACE_ICON_SIZE = 14.dp
private val TRACE_ICON_GAP = 8.dp
private val TRACE_RAIL_SLOT = 16.dp

/** An open run's calls sit one step in, on a rail under the run's own icon, so it's clear where the run ends. */
private val TRACE_NEST_INDENT = 18.dp

/** A step's kind as a 16 dp icon, so a read, a command and an edit tell apart before their labels are read. */
private fun toolKindIcon(part: ChatPart.Tool): androidx.compose.ui.graphics.vector.ImageVector = when (part.kind) {
    ChatPart.Tool.Kind.Terminal -> Icons.Outlined.Terminal
    ChatPart.Tool.Kind.Read -> Icons.Outlined.Description
    ChatPart.Tool.Kind.Write, ChatPart.Tool.Kind.Edit -> Icons.Outlined.EditNote
    ChatPart.Tool.Kind.Search -> Icons.Outlined.Search
    ChatPart.Tool.Kind.Fetch -> Icons.Outlined.Language
    ChatPart.Tool.Kind.Todos, ChatPart.Tool.Kind.Plan -> Icons.Outlined.Checklist
    ChatPart.Tool.Kind.Task -> Icons.Outlined.AccountTree
    ChatPart.Tool.Kind.Memory -> Icons.Outlined.Memory
    ChatPart.Tool.Kind.Skill -> Icons.Outlined.AutoAwesome
    ChatPart.Tool.Kind.Question -> Icons.AutoMirrored.Outlined.HelpOutline
    ChatPart.Tool.Kind.Chart -> Icons.Outlined.BarChart
    ChatPart.Tool.Kind.Generic -> Icons.Outlined.Handyman
}

/** A failed or declined step keeps its row, with the state in place of the kind icon. */
@Composable
private fun StepIcon(part: ChatPart.Tool) {
    val failed = part.state == ChatPart.Tool.State.OutputError
    Icon(if (failed) Icons.Outlined.Error else toolKindIcon(part), null, Modifier.size(TRACE_ICON_SIZE),
        tint = if (failed) MaterialTheme.colorScheme.error else LocalMuted.current)
}

/** A step's seconds, right after its label in the muted colour, so a row is only as wide as what it says. */
@Composable
private fun TraceTime(text: String) {
    Text(text, Modifier.testTag("elapsed-badge"), style = IosText.caption2Mono,
        color = LocalMuted.current.copy(alpha = 0.8f), maxLines = 1, softWrap = false)
}

/**
 * One step of the work trace, the same for a lone call, a call in a run and a run's header: a 26 dp line,
 * a 14 dp kind icon, the label, its [time] right after it, then anything [after] such as a count.
 */
@Composable
private fun StepRow(
    label: String,
    live: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: @Composable () -> Unit,
    onClickLabel: String? = null,
    expanded: Boolean? = null,
    after: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {},
    time: @Composable () -> Unit = {},
) {
    val state = expanded?.let { stringResource(if (it) R.string.chat_expanded else R.string.chat_collapsed) }
    Row(modifier.fillMaxWidth().heightIn(min = TRACE_ROW_HEIGHT).clickable(onClickLabel = onClickLabel, onClick = onClick)
        .semantics(mergeDescendants = true) { state?.let { stateDescription = it } },
        verticalAlignment = Alignment.CenterVertically) {
        icon()
        Row(Modifier.weight(1f).padding(start = TRACE_ICON_GAP), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            ActivityText(label, live = live, modifier = Modifier.weight(1f, fill = false), style = IosText.footnote,
                color = MaterialTheme.colorScheme.secondary, maxLines = 1, tag = null)
            time()
            after()
        }
    }
}

/** A tappable line with a disclosure chevron, as iOS draws its folds: the row's own content and the chevron 6 dp apart. */
@Composable
private fun DisclosureLine(expanded: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, spacing: androidx.compose.ui.unit.Dp = 6.dp, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    val expandedState = stringResource(if (expanded) R.string.chat_expanded else R.string.chat_collapsed)
    Row(modifier.fillMaxWidth().clickable(onClickLabel = stringResource(if (expanded) R.string.chat_collapse else R.string.chat_expand), onClick = onClick)
        .semantics(mergeDescendants = true) { stateDescription = expandedState },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(spacing), content = content)
}

/** iOS: `chevron-right` at caption2 bold, turned a quarter when open, faint when closed. */
@Composable
private fun DisclosureChevron(expanded: Boolean) {
    val turn by androidx.compose.animation.core.animateFloatAsState(if (expanded) 90f else 0f, chevronSpec(), label = "chevron")
    Icon(painterResource(R.drawable.chat_lucide_chevron_right), null,
        Modifier.size(11.dp).graphicsLayer { rotationZ = turn; alpha = if (expanded) 0.6f else 0.35f }, tint = LocalMuted.current)
}

/** A 1 dp rail [railAt] from the start with the children [indent] in: by default the middle of a 16 dp slot, 24 dp in. */
private fun Modifier.railed(
    railAt: androidx.compose.ui.unit.Dp = TRACE_RAIL_SLOT / 2,
    indent: androidx.compose.ui.unit.Dp = TRACE_RAIL_SLOT + TRACE_ICON_GAP,
): Modifier = composed {
    val hairline = MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)
    drawBehind {
        val width = 1.dp.toPx()
        drawRect(hairline, topLeft = Offset(railAt.toPx() - width / 2, 0f), size = Size(width, size.height))
    }.padding(start = indent)
}

/** iOS `ElapsedBadge`: seconds a call has run, ticking while live; nothing while it waits for approval or after a denial. */
@Composable
private fun ElapsedBadge(part: ChatPart.Tool) {
    val start = part.startedAt ?: return
    if (part.state == ChatPart.Tool.State.ApprovalRequested || part.approval?.approved == false) return
    val end = part.completedAt
    if (end == null && part.isFinished) return
    val now by produceState(System.currentTimeMillis().toDouble(), end) {
        while (end == null) { tick(); value = System.currentTimeMillis().toDouble() }
    }
    val seconds = (((end ?: now) - start) / 1000).toInt().coerceAtLeast(0)
    TraceTime(stringResource(R.string.chat_duration_seconds, seconds))
}

/** iOS `ToolLineRow.label`: what the call is doing, on one line. */
@Composable
private fun toolLineLabel(part: ChatPart.Tool): String =
    if (part.state == ChatPart.Tool.State.InputStreaming)
        stringResource(if (part.command == null) R.string.chat_tool_preparing else R.string.chat_tool_preparing_command)
    else ChatRow.toolLineLabel(part.displayLabel)

/** iOS `ToolLineRow`: a call as one step row, label and elapsed time; tap for its input and output. */
@Composable
private fun ToolLineRow(part: ChatPart.Tool, canDecide: Boolean, session: ChatSession, onOpen: (ChatPart.Tool) -> Unit) {
    Column(Modifier.fillMaxWidth().foldSize(asked(part))) {
        StepRow(toolLineLabel(part), live = !part.isFinished && part.state != ChatPart.Tool.State.ApprovalRequested,
            onClick = { onOpen(part) }, modifier = Modifier.testTag("tool-line:${part.toolCallId}"),
            icon = { StepIcon(part) }, time = { ElapsedBadge(part) })
        if (part.state == ChatPart.Tool.State.ApprovalRequested) ApprovalActions(part, canDecide, session)
        else {
            val note = when {
                part.state == ChatPart.Tool.State.OutputDenied || part.approval?.approved == false -> stringResource(R.string.chat_tool_you_declined)
                part.approval?.approved == true -> stringResource(R.string.chat_tool_you_approved)
                else -> null
            }
            note?.let { Text(it, Modifier.padding(start = TRACE_ICON_SIZE + TRACE_ICON_GAP, bottom = 4.dp), style = IosText.caption,
                fontStyle = androidx.compose.ui.text.font.FontStyle.Italic, color = LocalMuted.current) }
        }
    }
}

/** A call that waits, or waited, on someone's approval. */
private fun asked(part: ChatPart.Tool) = part.approval != null || part.state == ChatPart.Tool.State.ApprovalRequested ||
    part.state == ChatPart.Tool.State.ApprovalResponded

/**
 * Waits one second of wall time. The wait runs off the composition's dispatcher, so a test clock
 * that skips ahead does not turn the ticker into an endless run of recompositions.
 */
private suspend fun tick() = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { kotlinx.coroutines.delay(1000) }

/** iOS `ApprovalActions`: Approve once or Deny, for the newest call waiting on someone; an older one says it waits. */
@Composable
private fun ApprovalActions(part: ChatPart.Tool, enabled: Boolean, session: ChatSession) {
    val reason = part.authorization?.get("reason")?.stringValue
    val body = MaterialTheme.colorScheme.secondary
    // The card hugs its content, as the iOS VStack does.
    Column(Modifier.background(IosOrange.copy(alpha = 0.08f), RoundedCornerShape(12.dp)).padding(12.dp)
        .testTag("approval-actions:${part.toolCallId}"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Icon(painterResource(R.drawable.chat_lucide_shield), null, Modifier.padding(top = 2.dp).size(12.dp), tint = body)
            Text(reason?.let { stringResource(R.string.chat_authorization_required_reason, it) } ?: stringResource(R.string.chat_authorization_required),
                style = IosText.footnote, color = body)
        }
        if (enabled) {
            val canAnswer = !session.readOnly && (if (session.isNative) session.canReply else session.canSubmit)
            val heading = MaterialTheme.colorScheme.primary
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                // iOS `DesignPrimaryButtonStyle`: 48 pt tall, 16 pt sides, radius 10, callout medium in the heading fill.
                NuphosFilledButton(onClick = { session.decide(part.toolCallId, ChatSession.ApprovalDecision.Once) }, enabled = canAnswer,
                    modifier = Modifier.heightIn(min = 48.dp).testTag("approve-once:${part.toolCallId}"), shape = NuphosRadius.button,
                    contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 16.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = heading, contentColor = MaterialTheme.colorScheme.surface,
                        disabledContainerColor = MaterialTheme.colorScheme.primaryContainer, disabledContentColor = LocalMuted.current)) {
                    Text(stringResource(R.string.approve_once), fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium)
                }
                // iOS `.bordered` at `.controlSize(.small)`: a 28 pt capsule with 10 pt sides and a tinted fill.
                // Material's Button holds 40 dp at least, so the capsule is drawn here.
                androidx.compose.material3.Surface(onClick = { session.decide(part.toolCallId, ChatSession.ApprovalDecision.Deny) },
                    enabled = canAnswer, shape = androidx.compose.foundation.shape.CircleShape,
                    color = heading.copy(alpha = if (canAnswer) 0.12f else 0.06f),
                    contentColor = if (canAnswer) heading else LocalMuted.current,
                    modifier = Modifier.testTag("deny:${part.toolCallId}")) {
                    Box(Modifier.heightIn(min = 28.dp).padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                        Text(stringResource(R.string.deny), style = IosText.footnote.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Medium))
                    }
                }
            }
        } else Text(stringResource(R.string.chat_approval_waiting_newer), style = IosText.caption, color = LocalMuted.current)
    }
}

/**
 * iOS `ToolCallRow`: a call that stands on its own. It is the same step row as a call in a run; only a
 * call that waits for approval or failed keeps the tinted card with its command.
 */
@Composable
private fun ToolCallRow(part: ChatPart.Tool, canDecide: Boolean, session: ChatSession, onOpen: (ChatPart.Tool) -> Unit) {
    val tint = when (part.state) {
        ChatPart.Tool.State.ApprovalRequested -> IosOrange
        ChatPart.Tool.State.OutputError -> MaterialTheme.colorScheme.error
        else -> null
    }
    val shape = RoundedCornerShape(12.dp)
    val asking = part.state == ChatPart.Tool.State.ApprovalRequested
    Column(Modifier.fillMaxWidth().foldSize(asked(part)).testTag("tool-call:${part.toolCallId}"), verticalArrangement = Arrangement.spacedBy(if (tint == null) 0.dp else 10.dp)) {
        if (tint == null) StepRow(toolLineLabel(part), live = !part.isFinished, onClick = { onOpen(part) },
            icon = { StepIcon(part) }, time = { ElapsedBadge(part) })
        else Column(Modifier.padding(vertical = 4.dp).fillMaxWidth().clip(shape).background(tint.copy(alpha = 0.10f))
            .border(1.dp, tint.copy(alpha = 0.18f), shape)
            .clickable { onOpen(part) }.padding(horizontal = 12.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(if (tint == IosOrange) Icons.Outlined.PanTool else Icons.Outlined.Error, null, tint = tint, modifier = Modifier.size(TRACE_ICON_SIZE))
                Text(toolLineLabel(part), Modifier.weight(1f), style = IosText.subheadline.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Medium),
                    color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                ElapsedBadge(part)
            }
            part.command?.let {
                Text(it, maxLines = 3, overflow = TextOverflow.Ellipsis, style = IosText.caption,
                    fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace, color = MaterialTheme.colorScheme.secondary)
            }
        }
        if (asking) ApprovalActions(part, canDecide, session)
        else {
            val trigger = part.authorization?.get("triggeredBy")
            val note = when {
                part.state == ChatPart.Tool.State.ApprovalResponded || (part.approval?.approved == true && part.isFinished) -> stringResource(R.string.chat_tool_you_approved)
                part.state == ChatPart.Tool.State.OutputDenied || part.approval?.approved == false -> stringResource(R.string.chat_tool_you_denied)
                part.authorization?.get("decision")?.stringValue == "allow" -> when (trigger?.get("kind")?.stringValue) {
                    "read_only" -> stringResource(R.string.chat_tool_auto_read_only)
                    "bypass" -> stringResource(R.string.chat_tool_auto_bypass)
                    "prior_grant" -> stringResource(R.string.chat_tool_auto_prior_grant)
                    "rule" -> stringResource(R.string.chat_tool_auto_rule, trigger["description"]?.stringValue.orEmpty())
                    "judge" -> stringResource(R.string.chat_tool_auto_judge, trigger["reason"]?.stringValue ?: stringResource(R.string.chat_tool_judged_safe))
                    else -> null
                }
                else -> null
            }
            note?.let { Text(it, Modifier.padding(start = if (tint == null) TRACE_ICON_SIZE + TRACE_ICON_GAP else 4.dp, bottom = 8.dp),
                style = IosText.caption, color = LocalMuted.current) }
        }
        part.planId?.let { InlinePlanCard(it, session) }
    }
}

/**
 * iOS `ToolRunView`: a run of calls as one line, the latest call's label, its elapsed time and the
 * count. It opens to list them and the thinking between, and opens itself for a call waiting on approval.
 */
@Composable
private fun ToolRunGroup(row: ChatRow.ToolRun, session: ChatSession, onOpenTool: (ChatPart.Tool) -> Unit) {
    val calls = row.rows.filterIsInstance<ChatRow.Tool>()
    val latest = calls.lastOrNull()?.part ?: return
    val waiting = latest.state == ChatPart.Tool.State.ApprovalRequested
    // A new authorization request overrides whatever was folded.
    var userOpen by remember(row.id, if (waiting) latest.toolCallId else null) { mutableStateOf<Boolean?>(null) }
    val open = userOpen ?: waiting
    Column(Modifier.testTag("tool-run:${row.id}")) {
        StepRow(toolLineLabel(latest), live = !latest.isFinished && !waiting, onClick = { userOpen = !open },
            onClickLabel = stringResource(if (open) R.string.chat_collapse else R.string.chat_expand), expanded = open,
            icon = { StepIcon(latest) },
            after = {
                if (calls.size > 1) Text(pluralStringResource(R.plurals.chat_tool_run_calls, calls.size, calls.size),
                    style = IosText.footnote, color = LocalMuted.current, maxLines = 1, softWrap = false)
                DisclosureChevron(open)
            },
            time = { ElapsedBadge(latest) })
        // The calls hang one step in from the header, on a rail down from its icon, inside "Worked for" too.
        Fold(open, instant = row.rows.size > NuphosMotion.LONG_FOLD_ROWS) {
            Column(Modifier.railed(railAt = TRACE_ICON_SIZE / 2, indent = TRACE_NEST_INDENT)) {
                row.rows.forEach { child ->
                    key(child.id) {
                        when (child) {
                            is ChatRow.Tool -> ToolLineRow(child.part, child.canDecide, session, onOpenTool)
                            is ChatRow.Reasoning -> ReasoningTile(child.part)
                            else -> Unit
                        }
                    }
                }
            }
        }
    }
}

/**
 * iOS `WorkGroup`: the turn's finished work folded under a "Worked for Xs" chapter rule. Open, its steps
 * sit on one rail 24 dp in, edge to edge in their 26 dp lines (an open run's calls one step further), anything else 6 dp apart.
 */
@Composable
private fun WorkGroup(row: ChatRow.Work, content: @Composable (ChatRow) -> Unit) {
    var expanded by remember(row.id) { mutableStateOf(false) }
    val muted = LocalMuted.current
    Column(Modifier.testTag("work-group")) {
        DisclosureLine(expanded, { expanded = !expanded }, Modifier.heightIn(min = 44.dp)) {
            Text(row.title, style = IosText.footnote, color = muted, maxLines = 1)
            DisclosureChevron(expanded)
            Box(Modifier.padding(start = 6.dp).weight(1f).height(1.dp).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.08f)))
        }
        Fold(expanded, instant = row.rows.size > NuphosMotion.LONG_FOLD_ROWS) {
            Column(Modifier.fillMaxWidth().railed()) {
                row.rows.forEach { child ->
                    key(child.id) {
                        val step = child is ChatRow.Reasoning || child is ChatRow.ToolRun || child is ChatRow.Tool
                        Box(Modifier.padding(vertical = if (step) 0.dp else 6.dp)) { content(child) }
                    }
                }
            }
        }
    }
}

/** iOS `TimestampLabel` (ConversationView.swift:833-842): centred caption in the muted colour, 4 below the row above. */
@Composable
internal fun TimestampLabel(date: java.time.Instant) {
    Text(
        ChatTime.label(date),
        style = IosText.caption,
        color = LocalMuted.current,
        modifier = Modifier.fillMaxWidth().padding(top = 4.dp).testTag("transcript-timestamp"),
        textAlign = TextAlign.Center,
    )
}

/** iOS `UserBubble` (ConversationView.swift:609-672): `Theme.bubble` (sunken), radius 18, 16 by 12 inside. */
@Composable
internal fun UserMessageBubble(text: String, selectable: Boolean = true, refs: AttachmentRefState? = null) {
    var expanded by remember(text) { mutableStateOf(false) }
    val preview = remember(text) { MessagePreview.head(text) }
    val folded = preview != null && !expanded
    val chips = if (refs == null) emptyMap() else attachmentChips(refs, MaterialTheme.colorScheme.surface)
    fun words(shown: String) = refs?.annotate(shown) ?: AnnotatedString(shown)
    Surface(
        modifier = Modifier.padding(start = 56.dp).widthIn(max = 640.dp).testTag("user-bubble"),
        shape = RoundedCornerShape(18.dp),
        // iOS `Theme.sunken`.
        color = MaterialTheme.colorScheme.primaryContainer,
    ) {
        // Only a long message changes size, when "Show more" opens or closes it.
        Column(Modifier.foldSize(preview != null, NuphosMotion.BUBBLE_SETTLE).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Selection must never copy an abbreviated preview as the full message.
            if (folded) Text(words(preview.orEmpty()), color = MaterialTheme.colorScheme.onSurface, inlineContent = chips)
            else if (selectable) SelectionContainer(Modifier.testTag("user-selectable")) { Text(words(text), color = MaterialTheme.colorScheme.onSurface, inlineContent = chips) }
            else Text(words(text), color = MaterialTheme.colorScheme.onSurface, inlineContent = chips)
            // iOS: a plain button, footnote (13) medium in the muted colour, no larger than its words.
            if (preview != null) Text(
                if (expanded) stringResource(R.string.chat_show_less) else stringResource(R.string.chat_show_more),
                style = IosText.footnote.copy(fontWeight = FontWeight.Medium),
                color = LocalMuted.current,
                modifier = Modifier.testTag("user-bubble-toggle")
                    .clickable(role = androidx.compose.ui.semantics.Role.Button) { expanded = !expanded },
            )
        }
    }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
private fun ToolDetailDialog(part: ChatPart.Tool, onDismiss: () -> Unit) {
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss,
        sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.9f).verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            NuphosSheetHeader(part.displayLabel, modifier = Modifier.outsetHorizontally(20.dp), actions = { NuphosSheetTextAction(stringResource(R.string.done), ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), emphasized = true) })
            Text(when (part.state) {
                ChatPart.Tool.State.OutputAvailable -> stringResource(R.string.chat_tool_state_completed)
                ChatPart.Tool.State.OutputError -> stringResource(R.string.chat_tool_state_failed)
                ChatPart.Tool.State.OutputDenied -> stringResource(R.string.chat_tool_state_denied)
                ChatPart.Tool.State.ApprovalRequested -> stringResource(R.string.chat_authorization_required)
                else -> stringResource(R.string.chat_tool_state_pending)
            }, style = MaterialTheme.typography.labelLarge)
            for ((label, content) in listOf(
                stringResource(R.string.chat_tool_input) to (part.input?.takeUnless { it.isNull }?.prettyPrinted ?: part.inputText.takeIf { it.isNotBlank() } ?: stringResource(R.string.chat_tool_no_input)),
                stringResource(R.string.chat_tool_output) to (part.output?.takeUnless { it.isNull }?.prettyPrinted ?: if (part.state == ChatPart.Tool.State.OutputDenied) stringResource(R.string.chat_tool_execution_denied) else stringResource(R.string.chat_tool_no_output)),
            )) {
                Text(label, style = MaterialTheme.typography.titleSmall)
                androidx.compose.foundation.text.selection.SelectionContainer {
                    Text(content, style = MaterialTheme.typography.bodySmall, fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace)
                }
            }
            part.errorText?.takeIf { it.isNotBlank() }?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }
}

/** Opens the runtime sheet, which moves this conversation to the runtime chosen. */
@Composable
internal fun SwitchRuntimeButton(onClick: () -> Unit) {
    NuphosTonalButton(onClick = onClick, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp)) {
        Text(stringResource(R.string.chat_switch_runtime), style = MaterialTheme.typography.labelMedium)
    }
}
