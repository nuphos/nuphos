package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.groupPhotoBytes
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.agent.dismissRowActionsOnOutsidePress
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.components.PageEmptyState
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalDarkTheme
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.RaisedDark
import ai.nuphos.android.ui.theme.RaisedLight
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.repeatOnLifecycle
import androidx.navigation.NavHostController
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import ai.nuphos.android.ui.components.NuphosMenuItem

/** Whether a chat row has posts the viewer has not read, from the same read state as agents. */
internal object Unread {
    fun AgentConversation.unread(): Boolean {
        this.unread?.boolValue?.let { return it }
        val activity = activitySeq?.numberValue ?: return false
        val read = readSeq?.numberValue ?: return activity > 0
        return activity > read
    }
}

internal fun AgentConversation.hasUnreadPosts(): Boolean = with(Unread) { unread() }

/** Chats where people and agents talk, and each Bot without a chat yet, as on iOS and Desktop. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatsPage(nav: NavHostController, selectedSessionId: String? = null,
    active: Boolean = true) {
    val store = LocalAgentStore.current
    val team = store.selectedTeam?.id
    val scope = rememberCoroutineScope()
    // Refreshed with the list while it is on screen, like the iOS list poll. Only while the
    // screen is resumed: a backgrounded app or a page left behind must not keep reading.
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(store, team, store.workspaceRevision, lifecycle, active) {
        if (!active) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.RESUMED) {
            // The poll does not read the runtimes, so read them once on opening and on each return,
            // as the Tasks page does: a runtime added elsewhere then replaces the first-runtime prompt.
            store.refreshRuntimes()
            while (true) {
                store.loadChannels()
                // The agent list too, as iOS polls it: its runtime states are what a Bot's row reads for its dots.
                store.reload()
                delay(3_000)
            }
        }
    }
    val rows = store.listedBots
    var pinRetry by remember(team, store.workspaceRevision) { mutableStateOf<Pair<AgentConversation, Boolean>?>(null) }
    fun pin(row: AgentConversation, pinned: Boolean) {
        pinRetry = row to pinned
        scope.launch { store.setPinned(row, pinned) }
    }
    if (store.pinActionFailed) NuphosAlertDialog(
        onDismissRequest = store::clearPinActionError,
        text = { Text(stringResource(R.string.shell_action_failed)) },
        dismissButton = { NuphosDialogButton(onClick = store::clearPinActionError) { Text(stringResource(R.string.chats_ok)) } },
        confirmButton = { NuphosDialogButton(onClick = {
            store.clearPinActionError()
            pinRetry?.let { (row, pinned) -> pin(row, pinned) }
        }) { Text(stringResource(R.string.try_again)) } },
    )
    var botArchiveTarget by remember(team, store.workspaceRevision) { mutableStateOf<String?>(null) }
    botArchiveTarget?.let { ai.nuphos.android.ui.agent.ArchiveBotDialog(store, it) { botArchiveTarget = null } }
    ai.nuphos.android.ui.agent.BotArchiveIssueDialog(store)
    // The row actions iOS's Bots page offers (AgentPage.swift rowActions), with the Tasks page's dialogs.
    var renameTarget by remember(team, store.workspaceRevision) { mutableStateOf<AgentConversation?>(null) }
    var unlinkFailed by remember(team, store.workspaceRevision) { mutableStateOf<AgentConversation?>(null) }
    renameTarget?.takeIf { store.canRename(it) }?.let { target ->
        ai.nuphos.android.ui.agent.RenameConversationDialog(store, target) { renameTarget = null }
    }
    if (renameTarget == null) ai.nuphos.android.ui.agent.RowActionErrorDialog(store)
    ai.nuphos.android.ui.agent.WatchErrorDialog(store)
    // iOS unlinks at once, and offers Try again when it fails (AgentStore.swift unlinkParent).
    fun unlink(bot: AgentConversation) {
        store.clearUnlinkError()
        scope.launch { store.unlinkParent(bot); if (store.unlinkError != null) unlinkFailed = bot }
    }
    unlinkFailed?.let { target ->
        NuphosAlertDialog(onDismissRequest = { unlinkFailed = null; store.clearUnlinkError() },
            title = { Text(stringResource(R.string.agent_action_failed)) }, text = { Text(store.unlinkError.orEmpty()) },
            dismissButton = { NuphosDialogButton(onClick = { unlinkFailed = null; store.clearUnlinkError() }) { Text(stringResource(R.string.chats_ok)) } },
            confirmButton = { NuphosDialogButton(onClick = { unlinkFailed = null; unlink(target) }) { Text(stringResource(R.string.try_again)) } })
    }
    val labels = BotActionLabels(
        archive = stringResource(R.string.agent_archive), turnIntoTask = stringResource(R.string.agent_turn_into_task),
        watch = stringResource(R.string.agent_watch), unwatch = stringResource(R.string.agent_unwatch),
        rename = stringResource(R.string.agent_rename), unlink = stringResource(R.string.agent_unlink))
    fun actions(bot: AgentConversation?): List<ai.nuphos.android.ui.agent.ConversationRowAction> =
        if (bot == null) emptyList() else botRowActions(store, bot, labels,
            archive = { botArchiveTarget = bot.sessionId },
            turnIntoTask = { scope.launch { store.setBot(bot, false) } },
            watch = { scope.launch { store.setWatching(bot) } },
            rename = { store.clearRowActionError(); renameTarget = bot },
            unlink = { unlink(bot) })
    val swipes = remember(team, store.workspaceRevision) { ai.nuphos.android.ui.agent.ConversationRowInteractions() }
    val listState = androidx.compose.foundation.lazy.rememberLazyListState()
    // As a List does on iOS, scrolling closes an open swipe.
    LaunchedEffect(listState.isScrollInProgress) { if (listState.isScrollInProgress) swipes.dismiss() }
    val pinOff = painterResource(R.drawable.bot_pin_off)
    val pinOn = painterResource(R.drawable.bot_pin)
    val archiveIcon = androidx.compose.ui.graphics.vector.rememberVectorPainter(Icons.Outlined.Archive)
    // A Bot's chat is made on the first tap. The list stays up meanwhile, so a failure has a place to show.
    fun openBot(botId: String) {
        scope.launch(kotlinx.coroutines.Dispatchers.Main.immediate) {
            val chat = store.openBotChat(botId) ?: return@launch
            nav.navigate("channel/${android.net.Uri.encode(chat)}") { launchSingleTop = true }
        }
    }
    store.botChatError?.let { message ->
        NuphosAlertDialog(
            onDismissRequest = { store.clearBotChatError() },
            text = { Text(message) },
            dismissButton = { NuphosDialogButton(onClick = { store.clearBotChatError() }) { Text(stringResource(R.string.chats_ok)) } },
            confirmButton = { NuphosDialogButton(onClick = {
                val botId = store.botChatFailedId
                store.clearBotChatError()
                botId?.let(::openBot)
            }) { Text(stringResource(R.string.try_again)) } },
        )
    }
    val notices = remember { SnackbarHostState() }
    LaunchedEffect(store.notice) { store.notice?.let { notices.showSnackbar(it); store.notice = null } }
    val showInitialLoading = store.hasRuntimes != false && !store.channelsLoaded && store.botsList.isEmpty()
    Box(Modifier.fillMaxSize()) {
        // No pull to refresh, as iOS's Bots list: the store reloads quietly on entry, without a spinner.
        Box(Modifier.fillMaxSize().testTag("chats-page")) {
            when {
                // Like iOS, no "+" either: a Bot would have nothing to run on.
                store.hasRuntimes == false -> RefreshableChatsState { ai.nuphos.android.ui.agent.FirstRuntimePrompt() }
                showInitialLoading -> RefreshableChatsState {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = LocalMuted.current)
                        Text(
                            stringResource(R.string.chats_loading),
                            style = IosText.subheadline,
                            modifier = Modifier.padding(top = 12.dp),
                            color = LocalMuted.current,
                        )
                    }
                }
                // As iOS's: an empty workspace says what a Bot is, and the top bar's "+" makes the first one.
                rows.isEmpty() && store.pins.isEmpty() -> RefreshableChatsState {
                    PageEmptyState(
                        icon = R.drawable.home_tab_bots,
                        title = stringResource(R.string.chats_empty_title),
                        message = stringResource(R.string.chats_empty_body),
                        tag = "bots.empty",
                    )
                }
                else -> LazyColumn(
                    Modifier
                        .fillMaxSize()
                        .background(MaterialTheme.colorScheme.surface)
                        .testTag("chats-list")
                        .dismissRowActionsOnOutsidePress(swipes),
                    state = listState,
                    contentPadding = LocalNuphosChromeInsets.current,
                ) {
                    if (store.pins.isNotEmpty()) item(key = "pinned-bots-shelf") {
                        PinShelf(
                            store.pins,
                            status = { pinStatus(it, store.bots + store.conversations) },
                            typing = { it.botTyping(store::typingIn) },
                            enabled = !store.savingPins,
                            onOpen = { row ->
                                if (row.isChannel) nav.navigate("channel/${android.net.Uri.encode(row.sessionId)}") { launchSingleTop = true }
                                else openBot(row.sessionId)
                            },
                            onUnpin = { pin(it, false) },
                        )
                    }
                    items(rows, key = { it.sessionId }) { row ->
                        // As iOS's `acted`: a Bot's chat acts on its Bot; a group chat has no Bot, so only Pin.
                        val bot = (if (row.isChannel) row.botId else row.sessionId)?.let(store::botRow)?.takeIf { it.isBot }
                        val rowActions = actions(bot)
                        val pinned = store.isPinned(row)
                        val pinLabel = pinActionLabel(row, pinned)
                        val archive = rowActions.firstOrNull { it.id == "archive" }
                        BotRowSwipe(row.sessionId,
                            leading = BotSwipeAction("pin", pinLabel, if (pinned) pinOff else pinOn, !store.savingPins) { pin(row, !pinned) },
                            trailing = archive?.let { BotSwipeAction("archive", it.label, archiveIcon, it.enabled, invoke = it.invoke) },
                            interactions = swipes,
                            accessibilityActions = listOf<Pair<String, () -> Unit>>(pinLabel to { pin(row, !pinned) }) +
                                rowActions.filter { it.enabled }.map { it.label to it.invoke }) {
                            ChatRow(row, typing = row.botTyping(store::typingIn), selected = row.sessionId == selectedSessionId, opening = store.openingBotId == row.sessionId,
                                pinned = pinned, pinEnabled = !store.savingPins, onPin = { pin(row, !pinned) }, actions = rowActions) {
                                // A tap on any row first closes an open swipe, as on iOS.
                                if (swipes.revealedId != null) swipes.dismiss()
                                else if (row.isChannel) nav.navigate("channel/${android.net.Uri.encode(row.sessionId)}") { launchSingleTop = true }
                                else openBot(row.sessionId)
                            }
                        }
                    }
                }
            }
        }
        SnackbarHost(notices, Modifier.align(Alignment.BottomCenter).padding(bottom = LocalNuphosChromeInsets.current.calculateBottomPadding()))
    }
}

/** An empty, loading, or setup state still dispatches pull-to-refresh on `Theme.canvas` and scrolls when taller than the viewport. */
@Composable
private fun RefreshableChatsState(content: @Composable () -> Unit) {
    BoxWithConstraints(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        val minHeight = maxHeight
        LazyColumn(Modifier.fillMaxSize(), contentPadding = LocalNuphosChromeInsets.current) {
            item {
                Box(Modifier.fillParentMaxWidth().heightIn(min = minHeight - LocalNuphosChromeInsets.current.calculateTopPadding() - LocalNuphosChromeInsets.current.calculateBottomPadding()), contentAlignment = Alignment.Center) {
                    content()
                }
            }
        }
    }
}

@Composable
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
internal fun ChatRow(chat: AgentConversation, typing: Boolean, selected: Boolean, opening: Boolean,
    pinned: Boolean, pinEnabled: Boolean, onPin: () -> Unit,
    actions: List<ai.nuphos.android.ui.agent.ConversationRowAction> = emptyList(), onOpen: () -> Unit) {
    val unread = chat.isChannel && chat.hasUnreadPosts()
    val title = if (chat.isChannel) chat.displayTitleForChat else chat.displayTitle
    val preview = chat.previewLine
    var menu by remember { mutableStateOf(false) }
    val typingLabel = stringResource(R.string.chats_is_typing, title)
    val unreadLabel = stringResource(R.string.chats_unread_posts)
    val openingLabel = stringResource(R.string.chats_opening)
    val heading = MaterialTheme.colorScheme.onSurface
    val muted = LocalMuted.current
    val stamp = heading.copy(alpha = 0.28f)
    val surfaceColor = MaterialTheme.colorScheme.surface
    val rowBackground = if (selected) muted.copy(alpha = 0.12f).compositeOver(surfaceColor) else surfaceColor
    val disc = if (LocalDarkTheme.current) RaisedDark else RaisedLight
    Box { BotPreviewMenu(expanded = menu, onDismissRequest = { menu = false }) {
        BotConversationPreview(chat)
        PinAction(chat, pinned, pinEnabled) { menu = false; onPin() }
        actions.forEach { action ->
            NuphosMenuItem(text = action.label, leadingIcon = { Icon(action.icon, null, tint = it) }, enabled = action.enabled,
                modifier = Modifier.testTag("bot-menu-${action.id}:${chat.sessionId}"),
                onClick = { menu = false; action.invoke() })
        }
    }
    // Laid out as iOS's ListRow (ConversationRow.swift): a 26dp state gutter, a 45dp avatar, 13dp to
    // the text, the title line over a preview that always holds two lines, 12dp above and 14.5dp below.
    Row(
        Modifier.fillMaxWidth()
            .background(rowBackground)
            .combinedClickable(enabled = !opening, onClick = onOpen,
                onLongClick = { menu = true }, onLongClickLabel = stringResource(R.string.chats_more_actions))
            .testTag("chat-row:${chat.sessionId}").semantics {
                contentDescription = listOfNotNull(title, if (typing) typingLabel else preview, unreadLabel.takeIf { unread }, openingLabel.takeIf { opening }).joinToString(", ")
            }
            // The chevron's glyph ends 16dp from the edge, as on iOS: its icon box carries 7dp of its own.
            .padding(top = 12.dp, bottom = 14.5.dp, end = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Held open when empty, so a state never moves the row.
        Box(Modifier.width(RowGutter), contentAlignment = Alignment.Center) {
            if (unread) Box(Modifier.size(10.7.dp).clip(CircleShape).background(heading).testTag("chat-unread"))
        }
        // Every Bot sits on a raised disc with a hairline ring, beneath the art and its runtime badge;
        // a group's faces keep their cluster.
        val group = (chat.faces?.size ?: 0) >= 2
        val ring = heading.copy(alpha = 0.12f)
        Box(Modifier.size(RowAvatar).then(if (group) Modifier else Modifier.drawBehind {
            drawCircle(disc)
            drawCircle(ring, radius = size.minDimension / 2 - 0.5f, style = androidx.compose.ui.graphics.drawscope.Stroke(1f))
        }).testTag("chat-avatar"), contentAlignment = Alignment.Center) {
            if (chat.isChannel) ChatIcon(chat.faces.orEmpty(), title, RowAvatar, chat.groupPhoto)
            else AgentAvatar(chat.sessionId, chat.agentRuntime, RowAvatar)
        }
        Spacer(Modifier.width(13.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.5.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, Modifier.weight(1f).testTag("chat-title"), style = IosText.headline, color = heading,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.width(8.dp))
                Text(HistoryTime.stamp(chat.lastActiveAt), Modifier.testTag("chat-stamp:${chat.sessionId}"),
                    style = IosText.footnote.copy(fontFeatureSettings = "tnum"), color = stamp, maxLines = 1)
                // The time and the chevron share the name's line, 11.2dp apart as on iOS: the icon box adds 7dp.
                Box(Modifier.padding(start = 4.dp).size(20.dp), contentAlignment = Alignment.Center) {
                    if (opening) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = stamp)
                    else Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, null, Modifier.size(20.dp).testTag("chat-chevron"), tint = stamp)
                }
            }
            // Two lines always held (even when empty or short), matching iOS `lineLimit(2, reservesSpace: true)`
            // so every row keeps one uniform pitch. As iMessage does, typing dots stand in for the post (#4508).
            Box(Modifier.fillMaxWidth().padding(end = 7.dp).testTag("chat-preview:${chat.sessionId}")) {
                Text(if (typing) "" else preview.orEmpty(), style = IosText.subheadline.copy(lineHeight = 22.sp),
                    color = heading.copy(alpha = 0.52f), minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (typing) {
                    Box(Modifier.height(20.dp), contentAlignment = Alignment.CenterStart) {
                        TypingDots(size = 5.dp)
                    }
                }
            }
        }
    }
    }
}

/** iOS `ListRowMetrics`: the state gutter before the avatar, and the avatar. */
internal val RowGutter = 26.dp
internal val RowAvatar = 45.dp

/** An unnamed chat is called by its one other member, which is how a Bot's 1:1 chat gets its name. */
internal val AgentConversation.displayTitleForChat: String
    @Composable get() = title.ifBlank { faces?.singleOrNull()?.name?.takeIf { it.isNotBlank() } ?: stringResource(R.string.chats_untitled_chat) }

/** Where a group's faces sit in a 36dp box, whoever spoke last largest: left, top and size. */
internal val ChatCluster = listOf(Triple(0f, 0f, 24f), Triple(18f, 12f, 18f), Triple(5f, 22f, 14f))

/**
 * A chat's icon: a group's own photo, the one other member's face, or up to three members clustered
 * as in the design system. A chat with nobody else shows its title's initials.
 */
@Composable
internal fun ChatIcon(faces: List<ChatFace>, title: String, size: Dp, groupPhoto: String? = null) {
    val photo = remember(groupPhoto) {
        groupPhotoBytes(groupPhoto)?.let { BitmapFactory.decodeByteArray(it, 0, it.size)?.asImageBitmap() }
    }
    when {
        photo != null -> Image(photo, null, Modifier.size(size).clip(CircleShape).testTag("chat-group-photo"),
            contentScale = ContentScale.Crop)
        faces.isEmpty() -> NuphosAvatar(NuphosUser(id = "", name = title), size)
        faces.size == 1 -> Face(faces[0], size)
        // Each face's ring cuts the faces beneath it out, so it is whatever lies behind the icon.
        else -> Box(Modifier.size(size).graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }) {
            val scale = size / 36.dp
            faces.take(ChatCluster.size).forEachIndexed { index, face ->
                val (x, y, disc) = ChatCluster[index]
                Box(
                    Modifier.offset((x - 2).dp * scale, (y - 2).dp * scale).size((disc + 4).dp * scale)
                        .drawBehind { drawCircle(Color.Black, blendMode = BlendMode.Clear) },
                )
                Box(
                    Modifier.offset(x.dp * scale, y.dp * scale).size(disc.dp * scale).clip(CircleShape)
                        .background(MaterialTheme.colorScheme.surfaceVariant),
                ) { Face(face, disc.dp * scale, showBadge = false) }
            }
        }
    }
}

@Composable
private fun Face(face: ChatFace, size: Dp, showBadge: Boolean = true) {
    if (face.agent != null) AgentAvatar(face.id, face.agent.provider, size, showBadge)
    else NuphosAvatar(NuphosUser(id = face.id, name = face.name, avatarURL = face.avatarURL.orEmpty()), size)
}
