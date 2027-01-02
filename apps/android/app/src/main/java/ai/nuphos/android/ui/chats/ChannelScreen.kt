package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.model.linkAttachmentRefs
import ai.nuphos.android.model.splitAtTables
import ai.nuphos.android.model.TextSegment
import ai.nuphos.android.ui.components.NuphosFadeEdge
import ai.nuphos.android.ui.components.nuphosBackdropSource
import ai.nuphos.android.ui.components.nuphosClearOfTopBar
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.ui.components.NuphosScaffold
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.togetherWith
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Pause
import androidx.compose.material.icons.automirrored.outlined.Reply
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.TextFields
import androidx.compose.material.icons.outlined.AddReaction
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.session.BotQuestion
import androidx.compose.ui.layout.ContentScale
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import kotlinx.coroutines.withTimeoutOrNull
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.material.icons.outlined.Cancel
import androidx.compose.ui.semantics.Role
import ai.nuphos.android.ui.theme.LocalAttention
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.BorderStroke
import androidx.compose.ui.text.TextStyle
import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.NuphosRadius
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import ai.nuphos.android.model.BotChatFallback
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.model.EntityRef
import ai.nuphos.android.model.ResolvedEntity
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.ui.chat.ActivityText
import ai.nuphos.android.ui.chat.ConversationTriggersSheet
import ai.nuphos.android.model.ChannelPostJump
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelItem
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.ChannelReply
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.ChatTime
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ToolCard
import java.time.Instant
import ai.nuphos.android.model.botFace
import ai.nuphos.android.model.TransferUpload
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.ChannelSearch
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.components.containsMarkdownTable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.launch
import kotlin.math.abs
import ai.nuphos.android.R
import ai.nuphos.android.livevoice.LiveVoiceSession
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.components.NuphosMenu

/**
 * A chat opened from the list, a link or a notification. It never runs an agent turn. [onboarding]: this
 * is the first Bot's chat the cloud tour set up, which offers its picked connectors above the composer.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChannelScreen(
    sessionId: String,
    onBack: () -> Unit,
    onLink: (String) -> Unit,
    onOpenTask: ((String) -> Unit)? = null,
    onboarding: ai.nuphos.android.data.OnboardingBotChat? = null,
) {
    val store = LocalAgentStore.current
    val auth = LocalAuthSession.current
    val teamId = store.selectedTeam?.id
    val session = remember(store, teamId, store.workspaceRevision, AiAccess.revision, sessionId) { store.channelSession(sessionId) }
    if (session == null) { LaunchedEffect(Unit) { onBack() }; return }
    // Read aloud plays only while this chat is on screen and the app is in the foreground.
    ai.nuphos.android.ui.chat.ReadAloudLifecycle(session.channelId)
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // Only while on screen and in the foreground: polled every 4 s like Desktop and iOS, and read
    // up to its newest activity. Coming back reads it at once and marks what arrived meanwhile.
    // One opened at an older message is read once its reader gets down to the newest.
    LaunchedEffect(session, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            launch { session.poll() }
            snapshotFlow { Triple(session.activitySeq, session.reads, ChannelPostJump.isBehind(session.channelId)) }.collect { (_, _, behind) ->
                if (!behind) session.readUpToNewest { seq -> store.markChannelRead(session.teamId, session.channelId, seq) }
            }
        }
    }
    LeaveJump(session.channelId, lifecycle)
    val viewerId = auth.user?.id
    // Which of this chat's agents are in a turn, checked every 3 s, only while on screen.
    LaunchedEffect(store, session, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                store.loadAgentTurns(session.agents.map { it.sessionId })
                delay(3_000)
            }
        }
    }
    // The work line follows a read of the chat that started after the change and succeeded. An agent posts
    // before its turn ends, so its reply and the end of its line arrive together, never the line's end first.
    // A turn held on a question or a tool approval shows none: its card answers it.
    var typing by remember(session) { mutableStateOf(emptyList<ChannelAgent>()) }
    val inTurn = session.agents.filter {
        val turn = store.agentRuntime(it)
        RuntimeObservation.typingIn(turn, session.channelId) && !RuntimeObservation.holdsRequest(turn)
    }
    LaunchedEffect(session, lifecycle, inTurn.map { it.sessionId }) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (inTurn.map { it.sessionId } != typing.map { it.sessionId }) {
                if (session.refresh(force = true)) typing = inTurn else delay(ChannelSession.POLL_MS)
            }
        }
    }
    // A Bot's chat opens the Bot's desktop: its session, read and gated as on its Task screen.
    val botFace = session.faces.botFace?.takeIf { it.id == session.botId }
    // Seeded from the Bot's row when the list has it, so its details say what it runs before the
    // Bot's own read lands, and if that read fails.
    val bot = remember(store, botFace?.id) {
        botFace?.let { face -> store.session(face.id, face.name).also { s -> store.botRow(face.id)?.let(s::seedFromListRow) } }
    }
    val taskWorkspace = store.workspaceRevision
    val taskConsent = AiAccess.revision
    val canOpenTask = botFace != null && auth.aiAllowed &&
        ((viewerId != null && session.agents.any { it.sessionId == botFace.id && it.ownerId == viewerId }) || bot?.readAllowed == true)
    LaunchedEffect(bot, lifecycle) {
        if (bot == null) return@LaunchedEffect
        if (bot.needsLoad) bot.load()
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { bot.pollWhileIdle() }
    }
    // Opens a Task over this chat, so Back returns here.
    fun openTask(id: String) {
        if (onOpenTask != null && auth.aiAllowed && AiAccess.revision == taskConsent && store.workspaceRevision == taskWorkspace &&
            store.selectedTeam?.id == session.teamId) onOpenTask(id)
    }
    // A to-do, Inbox card or Trigger a post named, open over the chat (#6602).
    var shownEntity by remember(session) { mutableStateOf<ResolvedEntity?>(null) }
    // An object a post names opens where it lives, once read and only if the viewer may see it.
    val openLink: (String) -> Unit = { url ->
        val ref = EntityRef.from(url)
        if (ref == null) onLink(url)
        else session.entities[ref]?.takeIf { it.opens }?.let { if (ref.kind == EntityRef.Kind.thread) openTask(ref.id) else shownEntity = it }
    }
    // The Bot's own Task, opened from the title bar and its details card alike, under one visibility check.
    val openBotTask: (() -> Unit)? = if (canOpenTask && onOpenTask != null && bot != null) {
        { openTask(bot.sessionId) }
    } else null
    // What the Bot dispatched, and the state of conversations its posts link, come from the Tasks list,
    // read again while the chat is on screen; a group chat that links one reads it too.
    val linksConversations = session.posts.any { PostLinks.linksAny(it.text) }
    LaunchedEffect(store, botFace?.id, linksConversations, lifecycle) {
        if (botFace == null && !linksConversations) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                store.reload()
                delay(10_000)
            }
        }
    }
    val tasks = botFace?.let { store.tasks(under = it.id, teamId = session.teamId) }.orEmpty()
    // A Bot whose computer is a paused Box its owner can resume: a post wakes it first, as on iOS (ChannelView.swift:42-50).
    val botPresence = session.agents.firstOrNull { it.sessionId == session.botId }?.presence?.state
    val ownsBot = viewerId != null && session.agents.any { it.sessionId == session.botId && it.ownerId == viewerId }
    LaunchedEffect(store, session.botId, botPresence) {
        if (session.botId != null && botPresence != null) store.refreshRuntimeDevices()
    }
    val pausedBox = ChannelWake.pausedBox(botPresence, ownsBot && store.selectedTeam?.id == session.teamId, bot?.runtimeId,
        store.creationRuntimes, store.agentDevices)
    var detailsOpen by remember(session.channelId) { mutableStateOf(false) }
    // The Bot's inbox, over its chat: its count sits beside the name, never under it (#6496).
    var cardOrder by remember(session.channelId) { mutableStateOf(emptyList<String>()) }
    val draftState = key(session.channelId) { rememberSaveableStateHolder() }
    val inboxOpen = cardOrder.isNotEmpty()
    val pending = session.questions.size
    val inboxScope = rememberCoroutineScope()
    // The Bot's own agent list: from its details, or from the offline strip, as on its Task screen.
    var switchingBot by remember(bot) { mutableStateOf<ai.nuphos.android.session.ChatSession?>(null) }
    // One of your Bots tapped among a group chat's members: its details open over the chat once the members
    // have gone, as iOS (ChannelView.swift:87-90, 216-221).
    var memberBotId by remember(session.channelId) { mutableStateOf<String?>(null) }
    val memberBot = remember(store, memberBotId) {
        memberBotId?.let { id ->
            store.session(id, session.agents.firstOrNull { it.sessionId == id }?.title.orEmpty())
                .also { s -> store.botRow(id)?.let(s::seedFromListRow) }
        }
    }
    LaunchedEffect(memberBot) { if (memberBot?.needsLoad == true) memberBot.load() }
    var showMembers by remember(session.channelId) { mutableStateOf(false) }
    val members = remember(session, auth.token) { auth.token?.let { ai.nuphos.android.session.ChannelMembers(ai.nuphos.android.session.ChannelMembers.Api(it, session.teamId, session), viewerId) { session.ownerId ?: if (session.isOwner) viewerId else null } } }
    val leftNotice = stringResource(R.string.chats_members_left, session.title)
    var search by remember(session.channelId) { mutableStateOf<ChannelSearch?>(null) }
    search?.let { found ->
        ChannelSearchSheet(found, onPick = { id ->
            session.showOlder(found.postsAround(id))
            ChannelPostJump.pending[session.channelId] = id
            search = null
        }) { search = null }
    }
    if (showMembers && members != null) ChannelMembersSheet(members, session.title, session.agents, viewerId,
        yourBots = store.addableBots,
        teamName = store.selectedTeam?.name, canSend = !session.readOnly,
        onLeft = { showMembers = false; store.notice = leftNotice; onBack() },
        onOpenBot = { id -> showMembers = false; memberBotId = id }) { showMembers = false }
    val quotas = ai.nuphos.android.ui.agent.rememberRuntimeQuotas(auth.token, session.teamId)
    var desktopBot by remember(session.channelId, store.workspaceRevision) { mutableStateOf<ai.nuphos.android.session.ChatSession?>(null) }
    var editingBot by remember(session.channelId) { mutableStateOf<ai.nuphos.android.session.ChatSession?>(null) }
    // The Bot's details: this chat's own Bot, or one of yours from a group chat's members.
    val shown = if (detailsOpen) bot else memberBot
    if (shown != null && auth.token != null) {
        val own = shown === bot
        val agent = session.agents.firstOrNull { it.sessionId == shown.sessionId }
        val faces = if (own) session.faces else listOfNotNull(agent?.let {
            ai.nuphos.android.model.ChatFace(it.sessionId, it.title, agent = ai.nuphos.android.model.ChatFace.Agent(it.avatar, it.provider, it.avatarBackground))
        })
        val title = if (own) session.title else agent?.title ?: shown.title
        // A group chat's Bot is listed as openable only when it is yours, and so is its Task.
        val openShown: (() -> Unit)? = if (own) openBotTask
            else if (onOpenTask != null && auth.aiAllowed && viewerId != null && agent?.ownerId == viewerId) { { openTask(shown.sessionId) } } else null
        val ownsShown = shown.loaded && shown.loadError == null && shown.isOwner && !shown.readOnly && auth.aiAllowed
        val openDesktopShown: (() -> Unit)? = if (shown.canOpenDesktop) { { desktopBot = shown } } else null
        val close = { detailsOpen = false; memberBotId = null }
        ai.nuphos.android.ui.chat.TaskSummarySheet(shown, auth.token!!, if (own) tasks else store.tasks(under = shown.sessionId, teamId = session.teamId),
            allowed = { auth.aiAllowed && store.selectedTeam?.id == session.teamId },
            onOpen = { id -> close(); openTask(id) },
            onDismiss = close,
            onLink = onLink,
            lead = {
                BotDetailsCard(
                    faces = faces,
                    title = title,
                    openTask = openShown?.let { open -> { close(); open() } },
                    openDesktop = openDesktopShown?.let { open -> { close(); open() } },
                    onEdit = if (ownsShown) { { editingBot = shown } } else null,
                )
                BotRuntimeCard(session, shown, quotas, onSwitchAgent = { close(); switchingBot = shown })
            },
            access = {
                BotAccessCard(shown)
            },
            canManage = shown.canManage,
            listsGuestChats = ownsShown)
    }
    val editing = editingBot
    val pickableFaces by produceState<Set<String>?>(null, editing?.sessionId) { if (editing != null) value = store.pickableFaces() }
    if (editing != null && auth.token != null) {
        val editingOwn = editing === bot
        val editingAgent = session.agents.firstOrNull { it.sessionId == editing.sessionId }
        val editingRow = store.botRow(editing.sessionId)
        val editingTitle = editingRow?.title?.takeIf { it.isNotBlank() } ?: if (editingOwn) session.title else editingAgent?.title ?: editing.title
        val editingAvatar = editingRow?.avatar ?: editingAgent?.avatar ?: ""
        val editingBackground = editingRow?.avatarBackground ?: editingAgent?.avatarBackground
        EditBotSheet(
            botId = editing.sessionId,
            title = editingTitle,
            avatar = editingAvatar,
            background = editingBackground,
            instructions = editingRow?.instructions,
            pickable = pickableFaces,
            onUploadPhoto = { image ->
                store.uploadBotPhoto(editing.sessionId, image).also { session.refresh(force = true) }
            },
            onSave = { nextTitle, nextFace, nextInstructions ->
                store.saveBot(editing.sessionId, nextTitle, nextFace, nextInstructions)
                session.refresh(force = true)
            },
            onDismiss = { editingBot = null },
        )
    }
    // Posts never carry the Bot's tool calls, so what it made comes from its own conversation,
    // already read and polled above, and only for a viewer who may open it.
    val botMessages = if (canOpenTask) bot?.messages.orEmpty() else emptyList()
    val cards = remember(botMessages) { botMessages.flatMap { message ->
        message.parts.filterIsInstance<ChatPart.Tool>().mapNotNull { part ->
            ToolCard.from(part)?.let { card ->
                (part.completedAt?.let { Instant.ofEpochMilli(it.toLong()) } ?: message.createdAt ?: Instant.MIN) to card
            }
        }
    } }
    val botId = botFace?.id
    val fallbackBot = if (session.loaded && session.loadError == null && botId != null) {
        val botRow = store.botRow(botId)
        val descendants = BotChatFallback.descendants(botId, store.conversations)
        val showFallback = BotChatFallback.shouldShow(
            botId = botId,
            channelId = session.channelId,
            botRow = botRow,
            botRuntime = store.agentRuntime(botId),
            botPresenceState = botPresence,
            descendants = descendants,
            runtimeOf = { store.agentRuntime(it.sessionId) },
            taskStateOf = store::taskState,
            hasLiveTyping = typing.isNotEmpty() || inTurn.isNotEmpty(),
            hasBottomRunningTaskCard = BotChatFallback.hasBottomRunningTaskCard(session.posts, session.entities),
            isWaking = session.wakingPostId != null || session.wakeFailed,
        )
        if (showFallback) {
            session.agents.firstOrNull { it.sessionId == botId }
                ?: ChannelAgent(
                    sessionId = botId,
                    title = botRow?.displayTitle?.takeIf { it.isNotBlank() } ?: session.title,
                    provider = botRow?.agentRuntime,
                    avatar = botRow?.avatar ?: botFace.agent?.avatar,
                    avatarBackground = botRow?.avatarBackground ?: botFace.agent?.avatarBackground,
                )
        } else null
    } else null
    // A live voice call speaks the Bot's replies: its posts wait until the call ends, and the typing line is the call bar's.
    val voice = rememberLiveVoiceCall(session)
    val voiceActive = voice.active
    val (shownPosts, held) = LiveVoiceSession.partitionPosts(session.posts, voice.call?.baselinePostIds.orEmpty(), voiceActive)
    val items = ChannelPost.items(shownPosts, session.events, if (voiceActive) emptyList() else typing, session.questions + session.open.answeredCards.values, cards,
        fallback = if (voiceActive) null else fallbackBot) + if (held > 0) listOf(ChannelItem.VoiceTranscriptHeld) else emptyList()
    val switching = switchingBot
    if (switching != null && auth.token != null && auth.aiAllowed) {
        val workspaceRevision = store.workspaceRevision
        ai.nuphos.android.ui.chat.ConversationAgentSheet(switching, auth.token!!, quotas,
            isCurrent = { auth.aiAllowed && store.workspaceRevision == workspaceRevision && store.selectedTeam?.id == session.teamId },
            onDismiss = { switchingBot = null })
    }
    ai.nuphos.android.desktop.ConversationDesktopLayout(desktopBot ?: bot, store, desktopBot != null, onClose = { desktopBot = null }) {
    val canvas = LocalChatCanvas.current
    // The transcript runs under the translucent bar, as it does under iOS's navigation bar.
    NuphosScaffold(
        // The inbox panel floats over the chat in the same window, so the chat leaves the accessibility tree while it is open.
        modifier = if (inboxOpen) Modifier.clearAndSetSemantics {} else Modifier,
        containerColor = canvas,
        topBar = {
            ai.nuphos.android.ui.components.NuphosTopBar(
                background = canvas,
                softEdge = true,
                navigation = { ai.nuphos.android.ui.components.NuphosBackButton(onClick = onBack, contentDescription = stringResource(R.string.chats_back)) },
                actions = {
                    // One ⋯ for search, the Bot's own Task and its desktop, as on iOS. The Dock opens from Work tools in the Task's own menu.
                    val canDesktop = bot?.canOpenDesktop == true
                    Box {
                        var more by remember { mutableStateOf(false) }
                        ai.nuphos.android.ui.components.NuphosMoreButton(onClick = { more = true }, contentDescription = stringResource(R.string.chats_more_actions),
                            modifier = Modifier.testTag("chat-more"))
                        NuphosMenu(expanded = more, onDismissRequest = { more = false }) {
                            NuphosMenuItem(text = stringResource(R.string.chats_search),
                                leadingIcon = { Icon(painterResource(R.drawable.members_search), null, Modifier.size(18.dp), tint = it) },
                                onClick = { more = false; search = session.search() }, modifier = Modifier.testTag("chat-search"), enabled = session.loaded)
                            if (openBotTask != null) NuphosMenuItem(text = stringResource(R.string.chat_task_fallback_title),
                                leadingIcon = { Icon(painterResource(R.drawable.bot_task), null, Modifier.size(18.dp), tint = it) },
                                onClick = { more = false; openBotTask() }, modifier = Modifier.testTag("chat-bot-task"))
                            if (canDesktop) NuphosMenuItem(text = stringResource(R.string.chats_desktop),
                                leadingIcon = { Icon(painterResource(R.drawable.dock_lucide_monitor), null, Modifier.size(18.dp), tint = it) },
                                onClick = { more = false; desktopBot = bot }, modifier = Modifier.testTag("chat-desktop"))
                        }
                    }
                },
            ) {
                    // A Bot's chat opens its details; a group chat, its Members, once it has loaded.
                    val group = botFace == null
                    ChatTitleCapsule(session.faces, session.groupPhoto, session.title, ChannelWake.stateWord(session, pausedBox != null),
                        enabled = if (group) session.loaded else bot != null, tag = if (group) "chat-title" else "bot-details-entry",
                        pending = pending, onInbox = { cardOrder = session.questions.map { it.id } }) {
                        if (group) showMembers = true else detailsOpen = true
                    }
            }
        },
    ) { padding ->
        // The keyboard inset replaces, rather than adds to, the bar inset the scaffold already applied.
        ai.nuphos.android.ui.components.NuphosScrollUnderColumn(padding, Modifier.imePadding()) {
        Box(Modifier.weight(1f).fillMaxWidth()) {
            // The composer floats over the transcript, as iOS's `safeAreaInset` composer does, so the transcript
            // takes its height as bottom padding and runs on under it.
            var composerInset by remember { mutableStateOf(0.dp) }
            val chrome = ai.nuphos.android.ui.components.LocalNuphosChromeInsets.current
            CompositionLocalProvider(ai.nuphos.android.ui.components.LocalNuphosChromeInsets provides
                androidx.compose.foundation.layout.PaddingValues(top = chrome.calculateTopPadding(), bottom = composerInset)) {
            // The transcript fills the page; the header and the composer are laid over it.
            Box(Modifier.fillMaxSize()) {
            when {
                !session.loaded -> NuphosSpinner(Modifier.align(Alignment.Center), color = LocalMuted.current)
                session.loadError != null && items.isEmpty() -> {
                    val scope = rememberCoroutineScope()
                    ai.nuphos.android.ui.chat.ChatLoadFailed(stringResource(R.string.chats_load_failed_title), session.loadError.orEmpty(), Modifier.align(Alignment.Center)) { scope.launch { session.refresh(force = true) } }
                }
                // Nothing posted yet: say what kind of place this is, as on iOS. A Bot with earlier work
                // points to its Task, where that work is.
                session.loadError == null && items.isEmpty() -> EmptyChat(session.faces, session.title, bot = botFace != null,
                    onHistory = openBotTask?.takeIf { (botFace?.let { store.botRow(it.id)?.messageCount } ?: 0) > 0 },
                    modifier = Modifier.align(Alignment.CenterStart))
                else -> {
                    val consent = AiAccess.revision
                    ChannelTranscript(session, items, viewerId, openLink, onDecision = { cardOrder = listOf(it) }, allowed = {
                        AiAccess.revision == consent && store.selectedTeam?.id == session.teamId && auth.aiAllowed
                    }, viewer = auth.user?.let { ai.nuphos.android.model.Reactor("user", it.id, it.name) },
                        workOf = { id -> openBotTask?.takeIf { id == botFace?.id } })
                }
            }
            } }
            // A word as the chat opens, as when a new group chat couldn't bring everyone in; gone after 5 s.
            session.notice?.let { notice ->
                LaunchedEffect(session, notice) { delay(5_000); session.notice = null }
                // A light capsule over the chat, as iOS's glass one.
                Surface(Modifier.align(Alignment.TopCenter).padding(start = 16.dp, end = 16.dp, top = 8.dp + ai.nuphos.android.ui.components.LocalNuphosChromeInsets.current.calculateTopPadding()).testTag("channel-notice"),
                    shape = CircleShape, color = MaterialTheme.colorScheme.surface,
                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.08f)), shadowElevation = 2.dp) {
                    Text(notice, Modifier.padding(horizontal = 16.dp, vertical = 10.dp), style = IosText.subheadline,
                        color = MaterialTheme.colorScheme.primary, textAlign = TextAlign.Center)
                }
            }
        // Keyed by session: a new workspace, account or consent gets a new composer scope, and the
        // old one's in-flight upload is cancelled with it.
        // The composer is always there, as on iOS (ChannelView.swift:383-395, 461): while the chat loads,
        // or when it is read-only, it is shown with Send turned off rather than hidden.
        val density = androidx.compose.ui.platform.LocalDensity.current
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth()
            // The messages fade out into the canvas above the floating card, as iOS's bottom scroll edge effect,
            // and the canvas fills in under the band (the fade band draws the band itself).
            .drawBehind {
                val band = ai.nuphos.android.ui.components.NuphosEdgeFadeDefaults.ComposerFadeBand.toPx()
                if (size.height > band) drawRect(canvas, Offset(0f, band), Size(size.width, size.height - band))
            }
            .onSizeChanged {
                // The fade band lies over the messages and takes no room: leave it out of the inset.
                composerInset = with(density) {
                    (it.height.toDp() - ai.nuphos.android.ui.components.NuphosEdgeFadeDefaults.ComposerFadeBand).coerceAtLeast(0.dp)
                }
            }) {
        // A band over the card: the messages fade out into it rather than meeting the card's top edge.
        ai.nuphos.android.ui.components.NuphosComposerFadeBand(canvas)
        key(session) {
            val writable = session.loaded && session.loadError == null && !session.readOnly
            // A Bot whose computer is offline: the strip a Task shows, with its Switch for the Bot's owner.
            // Not while its paused computer is woken by a post instead, nor, for the Bot's owner, before the devices say which it is.
            val wakeShown = pausedBox != null || session.wakingPostId != null || session.wakeFailed
            val devicesKnown = !ownsBot || store.agentDevices != null || store.agentDevicesFailed
            if (writable && !wakeShown && devicesKnown) ChannelAgent.offlineStrip(session.agents, session.botId)?.let { text ->
                val own = session.agents.any { it.sessionId == bot?.sessionId && it.ownerId == viewerId }
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("offline-strip"),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    // iOS `HintRow`: a footnote in the muted colour.
                    Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant, style = IosText.footnote)
                    if (own && auth.aiAllowed) ai.nuphos.android.ui.chat.SwitchRuntimeButton { switchingBot = bot }
                }
            }
            if (writable) session.replying?.let { ReplyChip(it) { session.replying = null } }
            if (writable && onboarding != null && onboarding.teamId == session.teamId && onboarding.connectorKeys.isNotEmpty()) {
                OnboardingConnectorActions(onboarding, store, checkNotNull(ai.nuphos.android.ui.LocalConnectorsStore.current), auth.token.orEmpty()) { submission ->
                    val user = auth.user
                    val generation = auth.generation
                    val consent = AiAccess.revision
                    session.send(submission, user?.id, user?.name, user?.avatar, store.workScope, allowed = {
                        auth.generation == generation && AiAccess.revision == consent && store.selectedTeam?.id == session.teamId &&
                            auth.aiAllowed && !session.readOnly
                    })
                }
            }
            val liveCall = voice.call
            if (liveCall != null && voiceActive) {
                // The call bar takes the composer's place until the call ends.
                LiveVoiceCallBar(liveCall, session.faces, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
            } else {
                voice.notice?.let { LiveVoiceNoticeBar(it, onDismiss = { voice.notice = null }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) }
                val offline = pausedBox != null || botPresence == "offline"
                ChannelComposer(session, writable && session.wakingPostId == null && !session.wakeFailed,
                    waking = bot?.runtimeId?.takeIf { pausedBox != null }?.let { ChannelSession.BoxWake(it) },
                    onStartCall = if (voice.offered) voice::start else null,
                    callDisabledReason = if (offline) stringResource(R.string.live_voice_bot_offline, session.title) else null)
            }
        }
        }
        }
        }
    }
    val entity = shownEntity
    if (entity != null && auth.token != null) {
        val bot = entity.sessionId
        if (entity.ref.kind == EntityRef.Kind.trigger && bot != null) {
            ConversationTriggersSheet(auth.token!!, session.teamId, bot, opening = entity.ref.id) { shownEntity = null }
        } else EntitySheet(entity, auth.token!!, session.teamId, onOpenTask = ::openTask, onLink = onLink) { shownEntity = null }
    }
    if (inboxOpen) {
        val consent = remember { AiAccess.revision }
        val allowed = { AiAccess.revision == consent && store.selectedTeam?.id == session.teamId && auth.aiAllowed }
        ChatDecisions(session.open, session.questions, session.questionsBotId, cardOrder, inboxScope, allowed,
            rememberQuestionConnect(session.open, allowed), onLink, { onLink(it.link(session.teamId)) }, draftState) { cardOrder = emptyList() }
    }
    }
}

/** iOS `caption2`: 11. */
private val Caption2 = TextStyle(fontSize = 11.sp, lineHeight = 13.sp)

/**
 * The chat's face and name on a 44dp capsule (ChannelView.swift `header`), with why the Bot cannot answer yet under the name.
 * A Bot with something pending gets a second tap zone on the same capsule: the count, which opens its inbox ([onInbox]).
 */
@Composable
internal fun ChatTitleCapsule(faces: List<ai.nuphos.android.model.ChatFace>, groupPhoto: String?, title: String, state: String?,
                             enabled: Boolean, tag: String, pending: Int = 0,
                             onInbox: () -> Unit = {}, onClick: () -> Unit) {
    val end by animateDpAsState(if (pending > 0) 12.dp else 16.dp, NuphosMotion.settle(NuphosMotion.CONTENT), label = "title-end")
    ai.nuphos.android.ui.components.NuphosTitleCapsule(
        title = title,
        leading = { ChatIcon(faces, title, 32.dp, groupPhoto) },
        enabled = enabled,
        onClick = onClick,
        buttonModifier = Modifier.testTag(tag),
        end = end,
        subtitle = state?.let { text ->
            { Text(text, maxLines = 1, style = Caption2, modifier = Modifier.testTag("bot-state"), color = LocalAttention.current) }
        },
    ) {
        // The count grows out of the capsule and fades; the last count stays on it while it leaves.
        AnimatedContent(pending.takeIf { it > 0 }, contentKey = { it != null }, label = "bot-inbox-entry", transitionSpec = {
            fadeIn(NuphosMotion.settle(NuphosMotion.CONTENT)) togetherWith fadeOut(NuphosMotion.settle(NuphosMotion.CONTENT)) using
                SizeTransform { _, _ -> NuphosMotion.settle(NuphosMotion.CONTENT) }
        }) { count -> if (count != null) BotInboxEntry(count, onInbox) }
    }
}

@Composable
private fun BotInboxEntry(count: Int, onClick: () -> Unit) {
    val label = stringResource(R.string.chats_bot_inbox_entry, count)
    Row(Modifier.heightIn(min = ai.nuphos.android.ui.components.NuphosTitleCapsuleHeight).clickable(role = Role.Button, onClick = onClick).testTag("bot-inbox-entry")
        .semantics { contentDescription = label }.padding(end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(1.dp, 22.dp).background(LocalMuted.current.copy(alpha = 0.25f)))
        Icon(painterResource(R.drawable.home_tab_inbox), null, Modifier.padding(start = 12.dp).size(18.dp), tint = LocalAttention.current)
        Text(count.toString(), Modifier.padding(start = 5.dp).clearAndSetSemantics {}, fontSize = 15.sp,
            fontWeight = FontWeight.SemiBold, color = LocalAttention.current)
    }
}

@Composable
internal fun AnsweredQuestion(question: BotQuestion, highlighted: Boolean) {
    QuestionMessage(question, highlighted, null)
}

@Composable
internal fun DecisionBubble(question: BotQuestion, onClick: () -> Unit) {
    QuestionMessage(question, false, onClick)
}

@Composable
private fun QuestionMessage(question: BotQuestion, highlighted: Boolean, onClick: (() -> Unit)?) {
    val text = question.request.question
    val action = if (onClick == null) Modifier else Modifier.clickable(role = Role.Button, onClick = onClick).testTag("chat.decision")
    Row(Modifier.clip(bubbleShape(first = true, mine = false)).background(bubbleColor(highlighted, false))
        .then(action).padding(horizontal = 14.dp, vertical = 9.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(text.substringBefore("? ").let { if (it == text) it else "$it?" }, Modifier.weight(1f, fill = false),
            fontSize = 16.sp, lineHeight = 22.sp, color = MaterialTheme.colorScheme.onSurface)
        if (onClick != null) Icon(painterResource(R.drawable.home_tab_inbox), null, Modifier.size(16.dp), tint = LocalAttention.current)
    }
}

@Composable
internal fun ChatDecisions(inbox: OpenQuestions, waiting: List<BotQuestion>, botId: String?, order: List<String>,
    scope: kotlinx.coroutines.CoroutineScope, allowed: () -> Boolean, connect: (BotQuestion) -> Unit,
    onLink: (String) -> Unit, onOpen: (BotQuestion) -> Unit,
    state: androidx.compose.runtime.saveable.SaveableStateHolder = rememberSaveableStateHolder(), finish: () -> Unit) {
    var cursor by rememberSaveable { mutableStateOf(0) }
    val byId = waiting.associateBy { it.id }
    val index = (cursor until order.size).firstOrNull { order[it] in byId }
    if (index == null) {
        LaunchedEffect(Unit) { finish() }
        return
    }
    val q = byId.getValue(order[index])
    LaunchedEffect(index) { cursor = index }
    DecisionSheet(finish) {
        state.SaveableStateProvider(q.id) {
            DecisionPage(q, onClose = finish, onOpen = { finish(); onOpen(q) }, onLink = { finish(); onLink(it) },
                // Advance even if a fast failure restores this question before recomposition.
                onAnswer = { if (allowed()) { cursor = index + 1; inbox.answer(q, it, scope) } },
                onForm = { if (allowed()) { cursor = index + 1; inbox.answer(q, it, scope) } },
                onConnect = { connect(q) }, onDismiss = { if (allowed()) inbox.dismiss(q, it, scope) },
                onLater = { until ->
                    if (allowed()) {
                        inbox.snooze(q, until, scope)
                        // Snoozed requests stay in the transcript, but leave this review round.
                        if (until != null) cursor = index + 1
                    }
                },
                showSource = q.sessionId != botId,
                position = if (order.size > 1) stringResource(R.string.decision_card, index + 1, order.size) else null,
                onSkip = if (order.size > 1) ({ cursor = index + 1 }) else null,
                failure = inbox.failures[q.id], askReason = true)
        }
    }
}

/** The card that leads a Bot's details, as on Desktop and iOS (`BotDetailsCard.swift`): its face, name, edit pencil, and Task / Desktop actions. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BotDetailsCard(
    faces: List<ai.nuphos.android.model.ChatFace>,
    title: String,
    openTask: (() -> Unit)?,
    openDesktop: (() -> Unit)? = null,
    onEdit: (() -> Unit)? = null,
) {
    // As iOS's BotDetailsCard: 8dp between the 64dp face, the 17sp name and the action pills, with an owner-only 44dp pencil in the top-right corner.
    ai.nuphos.android.ui.chat.SummaryCard(
        horizontalAlignment = Alignment.CenterHorizontally,
        spacing = 8.dp,
        overlay = onEdit?.let { edit ->
            {
                Box(
                    Modifier.align(Alignment.TopEnd).size(44.dp).clip(CircleShape)
                        .clickable(role = Role.Button, onClick = edit).testTag("bot-edit-entry"),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.bot_instructions_edit),
                        stringResource(R.string.chat_bot_edit),
                        Modifier.size(16.dp),
                        tint = MaterialTheme.colorScheme.onSurface,
                    )
                }
            }
        },
    ) {
        ChatIcon(faces, title, 64.dp)
        Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis, style = IosText.headline, color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center)
        if (openTask != null || openDesktop != null) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (openTask != null) BotDetailsPill(
                    icon = R.drawable.bot_task,
                    label = stringResource(R.string.chat_task_fallback_title),
                    tag = "bot-task-entry",
                    onClick = openTask,
                )
                if (openDesktop != null) BotDetailsPill(
                    icon = R.drawable.dock_lucide_monitor,
                    label = stringResource(R.string.chats_desktop),
                    tag = "bot-desktop-entry",
                    onClick = openDesktop,
                )
            }
        }
    }
}

/** iOS `.buttonStyle(.bordered)` pill inside BotDetailsCard: tinted fill, 10dp corners, 14dp icon and 13sp footnote. */
@Composable
private fun BotDetailsPill(icon: Int, label: String, tag: String, onClick: () -> Unit) {
    NuphosTonalButton(
        onClick = onClick,
        modifier = Modifier.heightIn(min = 34.dp).testTag(tag),
        shape = NuphosRadius.button,
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        colors = ButtonDefaults.filledTonalButtonColors(
            containerColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
            contentColor = MaterialTheme.colorScheme.onSurface,
        ),
    ) {
        Icon(painterResource(icon), null, Modifier.size(14.dp))
        Spacer(Modifier.width(6.dp))
        Text(label, style = IosText.footnote, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** A Bot's runtime and model, where they are picked: its owner opens either picker and sees runtime usage; anyone else sees read-only rows. */
@Composable
private fun BotRuntimeCard(
    session: ChannelSession,
    bot: ai.nuphos.android.session.ChatSession,
    quotas: Map<String, ai.nuphos.android.data.RuntimeQuota>,
    onSwitchAgent: () -> Unit,
) {
    val store = LocalAgentStore.current
    val auth = LocalAuthSession.current
    DisposableEffect(bot, store.workspaceRevision, auth.generation, AiAccess.revision) {
        val workspace = store.workspaceRevision
        val generation = auth.generation
        val consent = AiAccess.revision
        bot.activateModelSettings(auth.aiAllowed && store.selectedTeam?.id == session.teamId) {
            auth.aiAllowed && auth.generation == generation && AiAccess.revision == consent &&
                store.workspaceRevision == workspace && store.selectedTeam?.id == session.teamId
        }
        onDispose { bot.activateModelSettings(false) }
    }
    val models = bot.modelSettings
    // Again once the Bot's own read settles: a model read that failed with it gets another try.
    LaunchedEffect(models, bot.loaded) { models?.refresh() }
    var showModel by remember(models) { mutableStateOf(false) }
    // Only once the Bot's own read says so: a failed read or non-owner leaves both Runtime and Model read-only.
    val owns = bot.loaded && bot.loadError == null && bot.isOwner && !bot.readOnly && auth.aiAllowed
    if (showModel && owns && models != null) ai.nuphos.android.ui.chat.ModelSettingsSheet(models, onDismiss = { showModel = false })
    val runtimeId = bot.runtimeId ?: store.botRow(bot.sessionId)?.runtimeId
    val quota = if (owns) runtimeId?.let(quotas::get)
        ?.forModel(models?.config?.options?.firstOrNull { it.kind == "model" }?.currentValue) else null
    ai.nuphos.android.ui.chat.SummaryCard {
        androidx.compose.foundation.layout.BoxWithConstraints {
            val title = stringResource(R.string.agent_runtime)
            // A usage line that names a model family is long. It goes under the title in large text, and where the room
            // beside the title could not hold its reset time on one line.
            val usageBelow = quota?.tightestFamily != null && (ai.nuphos.android.ui.theme.isLargeText ||
                maxWidth - ai.nuphos.android.ui.agent.lineWidth(title, CardTitle) - TITLE_GAP * 2 - QUOTA_BAR - QUOTA_BAR_GAP <
                    ai.nuphos.android.ui.agent.widestResetTime(QuotaLineStyle))
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(TITLE_GAP),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(title, style = CardTitle, color = MaterialTheme.colorScheme.onSurface)
                    Spacer(Modifier.weight(1f))
                    if (quota != null && !usageBelow) BotQuotaLine(quota)
                }
                if (quota != null && usageBelow) BotQuotaLine(quota)
            }
        }
        BotDetailRow(
            icon = { ai.nuphos.android.ui.components.RuntimeMark(bot.agentRuntime, 14.dp) },
            label = stringResource(R.string.agent_runtime),
            value = if (bot.loaded || bot.agentRuntime != null) ai.nuphos.android.model.RuntimeIdentity.detail(bot.agentRuntime, bot.runtimeDeviceLabel) else "",
            onClick = if (owns) onSwitchAgent else null,
            tag = "bot-details-runtime",
        )
        BotDetailRow(
            icon = { Icon(painterResource(R.drawable.bot_runtime_cpu), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) },
            label = stringResource(R.string.composer_model),
            value = models?.config?.modelTitle ?: "",
            onClick = if (owns && models != null) { { showModel = true } } else null,
            tag = "bot-details-model",
        )
    }
}

/**
 * Mirrors iOS `QuotaLine`: a 44dp capacity bar beside `"62% left · resets in 2h 10m"` (or
 * `"Limit reached"` at 100%), in `IosColor.link` until `usageTint` turns it to warning (>=80%) or danger
 * (>=95%), or `"Sign in required"` when credentials expired. Antigravity's names the model family first, and
 * wraps onto as many lines as it needs.
 */
@Composable
private fun BotQuotaLine(quota: ai.nuphos.android.data.RuntimeQuota) {
    val window = quota.tightest
    if (window != null) {
        val statusTint = ai.nuphos.android.ui.agent.usageTint(window.usedPercent)
        Row(
            Modifier.semantics(mergeDescendants = true) {}.testTag("bot-details-usage"),
            horizontalArrangement = Arrangement.spacedBy(QUOTA_BAR_GAP),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ai.nuphos.android.ui.agent.ContinuousUsageBar(
                progress = window.leftPercent / 100f,
                modifier = Modifier.width(QUOTA_BAR),
                color = statusTint ?: IosColor.link,
                trackColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f),
            )
            ai.nuphos.android.ui.agent.QuotaText(
                quota,
                style = QuotaLineStyle,
                color = statusTint ?: LocalMuted.current,
                maxLines = if (quota.tightestFamily == null) 1 else Int.MAX_VALUE,
                overflow = TextOverflow.Ellipsis,
            )
        }
    } else if (quota.needsSignIn) {
        Row(
            Modifier.semantics(mergeDescendants = true) {}.testTag("bot-details-usage"),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.task_circle_alert), null, Modifier.size(12.dp), tint = LocalAttention.current)
            Text(
                stringResource(R.string.agent_sign_in_required),
                style = IosText.caption.copy(fontWeight = FontWeight.Medium),
                color = LocalAttention.current,
                maxLines = 1,
            )
        }
    }
}

private enum class AccessPicker { Credentials, Computers }

/**
 * Mirrors iOS `BotAccessCard` (`BotDetailsCard.swift`): Credentials, Computers, and the
 * permission mode labeled by the mode itself ("Auto Mode" / "Full Access"). Managers open
 * the pickers; non-managers see read-only rows with a lock icon.
 */
@Composable
private fun BotAccessCard(bot: ai.nuphos.android.session.ChatSession) {
    val store = LocalAgentStore.current
    var picking by remember(bot) { mutableStateOf<AccessPicker?>(null) }
    var showModes by remember(bot) { mutableStateOf(false) }
    LaunchedEffect(store, store.workspaceRevision) { store.loadCredentialOptions() }
    val selection = (bot.credentialAccess ?: ai.nuphos.android.model.CredentialSelection()).reaching(store.credentialCatalog)
    val manageable = bot.canManage
    val allWord = stringResource(R.string.chat_bot_access_all)

    picking?.let { target ->
        ai.nuphos.android.ui.chat.CredentialPickerSheet(
            selection = selection,
            onSelectionChange = bot::updateCredentials,
            onDismiss = { picking = null },
            computersOnly = target == AccessPicker.Computers,
            credentialsOnly = target == AccessPicker.Credentials,
        )
    }
    if (showModes) {
        ai.nuphos.android.ui.chat.PermissionModeSheet(
            mode = bot.permissionMode,
            onSelect = { mode ->
                bot.updatePermissionMode(mode)
                showModes = false
            },
            onDismiss = { showModes = false },
        )
    }

    ai.nuphos.android.ui.chat.SummaryCard {
        Text(stringResource(R.string.chat_bot_access), style = CardTitle, color = MaterialTheme.colorScheme.onSurface)
        BotDetailRow(
            icon = { Icon(painterResource(R.drawable.chat_lucide_shield), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) },
            label = stringResource(R.string.composer_credentials),
            value = if (selection.allCredentials) allWord else selection.count(devices = false).toString(),
            onClick = if (manageable) { { picking = AccessPicker.Credentials } } else null,
            showLockWhenReadOnly = true,
            tag = "bot-details-access-credentials",
        )
        BotDetailRow(
            icon = { Icon(painterResource(R.drawable.bot_access_laptop), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant) },
            label = stringResource(R.string.composer_computers),
            value = if (selection.allDevices) allWord else selection.count(devices = true).toString(),
            onClick = if (manageable) { { picking = AccessPicker.Computers } } else null,
            showLockWhenReadOnly = true,
            tag = "bot-details-access-computers",
        )
        BotDetailRow(
            icon = {
                Box(Modifier.size(14.dp), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.bot_access_sliders), null, Modifier.size(12.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            },
            label = bot.permissionMode.title,
            value = "",
            onClick = if (manageable) { { showModes = true } } else null,
            showLockWhenReadOnly = true,
            tag = "bot-details-mode",
        )
    }
}

@Composable
private fun BotDetailRow(
    icon: @Composable () -> Unit,
    label: String,
    value: String,
    onClick: (() -> Unit)?,
    showLockWhenReadOnly: Boolean = false,
    tag: String,
) {
    Row(
        Modifier.fillMaxWidth()
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .padding(vertical = 3.dp)
            .testTag(tag),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(14.dp), contentAlignment = Alignment.Center) { icon() }
        Text(
            label,
            style = IosText.subheadline.copy(fontWeight = FontWeight.Medium),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        // iOS's Spacer(minLength: 8) between the two, then the value on one line, cut short at its end.
        Spacer(Modifier.width(8.dp))
        Text(
            value,
            style = IosText.subheadline,
            textAlign = TextAlign.End,
            color = LocalMuted.current,
            modifier = Modifier.weight(1f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (onClick != null) {
            Icon(painterResource(R.drawable.chat_lucide_chevron_right), null, Modifier.size(14.dp), tint = LocalMuted.current)
        } else if (showLockWhenReadOnly) {
            Icon(
                painterResource(R.drawable.bot_access_lock),
                stringResource(R.string.chat_bot_read_only),
                Modifier.size(12.dp),
                tint = LocalMuted.current,
            )
        }
    }
}

/** A Bot details card's title, as iOS's: 15sp semibold. */
private val CardTitle = IosText.subheadline.copy(fontWeight = FontWeight.SemiBold)

/** A Bot's usage line: its text, its bar, the gap after the bar, and the gap on each side of the spacer after the title. */
private val QuotaLineStyle = IosText.caption.copy(fontFeatureSettings = "tnum")
private val QUOTA_BAR = 44.dp
private val QUOTA_BAR_GAP = 6.dp
private val TITLE_GAP = 8.dp

/** A chat with no posts yet: its icon, its name and how it works, in Desktop's words: a Bot's own chat introduces the Bot. */
@Composable
private fun EmptyChat(faces: List<ai.nuphos.android.model.ChatFace>, title: String, bot: Boolean, onHistory: (() -> Unit)? = null,
                      modifier: Modifier = Modifier) {
    Column(modifier.fillMaxWidth().padding(24.dp).testTag("chat-empty"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        ChatIcon(faces, title, 44.dp)
        // iOS `.title3` semibold and `Theme.Text.secondary` (13) in `Theme.body`.
        Text(title, style = TextStyle(fontSize = 20.sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold), color = MaterialTheme.colorScheme.primary)
        val lines = if (bot) listOf(stringResource(R.string.chats_empty_bot_body, title), stringResource(R.string.chats_empty_bot_start, title))
            else listOf(stringResource(R.string.chats_empty_chat_body))
        lines.forEach { Text(it, style = IosText.footnote, color = MaterialTheme.colorScheme.secondary) }
        // The Bot's earlier work is in its Task, not in this chat.
        if (bot && onHistory != null) Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable(onClick = onHistory).testTag("chat-empty-history"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Icon(painterResource(R.drawable.bot_task), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.secondary)
            Text(stringResource(R.string.chats_empty_history, title), Modifier.weight(1f), style = IosText.footnote, color = MaterialTheme.colorScheme.secondary)
            Icon(painterResource(R.drawable.chats_lucide_chevron_right), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.secondary)
        }
    }
}

/**
 * Forgets the message a chat was opened at once the chat is left: closed, or another opened in its place.
 * A page opened over the chat, or the activity starting again, comes back to the same place, so neither counts.
 */
@Composable
private fun LeaveJump(chat: String, lifecycle: Lifecycle) {
    val activity = androidx.activity.compose.LocalActivity.current
    DisposableEffect(chat, lifecycle) {
        // Kept past this composition: a chat under another page is not composed, and can still be closed.
        lifecycle.addObserver(androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_DESTROY && activity?.isChangingConfigurations != true) ChannelPostJump.leave(chat)
        })
        onDispose { if (lifecycle.currentState == Lifecycle.State.RESUMED) ChannelPostJump.leave(chat) }
    }
}

/** Newest at the bottom; the list opens there and keeps the reader's place while reading older posts. */
@Composable
internal fun ChannelTranscript(session: ChannelSession, items: List<ChannelItem>, viewerId: String?, onLink: (String) -> Unit, allowed: () -> Boolean = { true },
                                downloads: TransferDownloads = remember { TransferDownloads() }, viewer: ai.nuphos.android.model.Reactor? = null,
                                onDecision: (String) -> Unit = {},
                                workOf: (String) -> (() -> Unit)? = { null }) {
    val state = rememberLazyListState()
    val scope = rememberCoroutineScope()
    val typingItem = items.lastOrNull() as? ChannelItem.Typing
    val typing = typingItem?.agents.orEmpty()
    val typingFallback = typingItem?.fallback == true
    val reversed = items.filterNot { it is ChannelItem.Typing }.asReversed()
    // At the end means within 3 of it; any scroll past that is reading.
    val atEnd = with(LocalDensity.current) { AT_END_SLOP.roundToPx() }
    val atLatest by remember(atEnd) { derivedStateOf { state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset <= atEnd } }
    var wasAtLatest by remember { mutableStateOf(atLatest) }
    val newest = reversed.firstOrNull()?.key
    // Follow a new post only when the reader was already at the end, and not on the way to an older message.
    LaunchedEffect(newest) { if (wasAtLatest && reversed.isNotEmpty() && !ChannelPostJump.isOnTheWay(session.channelId)) state.scrollToItem(0) }
    // Others' posts that land below while the reader is back in the transcript; reaching the end clears them.
    var below by remember(session) { mutableStateOf(emptySet<String>()) }
    LaunchedEffect(atLatest) { wasAtLatest = atLatest; if (atLatest) below = emptySet() }
    // What is new to this open transcript: never a first read, or a row scrolled back into view.
    val known = remember(session) { reversed.mapTo(mutableSetOf()) { it.key } }
    val arrivals = reversed.filter { it.key !in known }.mapTo(mutableSetOf()) { it.key }
    SideEffect {
        known += arrivals
        // The last layout's bottom row: what arrived ahead of it landed out of view, even behind a post still sending.
        if (arrivals.isNotEmpty() && !wasAtLatest)
            // A negative end is a row wholly under the composer: the reader does not have it on screen.
            below = below + arrivedBelow(reversed, arrivals, state.layoutInfo.visibleItemsInfo.firstOrNull { it.offset + it.size > 0 }?.key, viewerId)
    }
    // A tapped quote brings its post to view and flashes it, if it is loaded.
    var flashed by remember { mutableStateOf<String?>(null) }
    val jumpThen: (ChannelReply, () -> Unit) -> Unit = { reply, arrived ->
        val index = reversed.indexOfFirst {
            when (it) {
                is ChannelItem.Post -> it.post.id == reply.id
                is ChannelItem.Question -> it.question.request.id == reply.id
                else -> false
            }
        }
        if (reply.id == null || index < 0) arrived()
        else scope.launch {
            // The typing slot comes first in the list. A drag on the way ends it too.
            try { state.animateScrollToItem(index + 1) } finally { arrived() }
            flashed = reply.id
            delay(900)
            if (flashed == reply.id) flashed = null
        }
    }
    val jump: (ChannelReply) -> Unit = { jumpThen(it) {} }
    // Opened from a wake-up's line or an Inbox mention: once read in this launch, go to the post it named
    // (a kept read may not have it yet), reading further back for an older one. A post that is gone
    // leaves the transcript at its newest post.
    val jumpNow by rememberUpdatedState(jumpThen)
    LaunchedEffect(session.needsLoad, reversed.size, ChannelPostJump.pending[session.channelId]) {
        if (session.needsLoad) return@LaunchedEffect
        val id = ChannelPostJump.pending[session.channelId] ?: return@LaunchedEffect
        session.loadBack(id)
        // The rows just read are laid out first; this effect starts again if there are more of them.
        repeat(2) { withFrameNanos { } }
        ChannelPostJump.depart(session.channelId)
        jumpNow(ChannelReply(id, "", "")) { ChannelPostJump.arrive(session.channelId) }
    }
    // Down at the newest post again, by scrolling, the jump control or a send: the chat is read.
    LaunchedEffect(session) {
        snapshotFlow { ChannelPostJump.hasArrived(session.channelId) && atLatest }.collect { if (it) ChannelPostJump.reachEnd(session.channelId) }
    }
    // Your own send returns the transcript to the end.
    var handledSubmission by androidx.compose.runtime.saveable.rememberSaveable(session.channelId) { mutableStateOf(session.lastSubmittedKey) }
    LaunchedEffect(session.lastSubmittedKey) {
        if (session.lastSubmittedKey != handledSubmission && session.lastSubmittedKey != null && reversed.isNotEmpty()) state.scrollToItem(0)
        handledSubmission = session.lastSubmittedKey
    }
    val scrollToLatest = stringResource(R.string.chats_scroll_to_latest)
    Column(Modifier.fillMaxSize()) {
        // 16 where the sender changes and 6 between the pieces of one sender's run, 20 and 8 on a wide screen;
        // bubbles that meet sit 2 apart (rowGap). The rows keep to a 720 reading width.
        val wide = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() } >= WIDE_SCREEN
        val gap = if (wide) 20.dp else 16.dp
        val inRun = if (wide) 8.dp else 6.dp
        val around = AroundPost(reactions = { session.reactionDrafts.shown(it.id, it.reactions) },
            sendingFiles = { it.sending && !session.sendingAttachments[it.id].isNullOrEmpty() },
            wakeLine = { session.showsWakeLine(it.id) })
        // While one of its posts is read aloud, a capsule above the transcript stops it, as iOS's ReadAloudBar.
        // It takes its own room, so it never covers a post.
        ai.nuphos.android.ui.chat.ReadAloudStatus(session.channelId)
        // The list runs under the composer, and the jump button floats over it.
        val composer = ai.nuphos.android.ui.components.LocalNuphosChromeInsets.current.calculateBottomPadding()
        Box(Modifier.weight(1f).fillMaxWidth()) {
        LazyColumn(Modifier.fillMaxSize().testTag("channel-transcript"), state = state, reverseLayout = true,
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp + ai.nuphos.android.ui.components.LocalNuphosChromeInsets.current.calculateTopPadding(),
                // The air between the newest row and the floating composer: iOS pads each row's bottom by 16 in a
                // Bot's chat and 12 in a group chat (ChannelView.swift `transcript`).
                bottom = composer + if (session.botId == null) 12.dp else 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            item(key = "typing") { Box(Modifier.widthIn(max = READABLE_WIDTH).fillMaxWidth()) { TypingSlot(typing, gap, workOf, fallback = typingFallback) } }
            itemsIndexed(reversed, key = { _, it -> it.key }) { index, item ->
                val newer = reversed.getOrNull(index - 1)
                val below = rowGap(item, newer, gap, inRun, around)
                Box(Modifier.widthIn(max = READABLE_WIDTH).fillMaxWidth().padding(bottom = below)) {
                    when (item) {
                        // A Bot's 1:1 chat names nobody: the header already says who answers.
                        // iOS stacks the wake line 6pt over the post it holds (ChannelView.swift:488-500).
                        is ChannelItem.Post -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            WakeRow(session, item.post.id, LocalAgentStore.current.workScope)
                            PostRow(session, item.post, item.first && item.post.senderId != session.botId, item.post.isMine(viewerId), onLink, allowed, downloads,
                                flashed = flashed == item.post.id, onQuote = jump, viewer = viewer,
                                meets = Meets(bubblesMeet(reversed.getOrNull(index + 1), item, around), bubblesMeet(item, newer, around)))
                        }
                        is ChannelItem.Time -> TimeDivider(item.at)
                        is ChannelItem.Paused -> PausedLine(item.text)
                        is ChannelItem.VoiceTranscriptHeld -> VoiceTranscriptHeldLine()
                        is ChannelItem.Record -> RecordLine(item.text)
                        is ChannelItem.AnsweredInInbox -> AnsweredInInboxLine(item.post.isMine(viewerId))
                        is ChannelItem.Typing -> Unit
                        is ChannelItem.Card -> ai.nuphos.android.ui.chat.ToolCardView(item.card, onLink)
                        // A Bot's chat: what the Bot and the agents under it wait on, where it was asked.
                        is ChannelItem.Question -> if (item.question.id in session.open.answeredCards) {
                            AnsweredQuestion(item.question, flashed == item.question.request.id)
                        } else Column {
                            DecisionBubble(item.question) { onDecision(item.question.id) }
                            session.answerFailure(item.question)?.let {
                                Text(stringResource(R.string.chats_question_send_failed, it),
                                    Modifier.testTag("decision-error"), color = MaterialTheme.colorScheme.error)
                            }
                        }
                    }
                }
            }
        }
        // iOS `latestButton` (TranscriptList.swift): a filled capsule with the arrow, 16 from the side and 12 up,
        // as in a Task. It also says how many posts came in below.
        androidx.compose.animation.AnimatedVisibility(!atLatest, Modifier.align(Alignment.BottomEnd).padding(end = 16.dp, bottom = 12.dp + composer).nuphosClearOfTopBar(),
            enter = fadeIn(jumpSpring()), exit = fadeOut(jumpSpring())) {
            val count = below.size
            val arrived = if (count > 0) pluralStringResource(R.plurals.chats_scroll_to_latest_new, count, count) else null
            // The capsule itself is the 40pt control, so its margins are the ones above and not a wider touch box's.
            CompositionLocalProvider(androidx.compose.material3.LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
                Surface(
                    onClick = { scope.launch { state.animateScrollToItem(0) } },
                    modifier = Modifier.testTag("channel-jump").semantics {
                        contentDescription = scrollToLatest
                        if (arrived != null) stateDescription = arrived
                    },
                    shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainer, contentColor = MaterialTheme.colorScheme.onSurface,
                ) {
                    Row(Modifier.heightIn(min = 40.dp).widthIn(min = 40.dp).padding(start = 11.dp, end = if (count > 0) 13.dp else 11.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
                        Icon(painterResource(R.drawable.chat_lucide_arrow_down), null, Modifier.size(18.dp))
                        if (count > 0) Text(jumpCount(count), Modifier.testTag("channel-jump-count").clearAndSetSemantics { },
                            style = IosText.footnote, fontWeight = FontWeight.SemiBold, maxLines = 1, softWrap = false)
                    }
                }
            }
        }
        }
    }
}

/** Others' posts among [arrivals] that sort ahead of [bottomRow], the newest row the reader had on screen. */
internal fun arrivedBelow(newestFirst: List<ChannelItem>, arrivals: Set<String>, bottomRow: Any?, viewerId: String?): List<String> {
    val end = newestFirst.indexOfFirst { it.key == bottomRow }
    if (end <= 0) return emptyList()
    return newestFirst.take(end).filter { it.key in arrivals && it is ChannelItem.Post && !it.post.isMine(viewerId) }.map { it.key }
}

/** The jump button's count, held to two digits. */
internal fun jumpCount(count: Int): String = if (count > 99) "99+" else "$count"

private fun <T> jumpSpring() = spring<T>(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium)
private val AT_END_SLOP = 3.dp

/** The space between two of one sender's bubbles that meet. */
internal val MEETING_GAP = 2.dp

/** From this width the transcript spaces its rows for a wide screen. */
private val WIDE_SCREEN = 600.dp

/** What shows around a post besides what it holds: the reactions on screen, files it is still sending, and the wake line above it. */
internal class AroundPost(val reactions: (ChannelPost) -> List<MessageReaction> = { it.reactions },
                          val sendingFiles: (ChannelPost) -> Boolean = { false },
                          val wakeLine: (ChannelPost) -> Boolean = { false })

/**
 * The space under a transcript row, given the newer row below it, the space where the sender changes and the
 * space between the pieces of one run.
 */
internal fun rowGap(row: ChannelItem, newer: ChannelItem?, gap: Dp, inRun: Dp, around: AroundPost = AroundPost()): Dp = when {
    // "Answered in Inbox" tucks under the answer it follows, inside that row's space.
    newer is ChannelItem.AnsweredInInbox -> gap - 8.dp
    bubblesMeet(row, newer, around) -> MEETING_GAP
    sameRun(row, newer) -> inRun
    else -> gap
}

private fun sameRun(row: ChannelItem?, newer: ChannelItem?) =
    row is ChannelItem.Post && newer is ChannelItem.Post && !newer.first && newer.post.senderId == row.post.senderId

/** One post's bubble sits right on the next one's in the run: no files, reactions, upload bar or wake line between them. */
internal fun bubblesMeet(row: ChannelItem?, newer: ChannelItem?, around: AroundPost = AroundPost()): Boolean {
    if (!sameRun(row, newer)) return false
    val above = (row as ChannelItem.Post).post
    val below = (newer as ChannelItem.Post).post
    return above.bubbled && below.bubbled && above.downloads.isEmpty() && above.refs.isEmpty() && above.artifacts.isEmpty() && around.reactions(above).isEmpty() &&
        below.uploads.isEmpty() && !around.sendingFiles(above) && !around.sendingFiles(below) && !around.wakeLine(below)
}

private val ChannelPost.bubbled get() = text.isNotEmpty() || replyTo != null

/** Whether a post's bubble meets the one above it and the one below it in its run. */
internal data class Meets(val above: Boolean = false, val below: Boolean = false)

/** Yours on the right; everyone else's on the left under their avatar and name, once per run. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PostRow(session: ChannelSession, post: ChannelPost, first: Boolean, mine: Boolean, onLink: (String) -> Unit, allowed: () -> Boolean,
                    downloads: TransferDownloads, flashed: Boolean = false, onQuote: (ChannelReply) -> Unit = {},
                    viewer: ai.nuphos.android.model.Reactor? = null, meets: Meets = Meets()) {
    // Long-press opens the post's menu: Reply where the viewer can post, Select Text and Copy, as on iOS.
    var menu by remember { mutableStateOf(false) }
    // Select Text makes the words selectable, so a long-press there picks a passage instead of opening the menu.
    var selecting by remember(post.id) { mutableStateOf(false) }
    val haptics = LocalHapticFeedback.current
    val clipboard = LocalClipboardManager.current
    val canReply = !session.readOnly && !post.sending
    val selectText = stringResource(R.string.chats_select_text)
    val readAloudLabel = stringResource(R.string.read_aloud)
    val stopReadingLabel = stringResource(R.string.read_aloud_stop)
    // Whoever may post may react, as on Desktop; a record Nuphos left is not a post to react to.
    val canReact = canReply && viewer != null
    val reactions = session.reactionDrafts.shown(post.id, post.reactions)
    var picking by remember(post.id) { mutableStateOf(false) }
    // A Bot's stored post can be read aloud with the device's voice (#6007).
    val postStore = LocalAgentStore.current
    val readAloud = if (post.isAgent && !post.sending && post.text.isNotEmpty())
        ai.nuphos.android.ui.chat.rememberReadAloudEntry(post.id, session.channelId) {
            ai.nuphos.android.ui.chat.SessionMention.named(post.text, postStore::title)
        } else null
    val setReaction = ai.nuphos.android.ui.chat.rememberReactionSetter { emoji, add -> viewer != null && session.react(post, emoji, viewer, add) }
    // Swiping the post sideways replies to it too, as iOS (ChannelView.swift:448, 477); not while its words are being selected.
    SwipeToReply(enabled = canReply && !selecting, onReply = { session.reply(post) }) {
    // The other side keeps 48 free, as iOS (ChannelView.swift:674-704); the row's width is the bubble's limit.
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.End else Arrangement.Start) {
        if (mine) Spacer(Modifier.width(48.dp))
        Column(Modifier.weight(1f, fill = false)
            // While selecting, presses go to the words; a quick tap anywhere on the post ends it.
            .pointerInput(selecting) {
                if (!selecting) return@pointerInput
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    val up = withTimeoutOrNull(viewConfiguration.longPressTimeoutMillis) { waitForUpOrCancellation(PointerEventPass.Initial) }
                    if (up != null) selecting = false
                }
            }
            .combinedClickable(enabled = !selecting, interactionSource = null, indication = null, onClick = {},
                onLongClickLabel = stringResource(R.string.chats_post_actions), onLongClick = { haptics.performHapticFeedback(HapticFeedbackType.LongPress); menu = true })
            .semantics {
                customActions = listOfNotNull(
                    if (post.text.isNotEmpty()) CustomAccessibilityAction(selectText) { selecting = true; true } else null,
                    readAloud?.let { entry -> CustomAccessibilityAction(if (entry.reading) stopReadingLabel else readAloudLabel) { entry.toggle(); true } },
                )
            },
            horizontalAlignment = if (mine) Alignment.End else Alignment.Start, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            NuphosMenu(expanded = menu, onDismissRequest = { menu = false }) {
                if (canReply) NuphosMenuItem(text = stringResource(R.string.chats_reply), leadingIcon = { Icon(Icons.AutoMirrored.Outlined.Reply, null, tint = it) },
                    onClick = { menu = false; session.reply(post) })
                if (canReact) NuphosMenuItem(text = stringResource(R.string.reactions_add), leadingIcon = { Icon(Icons.Outlined.AddReaction, null, tint = it) },
                    onClick = { menu = false; picking = true }, modifier = Modifier.testTag("post-add-reaction"))
                readAloud?.let { ai.nuphos.android.ui.chat.ReadAloudMenuItem(it) { menu = false } }
                if (post.text.isNotEmpty()) NuphosMenuItem(text = selectText, leadingIcon = { Icon(Icons.Outlined.TextFields, null, tint = it) },
                    onClick = { menu = false; selecting = true }, modifier = Modifier.testTag("post-select-text"))
                if (post.text.isNotEmpty()) NuphosMenuItem(text = stringResource(R.string.chats_copy), leadingIcon = { Icon(Icons.Outlined.ContentCopy, null, tint = it) },
                    onClick = { menu = false; clipboard.setText(AnnotatedString(post.text)) })
            }
            // Name 12 medium in the body color; the Bot tag 10 medium, muted, as iOS (ChannelView.swift:742-761).
            if (first && !mine) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(horizontal = 4.dp).testTag("channel-sender")) {
                Box(Modifier.testTag("channel-avatar")) { SenderAvatar(post) }
                Text(post.name, style = IosText.caption.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.secondary, maxLines = 1)
                if (post.isAgent) Text(stringResource(R.string.chats_bot), style = TextStyle(fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.Medium),
                    color = LocalMuted.current,
                    modifier = Modifier.clip(RoundedCornerShape(4.dp)).background(MaterialTheme.colorScheme.primaryContainer)
                        .padding(horizontal = 5.dp, vertical = 1.dp))
            }
            // A person's words may point at their files ("[Image 1]"); an agent's post carries no references.
            val refs = ai.nuphos.android.ui.components.rememberAttachmentRefs(
                if (post.isAgent) emptyList()
                else if (post.sending) session.sendingAttachments[post.id].orEmpty().map { it.name }
                else post.uploads.flatMap { it.names },
                post.text,
            )
            // A person's files show above their words, as on iOS.
            if (post.uploads.isNotEmpty()) ChannelFiles(post.uploads, mine, session::transferGroup, allowed, downloads, refs = refs, emptyIsGone = true, onLink = onLink)
            // A post on its way shows the photos and files it is uploading: up to four 84dp thumbnails, 6 apart,
            // 10 corners.
            if (post.sending) session.sendingAttachments[post.id]?.takeIf { it.isNotEmpty() }?.let { attachments ->
                Row(Modifier.testTag("channel-sending-attachments"), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    attachments.take(4).forEach { attachment ->
                        Box(Modifier.testTag("channel-sending-thumbnail")) { ai.nuphos.android.ui.chat.AttachmentThumbnail(attachment, size = 84.dp, ring = false) }
                    }
                }
            }
            if (post.text.isNotEmpty() || post.replyTo != null) {
                val store = LocalAgentStore.current
                // Links to other conversations on their own closing lines show as cards under the words.
                val (words, links) = remember(post.text) { PostLinks.lift(post.text) }
                val shown = ai.nuphos.android.ui.chat.SessionMention.named(words, store::title)
                val linked = remember(shown, refs) { linkAttachmentRefs(shown, refs.referenced) }
                val chips = rememberEntityChips(shown, session.entities, onLink) +
                    ai.nuphos.android.ui.components.attachmentChips(refs, MaterialTheme.colorScheme.surface)
                // A bubble is as wide as its words, up to the column's width. A table takes the column's width:
                // it can't answer the intrinsic measurement that sizing to the words needs.
                // iOS (ChannelView.swift:763-778): yours in ink at 14%, others' sunken, ink at 30% while a quote's jump
                // flashes it; 18 corners with a 6 on the sender's side of a run's first bubble, and 4 where bubbles meet.
                val bubble: @Composable (RoundedCornerShape, @Composable () -> Unit) -> Unit = { shape, inside ->
                    Surface(
                        modifier = Modifier.testTag("channel-bubble"),
                        shape = shape,
                        color = bubbleColor(flashed, mine)) {
                        Column(Modifier.padding(horizontal = 14.dp, vertical = 9.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { inside() }
                    }
                }
                val markdown: @Composable (String) -> Unit = {
                    MarkdownText(it, onLink = onLink, compact = true, linkLead = ConversationLinkLead, chips = chips, ownBubble = mine && !flashed)
                }
                // An agent's table leaves the bubble and takes the full reading width; the words around it stay in bubbles.
                val segments = remember(linked, post.isAgent) {
                    if (post.isAgent) splitAtTables(linked) else listOf(TextSegment(false, linked))
                }
                val content: @Composable () -> Unit = {
                    if (segments.none { it.table }) {
                        Box(if (containsMarkdownTable(linked)) Modifier else Modifier.width(IntrinsicSize.Max)) {
                            bubble(bubbleShape(first, mine, meets)) {
                                // The post this one answers, at the top of its bubble; tapping it goes there.
                                post.replyTo?.let { reply -> ReplyQuote(reply) { onQuote(reply) } }
                                if (shown.isNotEmpty()) markdown(linked)
                                links.forEach { ConversationLinkRow(it, onLink) }
                            }
                        }
                    } else {
                        val reply = post.replyTo
                        if (reply != null && segments.first().table) bubble(bubbleShape(first, mine, meets)) { ReplyQuote(reply) { onQuote(reply) } }
                        segments.forEachIndexed { index, segment ->
                            if (segment.table) Box(Modifier.bleedEnd(48.dp)) { markdown(segment.text) }
                            else Box(Modifier.width(IntrinsicSize.Max)) {
                                bubble(bubbleShape(first && index == 0, mine, meets)) {
                                    if (reply != null && index == 0) ReplyQuote(reply) { onQuote(reply) }
                                    markdown(segment.text)
                                }
                            }
                        }
                        if (links.isNotEmpty()) bubble(bubbleShape(false, mine, meets)) { links.forEach { ConversationLinkRow(it, onLink) } }
                    }
                }
                // Selecting takes the cards' titles too, so a post of links alone still has words to select.
                if (selecting) androidx.compose.foundation.text.selection.SelectionContainer(Modifier.testTag("post-selectable")) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) { content() }
                } else content()
            }
            // A post on its way shows how far its files have got as a thin bar under it, as iOS (ChannelView.swift:685).
            if (post.sending) session.sendingProgress[post.id]?.let { progress ->
                ai.nuphos.android.ui.chat.UploadProgressBar(progress, Modifier.testTag("channel-upload-progress"))
            }
            // An agent's files show below its words, every group in one grid.
            if (post.downloads.isNotEmpty()) ChannelFiles(post.downloads.map { TransferUpload(it, emptyList()) }, mine, session::transferGroup, allowed, downloads, emptyIsGone = true, onLink = onLink)
            post.artifacts.forEach { ai.nuphos.android.ui.chat.ToolCardView(it, onLink) }
            // The objects it names, under its words (#6602).
            if (post.refs.isNotEmpty()) EntityTray(post.refs, session.entities) { onLink(it.ref.url) }
            // Under the bubble on its side, as on Desktop; the add button joins the chips once there are some.
            ai.nuphos.android.ui.chat.ReactionChips(reactions, viewer, if (canReact) setReaction else null,
                if (canReact) ({ picking = true }) else null, alignEnd = mine)
            if (picking && viewer != null) ai.nuphos.android.ui.chat.ReactionPicker(onPick = { emoji ->
                picking = false
                // Picking one the viewer already gave keeps it: the chip takes it back.
                if (reactions.none { it.emoji == emoji && it.reactedBy(viewer) }) setReaction(emoji, true)
            }, onDismiss = { picking = false })
        }
        if (!mine) Spacer(Modifier.width(48.dp))
    }
    }
}

/** Takes [extra] past the column's end, into the side a bubble leaves free. */
private fun Modifier.bleedEnd(extra: Dp) = layout { measurable, constraints ->
    val bleed = extra.roundToPx()
    val placeable = measurable.measure(if (constraints.hasBoundedWidth) constraints.copy(maxWidth = constraints.maxWidth + bleed) else constraints)
    layout(minOf(placeable.width, constraints.maxWidth), placeable.height) { placeable.place(0, 0) }
}

/** The widest a transcript row reads, as iOS `readableWidth()`. */
internal val READABLE_WIDTH = 720.dp

/** 18 corners; on the sender's side, 6 at the top of a run's first bubble and 4 wherever it meets another. */
internal fun bubbleShape(first: Boolean, mine: Boolean, meets: Meets = Meets()): RoundedCornerShape {
    val top = when { meets.above -> 4.dp; first -> 6.dp; else -> 18.dp }
    val bottom = if (meets.below) 4.dp else 18.dp
    return if (mine) RoundedCornerShape(topStart = 18.dp, topEnd = top, bottomEnd = bottom, bottomStart = 18.dp)
    else RoundedCornerShape(topStart = top, topEnd = 18.dp, bottomEnd = 18.dp, bottomStart = bottom)
}

@Composable
internal fun bubbleColor(flashed: Boolean, mine: Boolean) = when {
    flashed -> MaterialTheme.colorScheme.primary.copy(alpha = 0.3f)
    mine -> MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)
    // iOS `Theme.sunken`.
    else -> MaterialTheme.colorScheme.primaryContainer
}

/** The quoted post as a filled block: its author, then two muted lines, as iOS (ChannelView.swift:713-731). */
@Composable
private fun ReplyQuote(reply: ChannelReply, onClick: () -> Unit) {
    val description = "${reply.authorName} ${reply.text}"
    // iOS `.padding(.horizontal, -4)`: 4 into the bubble's padding on both sides, not only the leading one.
    Column(Modifier.layout { measurable, constraints ->
        val bleed = 4.dp.roundToPx()
        val placeable = measurable.measure(constraints.copy(maxWidth = if (constraints.hasBoundedWidth) constraints.maxWidth + 2 * bleed else constraints.maxWidth))
        layout((placeable.width - 2 * bleed).coerceAtLeast(0), placeable.height) { placeable.place(-bleed, 0) }
    }.widthIn(max = 240.dp).clip(RoundedCornerShape(10.dp))
        .background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)).clickable(onClick = onClick)
        .semantics(mergeDescendants = true) { contentDescription = description }
        .padding(horizontal = 10.dp, vertical = 7.dp).testTag("channel-reply-quote"), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(reply.authorName, style = IosText.caption.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.secondary, maxLines = 1)
        Text(reply.text, style = IosText.caption, color = LocalMuted.current, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** A centered time above a post that follows a pause of more than 15 minutes or starts a new day: 12 regular, muted, as iOS. */
@Composable
private fun TimeDivider(at: java.time.Instant) {
    Text(ChatTime.label(at), style = IosText.caption, color = LocalMuted.current,
        textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(top = 4.dp).testTag("channel-time"))
}

private val AVATAR = 20.dp

@Composable
private fun SenderAvatar(post: ChannelPost) {
    if (post.isAgent) { AgentAvatar(post.senderId, runtime = post.runtime, size = AVATAR); return }
    Box(Modifier.size(AVATAR).clip(CircleShape).background(MaterialTheme.colorScheme.primary),
        contentAlignment = Alignment.Center) {
        Text(post.name.split(' ').filter { it.isNotBlank() }.take(2).joinToString("") { it.take(1).uppercase() },
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 8.sp, lineHeight = 8.sp), color = MaterialTheme.colorScheme.onPrimary)
        post.avatarURL?.let { coil3.compose.AsyncImage(it, null, Modifier.size(AVATAR), contentScale = ContentScale.Crop) }
    }
}

@Composable
private fun PausedLine(text: String) = CapsuleLine(text, "channel-paused") {
    Icon(Icons.Outlined.Pause, null, Modifier.size(9.dp), tint = MaterialTheme.colorScheme.tertiary)
}

/** A line from the chat itself while a live voice call holds the Bot's posts back. */
@Composable
private fun VoiceTranscriptHeldLine() = CapsuleLine(stringResource(R.string.live_voice_transcript_held), "live-voice-transcript-held") {
    Icon(painterResource(R.drawable.live_voice_lucide_audio_lines), null, Modifier.size(11.dp), tint = MaterialTheme.colorScheme.tertiary)
}

@Composable
private fun CapsuleLine(text: String, tag: String, icon: @Composable () -> Unit) {
    // A centered capsule with a hairline edge, as iOS (ChannelView.swift:793-806).
    Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        Row(Modifier.border(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.08f), CircleShape)
            .padding(horizontal = 12.dp, vertical = 6.dp).testTag(tag), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            icon()
            Text(text, style = IosText.caption, color = MaterialTheme.colorScheme.secondary)
        }
    }
}

/** "Answered in Inbox" under a person's answers, on the side of their bubble, as iOS shows it. */
@Composable
private fun AnsweredInInboxLine(mine: Boolean) {
    Row(Modifier.fillMaxWidth().padding(top = 2.dp, start = 4.dp, end = 4.dp).semantics(mergeDescendants = true) {}.testTag("channel-answered-in-inbox"),
        horizontalArrangement = Arrangement.spacedBy(4.dp, if (mine) Alignment.End else Alignment.Start), verticalAlignment = Alignment.CenterVertically) {
        Icon(painterResource(R.drawable.home_tab_inbox), null, Modifier.size(10.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        // Regular 11 sp, as iOS caption2 and Desktop's 11 px line.
        Text(stringResource(R.string.chats_answered_in_inbox), style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Normal, letterSpacing = 0.sp),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** A record Nuphos left in the chat, muted, as Desktop and iOS show it. */
@Composable
private fun RecordLine(text: String) {
    Text(text, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).testTag("channel-record"),
        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/**
 * Stays in the list so the line can leave in place, not vanish with their row. It keeps a sliver of
 * height when empty: a list skips an empty first item, and that would read as being away from the end.
 */
@Composable
internal fun TypingSlot(agents: List<ChannelAgent>, gap: androidx.compose.ui.unit.Dp = 12.dp, workOf: (String) -> (() -> Unit)? = { null }, fallback: Boolean = false) {
    var last by remember { mutableStateOf(agents) }
    var lastFallback by remember { mutableStateOf(fallback) }
    SideEffect {
        if (agents.isNotEmpty()) {
            last = agents
            lastFallback = fallback
        }
    }
    // Live channel turns wait WORK_LINE_SETTLE_MS before opening/closing so a brief check does not flash;
    // a fallback reflects confirmed work and shows/clears immediately.
    val working = agents.isNotEmpty()
    var shown by remember { mutableStateOf(working && fallback) }
    LaunchedEffect(working, fallback) {
        if (shown != working) {
            if (!fallback && !(lastFallback && !working)) delay(WORK_LINE_SETTLE_MS)
            shown = working
        }
    }
    val rise = with(LocalDensity.current) { WORK_LINE_RISE.roundToPx() }
    val fade = tween<Float>(WORK_LINE_MOTION_MS)
    val move = tween<androidx.compose.ui.unit.IntOffset>(WORK_LINE_MOTION_MS)
    val grow = tween<androidx.compose.ui.unit.IntSize>(WORK_LINE_MOTION_MS)
    Box(Modifier.fillMaxWidth().heightIn(min = 1.dp)) {
        AnimatedVisibility(
            visible = shown,
            enter = fadeIn(fade) + slideInVertically(move) { rise } + expandVertically(grow, expandFrom = Alignment.Top) +
                scaleIn(fade, initialScale = 0.8f, transformOrigin = TransformOrigin(0f, 1f)),
            exit = fadeOut(fade) + slideOutVertically(move) { rise } + shrinkVertically(grow, shrinkTowards = Alignment.Top) +
                scaleOut(fade, targetScale = 0.8f, transformOrigin = TransformOrigin(0f, 1f)),
        ) { Box(Modifier.padding(bottom = gap)) { TypingRow(agents.ifEmpty { last }, open = shown, workOf, fallback = if (agents.isNotEmpty()) fallback else lastFallback) } }
    }
}

/**
 * One line under the chat while its agents work, as on Desktop (#5500): their faces, and — when one
 * works alone — what it is doing in its own words, on the shimmering line a conversation's turn uses.
 * Several at once are named instead: one step cannot speak for all of them.
 */
@Composable
private fun TypingRow(agents: List<ChannelAgent>, open: Boolean, workOf: (String) -> (() -> Unit)?, fallback: Boolean = false) {
    val store = LocalAgentStore.current
    val names = agents.map { agent -> agent.title.ifBlank { stringResource(R.string.chats_bot) } }
    val crew = if (fallback) "" else agents.joinToString(" ") { it.sessionId }
    // The last words and whose they were, so a step that describes nothing leaves them standing.
    // A crew that changed is another speaker, and its sentence is not theirs to go on saying.
    var held by remember { mutableStateOf("" to "") }
    // A line that closed forgets its words, as on Desktop. The row stays composed while it leaves, so a
    // turn that starts before it has gone would otherwise begin with the last turn's words.
    var closed by remember { mutableStateOf(false) }
    // Each turn counts; a new one shows its first words at once, not after the last turn's hold.
    var turn by remember { mutableIntStateOf(0) }
    val thisTurn = if (open && closed) turn + 1 else turn
    val previous = if (held.first == crew && !(open && closed)) held.second else ""
    val words = when {
        // Guard so fallback never inherits prior live-turn step text; rendered text uses "Thinking…".
        fallback -> ""
        names.size > 2 -> pluralStringResource(R.plurals.chats_working_others, names.size - 2, names[0], names[1], names.size - 2)
        names.size == 2 -> stringResource(R.string.chats_working_two, names[0], names[1])
        else -> RuntimeObservation.heldWords(previous,
            agents.firstOrNull()?.let { store.agentRuntime(it.sessionId) }, open = agents.size == 1)
    }
    SideEffect {
        if (held != crew to words) held = crew to words
        if (closed == open) closed = !open
        if (turn != thisTurn) turn = thisTurn
    }
    // Named for who is at work rather than for the step, which changes every few seconds.
    val label = if (names.size == 1) stringResource(R.string.chats_is_thinking, names[0]) else words
    val faces = agents.map { ChatFace(it.sessionId, it.title, agent = ChatFace.Agent(it.avatar, it.provider, it.avatarBackground)) }
    val alone = agents.singleOrNull()
    val elapsed = if (fallback) null else workElapsed(alone?.let { store.runStartedAt(it.sessionId) }, live = open)
    // One agent's own work, which this viewer may open, makes the line a capsule that opens it.
    // The fallback indicator stays lightweight and borderless (avatar + subtle status line).
    val onOpen = if (fallback) null else alone?.let { workOf(it.sessionId) }?.takeIf { open }
    val shape = CircleShape
    val opens = if (onOpen == null) Modifier else Modifier.clip(shape)
        .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
        .clickable(onClickLabel = stringResource(R.string.chats_working_open), role = Role.Button, onClick = onOpen)
        .heightIn(min = 40.dp).padding(start = 6.dp, end = 10.dp)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
        modifier = Modifier.testTag("channel-work-line").then(opens).semantics(mergeDescendants = true) { contentDescription = label }) {
        // 28 as iOS (ChannelView.swift:848-849).
        ChatIcon(faces, names.firstOrNull().orEmpty(), 28.dp)
        // Until the agent says what it is at, the line says it is thinking.
        val thinking = stringResource(R.string.convtext_phase_thinking)
        val text = if (fallback) thinking else heldAtLeast(words.ifEmpty { thinking }, WORK_STEP_HOLD_MS, thisTurn)
        ActivityText(text, live = true, modifier = Modifier.weight(1f), maxLines = 1, period = WORK_SHIMMER_MS)
        if (elapsed != null) Text(elapsed, style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, modifier = Modifier.testTag("channel-work-elapsed"))
        if (onOpen != null) Icon(painterResource(R.drawable.chats_lucide_chevron_right), null, Modifier.size(16.dp),
            tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The latest [value], each shown at least [millis]: steps that come quicker are skipped. A new [turn] starts over. */
@Composable
private fun heldAtLeast(value: String, millis: Long, turn: Int): String {
    var shown by remember(turn) { mutableStateOf(value) }
    val latest by rememberUpdatedState(value)
    LaunchedEffect(turn) { snapshotFlow { latest }.conflate().collect { shown = it; delay(millis) } }
    return shown
}

/** The working line waits this long before it shows or goes, and each step it names stays at least [WORK_STEP_HOLD_MS]. */
internal const val WORK_LINE_SETTLE_MS = 400L
internal const val WORK_STEP_HOLD_MS = 600L
/** It rises [WORK_LINE_RISE] as it grows from 0.8 in, and sinks back as it goes; its words shimmer every 2 s. */
private const val WORK_LINE_MOTION_MS = 300
private val WORK_LINE_RISE = 8.dp
private const val WORK_SHIMMER_MS = 2_000

/** How long a run has gone on, counted each second while the line shows; held once it leaves. */
@Composable
private fun workElapsed(since: Instant?, live: Boolean): String? {
    if (since == null) return null
    val seconds by produceState(workSeconds(since, Instant.now()), since, live) {
        while (live) { value = workSeconds(since, Instant.now()); delay(1_000) }
    }
    return ChatRow.formatWorkDuration(seconds)
}

/** Whole seconds since a run started; a start ahead of this device's clock counts as none. */
internal fun workSeconds(since: Instant, now: Instant): Int =
    java.time.Duration.between(since, now).seconds.coerceIn(0, Int.MAX_VALUE.toLong()).toInt()

/** Three dots that brighten in a wave. With system animations off, the transition holds them still. */
@Composable
internal fun TypingDots(modifier: Modifier = Modifier, size: androidx.compose.ui.unit.Dp = 7.dp) {
    val wave = rememberInfiniteTransition(label = "typing").animateFloat(0f, 1f,
        infiniteRepeatable(tween(durationMillis = 1_200, easing = LinearEasing)), label = "wave")
    // 7 apart by 5, in the muted color, as iOS (ChannelView.swift:869-889).
    val color = LocalMuted.current
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(size * 5 / 7)) {
        repeat(3) { index ->
            // Read while drawing, so the wave never recomposes the row.
            Box(Modifier.size(size).graphicsLayer {
                val phase = (wave.value - index / 3f + 1f) % 1f
                alpha = 0.35f + 0.65f * (1f - abs(phase * 2f - 1f))
            }.background(color, CircleShape))
        }
    }
}

/** The conversation composer, posting to the chat: photos, files, paste and dictation work as there. */
@Composable
private fun ChannelComposer(session: ChannelSession, writable: Boolean, waking: ChannelSession.BoxWake? = null,
                            onStartCall: (() -> Unit)? = null, callDisabledReason: String? = null) {
    val context = androidx.compose.ui.platform.LocalContext.current.applicationContext
    val store = LocalAgentStore.current
    val auth = LocalAuthSession.current
    val account = auth.user?.id
    // Drafts persist per chat, like a conversation's.
    val draft = remember(account, session.teamId, session.channelId, auth.generation, AiAccess.revision) {
        account?.let { auth.composerDrafts.bind(it, session.teamId, ai.nuphos.android.session.ComposerDrafts.Destination.Chat(session.channelId),
            AiAccess.bind(auth.token.orEmpty())) }
    }
    session.sendError?.let { message ->
        NuphosAlertDialog(onDismissRequest = { session.sendError = null }, title = { Text(stringResource(R.string.chats_send_failed_title)) },
            text = { Text(message) }, confirmButton = { NuphosDialogButton(onClick = { session.sendError = null }) { Text(stringResource(R.string.chats_ok)) } })
    }
    ai.nuphos.android.ui.chat.ChatComposer(
        isStreaming = false,
        onSend = { submission ->
            val user = auth.user
            // Captured now: a post whose upload outlives this account, workspace or consent is never sent.
            val generation = auth.generation
            val account = user?.id
            val workspace = store.workspaceRevision
            val consent = AiAccess.revision
            val allowed = {
                auth.generation == generation && auth.user?.id == account && store.workspaceRevision == workspace &&
                    AiAccess.revision == consent && store.selectedTeam?.id == session.teamId && auth.aiAllowed && !session.readOnly
            }
            // A post in a Bot's 1:1 chat suggests that Bot in the system share sheet (#5751).
            val bot = session.botId?.let { id -> store.bots.firstOrNull { it.sessionId == id && it.isBot } }
            // The store's scope: leaving the chat must not cancel an upload or a wake already under way.
            session.send(submission, user?.id, user?.name, user?.avatar, store.workScope, allowed,
                posted = { bot?.let { ai.nuphos.android.session.BotShareShortcuts.push(context, it, session.teamId, session.channelId, store.workScope, allowed) } },
                waking = waking)
        },
        canSubmit = writable && auth.aiAllowed && store.selectedTeam?.id == session.teamId,
        // `@` offers the chat's other people (#8656), its own agents, by name, then the viewer's other Bots and tasks, as their links (#6301).
        // Their presence and turns change while the chat is open and the menu shows neither, so they do not re-read the list.
        mentions = if (store.selectedTeam?.id != session.teamId) null
        else session.agents.map { it.copy(presence = null, runtimeState = null) }.let { agents ->
            val token = auth.token
            remember(store, session.teamId, session.channelId, session.botId, agents, token, account) {
                ai.nuphos.android.ui.chat.SessionMentionSource(session.teamId, session.botId, agents.mapTo(mutableSetOf()) { it.sessionId },
                    people = {
                        if (token == null) emptyList()
                        else ai.nuphos.android.ui.chat.SessionMention.chatPeople(
                            ai.nuphos.android.data.SessionSharingApi(token, session.teamId, session.channelId), account)
                    }) {
                    ai.nuphos.android.ui.chat.SessionMention.chatFirst(agents, store.mentionableSessions(session.teamId))
                }
            }
        },
        draft = draft,
        draftingEnabled = draft != null && auth.aiAllowed,
        // A post that failed goes back into the composer.
        rejectedSubmission = session.unsent,
        onRejectedRestored = { session.unsent = null },
        sharedSubmission = session.shared,
        onSharedTaken = { session.shared = null },
        placeholder = stringResource(R.string.chats_message_placeholder, session.title),
        // Choosing to reply raises the keyboard.
        focusRequest = session.replyRequests,
        onStartCall = onStartCall,
        callDisabledReason = callDisabledReason,
    )
}

/**
 * The post the next one answers, above the composer, as iOS `ReplyChip` (ChannelView.swift:891-919):
 * who in the body colour, then the quote on up to two lines in the muted one, both in `caption`; × cancels.
 */
@Composable
internal fun ReplyChip(reply: ChannelReply, onCancel: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(NuphosRadius.card)
        .background(colors.surfaceContainerHigh).padding(start = 12.dp, end = 8.dp, top = 8.dp, bottom = 8.dp).testTag("channel-reply-chip"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(Icons.AutoMirrored.Outlined.Reply, null, Modifier.size(12.dp), tint = colors.onSurfaceVariant)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(stringResource(R.string.chats_replying_to, reply.authorName), style = IosText.caption, fontWeight = FontWeight.Medium,
                color = colors.secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(reply.text, style = IosText.caption, color = colors.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.testTag("channel-reply-chip-text"))
        }
        Icon(Icons.Outlined.Cancel, stringResource(R.string.chats_cancel_reply),
            Modifier.size(17.dp).clip(CircleShape).clickable(role = Role.Button, onClick = onCancel), tint = colors.onSurfaceVariant)
    }
}

/** "Name words": the name stands out, the words follow. */
@Composable
private fun quoted(name: String, text: String): AnnotatedString = buildAnnotatedString {
    withStyle(SpanStyle(fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface)) { append(name) }
    append(" ")
    append(text)
}

