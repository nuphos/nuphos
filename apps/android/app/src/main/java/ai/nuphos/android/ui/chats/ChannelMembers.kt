package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.foundation.Image
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.nuphos.android.R
import ai.nuphos.android.data.SessionAccess
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.BotPresence
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.ChannelMembers
import ai.nuphos.android.ui.agent.ConversationRowInteractions
import ai.nuphos.android.ui.chat.ComputerUseDialog
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import kotlinx.coroutines.launch

private enum class MembersPage { Members, AddBot, AddPeople }

/** iOS's inset-grouped List in ChannelMembersSheet.swift, its points as dp. */
internal object Grouped {
    /** The cards from the sheet's edges. */
    val margin = 16.dp
    /** A row's content from its card's edges. */
    val inset = 16.dp
    /**
     * A row of one line, a row with a trailing pick mark or menu, and a row of a name over an email: iOS 27's
     * 55.7, 58 and 65.7 pt from separator to separator, less the 0.5 dp [RowDivider].
     */
    val rowHeight = 55.2.dp
    val controlRowHeight = 57.5.dp
    val twoLineRowHeight = 65.2.dp
    /** A member's face, and the gap to its name (ChannelMembersSheet.swift:110-111, 122-123). */
    val avatar = 28.dp
    val gap = 10.dp
    /** Add people's face to its name and email (ShareSessionSheet.swift:218). */
    val inviteGap = 12.dp
    /** Above a section without a header, and above one with it (measured, iOS 26 at the 0.85 detent). */
    val sectionGap = 35.dp
    val headerGap = 29.dp
    /** The first section under the bar. */
    val firstGap = 12.dp
    val card = RoundedCornerShape(20.dp)
    val header = TextStyle(fontSize = 17.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold)
    /** A row with a face, and an action row. */
    val actionHeight = 50.dp
    val icon = 16.dp
    val barHeight = 52.dp
    /** The bar's glass buttons, and the search field. */
    val control = 44.dp
    val search = 42.dp
}

/**
 * A group chat's Members (#5313), as iOS's ChannelMembersSheet: its Bots, each with whether it can reply now (#3308),
 * its people, adding either, and leaving, in grouped cards under a centred title and Done. A swipe on a row removes
 * it, as iOS's swipe action; one of your own Bots opens its details through [onOpenBot] once this has closed.
 * [yourBots] are the viewer's Bots that could join it; teammates' public ones come from [members].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChannelMembersSheet(members: ChannelMembers, title: String, agents: List<ChannelAgent>, viewerId: String?,
    yourBots: List<AgentConversation> = emptyList(), teamName: String? = null, canSend: Boolean = true,
    onLeft: () -> Unit = {}, onOpenBot: (String) -> Unit = {}, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var page by remember { mutableStateOf(MembersPage.Members) }
    var leaving by remember { mutableStateOf(false) }
    var search by remember { mutableStateOf("") }
    // The person or Bot a request is changing: its row shows a spinner, as on iOS.
    var pending by remember { mutableStateOf<String?>(null) }
    val swipes = remember { ConversationRowInteractions() }
    LaunchedEffect(members) { members.load() }
    LaunchedEffect(members) { members.loadTeammateBots() }
    LaunchedEffect(members.left) { if (members.left) onLeft() }
    // Each failure once, with Retry; the retry outlives the snackbar it came from.
    members.failure?.let { failure ->
        val message = stringResource(failure.message)
        val retry = stringResource(R.string.chats_members_retry)
        LaunchedEffect(failure) {
            if (snackbar.showSnackbar(message, retry, duration = SnackbarDuration.Long) == SnackbarResult.ActionPerformed)
                scope.launch { failure.retry() }
            else members.dismissFailure()
        }
    }
    fun run(id: String, action: suspend () -> Unit) {
        scope.launch {
            pending = id
            try { action() } finally { pending = null }
        }
    }
    // An add that went through, or now waits on the computer question, goes back to the list.
    fun add(id: String, action: suspend () -> Unit) = run(id) {
        action()
        if (members.failure == null && members.sharing.needsComputer == null) page = MembersPage.Members
    }
    val joined = agents.map { it.sessionId }.toSet()
    val teammateBots = members.teammateBots.filter { it.sessionId !in joined }
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = sheetColor()) {
        Box(Modifier.fillMaxWidth().heightIn(min = 640.dp)) {
            Column(Modifier.fillMaxWidth()) {
                val membersTitle = stringResource(R.string.chats_members)
                ai.nuphos.android.ui.components.NuphosSheetTopBar(modifier = Modifier.weight(1f, fill = false), header = { Column { when (page) {
                    MembersPage.Members -> SheetBar(membersTitle, onClose = onDismiss)
                    MembersPage.AddBot -> SheetBar(stringResource(R.string.chats_members_add_bot), back = membersTitle) { page = MembersPage.Members }
                    MembersPage.AddPeople -> {
                        SheetBar(stringResource(R.string.chat_share_add_people), back = membersTitle) { page = MembersPage.Members; search = "" }
                        SearchField(search) { search = it }
                    }
                } } }) {
LazyColumn(Modifier.fillMaxWidth().testTag("members-sheet"),
                    contentPadding = PaddingValues(start = Grouped.margin, end = Grouped.margin, top = ai.nuphos.android.ui.components.LocalNuphosSheetTopInset.current, bottom = 24.dp)) {
                    when (page) {
                        MembersPage.Members -> membersPage(members, agents, viewerId, canSend, pending, swipes,
                            onAddBot = { page = MembersPage.AddBot }, onAddPeople = { page = MembersPage.AddPeople },
                            onOpenBot = { id -> onDismiss(); onOpenBot(id) },
                            onRemoveBot = { agent -> run(agent.sessionId) { members.removeBot(agent.sessionId) } },
                            onRemovePerson = { person -> run(person.id) { members.removePerson(person) } },
                            onLeave = { leaving = true })
                        MembersPage.AddBot -> {
                            val joinable = yourBots.filter { it.sessionId !in joined }
                            val enabled = pending == null && !members.busy
                            fun addBot(id: String) = add(id) { members.addBot(id) }
                            if (joinable.isNotEmpty() || teammateBots.isEmpty()) item(key = "your-bots") {
                                Group(stringResource(R.string.chats_members_your_bots), top = Grouped.firstGap, footer = stringResource(R.string.chats_members_add_bot_note),
                                    card = joinable.isNotEmpty()) {
                                    joinable.forEachIndexed { i, bot ->
                                        if (i > 0) RowDivider(Grouped.avatar + Grouped.gap)
                                        AddBotLine(bot.sessionId, bot.agentRuntime, bot.displayTitle, bot.presence, enabled, pending == bot.sessionId) { addBot(bot.sessionId) }
                                    }
                                }
                            }
                            // Each says whose it is, so the card needs no header; the note above is about your own.
                            if (teammateBots.isNotEmpty()) item(key = "teammate-bots") {
                                Group(null, top = if (joinable.isEmpty()) Grouped.firstGap else Grouped.sectionGap) {
                                    teammateBots.forEachIndexed { i, bot ->
                                        if (i > 0) RowDivider(Grouped.avatar + Grouped.gap)
                                        AddBotLine(bot.sessionId, null, bot.name, null, enabled, pending == bot.sessionId) { addBot(bot.sessionId) }
                                    }
                                }
                            }
                        }
                        MembersPage.AddPeople -> item(key = "team") {
                            addPeople(members, teamName, search, pending) { member -> add(member.id) { members.addPerson(member) } }
                        }
                    }
                }
}
                // One tap adds a Bot here, so the note is up before the tap.
                BotOwnerNote(page == MembersPage.AddBot && teammateBots.isNotEmpty())
            }
            SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).padding(bottom = 96.dp))
        }
    }
    ComputerUseDialog(members.sharing) { scope.launch { members.confirmComputer(); if (members.failure == null) page = MembersPage.Members } }
    if (leaving) LeaveDialog(members, title, onDismiss = { leaving = false }) {
        leaving = false
        run("leave") { members.leave() }
    }
}

private fun LazyListScope.membersPage(members: ChannelMembers, agents: List<ChannelAgent>, viewerId: String?, canSend: Boolean,
    pending: String?, swipes: ConversationRowInteractions, onAddBot: () -> Unit, onAddPeople: () -> Unit, onOpenBot: (String) -> Unit,
    onRemoveBot: (ChannelAgent) -> Unit, onRemovePerson: (SessionAccess.Participant) -> Unit, onLeave: () -> Unit) {
    item(key = "bots") {
        // A usage reset counts down while the sheet stays open.
        val counting = agents.any { it.presence?.reason == "usage_limit" && it.presence.resetsAt != null }
        val now by produceState(java.time.Instant.now(), counting) {
            while (counting) { kotlinx.coroutines.delay(60_000); value = java.time.Instant.now() }
        }
        Group(stringResource(R.string.chats_bots), top = Grouped.firstGap) {
            agents.forEach { agent ->
                key(agent.sessionId) {
                    // The chat's owner may take out any Bot; anyone else, their own.
                    val yours = viewerId != null && agent.ownerId == viewerId
                    val remove = if (members.isOwner || yours) removeAction(enabled = pending == null && !members.busy) { onRemoveBot(agent) } else null
                    Swipeable("agent:${agent.sessionId}", remove, swipes) {
                        // Your own Bot opens its details, as its post does; anyone else's is only listed.
                        Line(Modifier.testTag("member-row"), onClick = if (yours) { { onOpenBot(agent.sessionId) } } else null) {
                            AgentAvatar(agent.sessionId, agent.provider, Grouped.avatar)
                            // Why it cannot reply, in the backend's words (#7214).
                            Name(agent.title, agent.presence?.note(now))
                            if (pending == agent.sessionId) Spinner() else agent.presence?.let { PresenceTag(it) }
                        }
                    }
                    RowDivider(Grouped.avatar + Grouped.gap)
                }
            }
            if (canSend) ActionLine(R.drawable.members_bot_plus, stringResource(R.string.chats_members_add_bot), "members-add-bot", onClick = onAddBot)
        }
    }
    item(key = "people") {
        val access = members.sharing.access
        Group(stringResource(R.string.chats_members_people)) {
            when {
                access != null -> {
                    members.people.forEach { person ->
                        key(person.id) {
                            val you = person.id == viewerId
                            val name = if (you) stringResource(R.string.chats_members_you, person.displayName) else person.displayName
                            val remove = if (members.isOwner && !person.isOwner)
                                removeAction(enabled = members.sharing.editable && pending == null && !members.busy) { onRemovePerson(person) } else null
                            Swipeable("person:${person.id}", remove, swipes) {
                                Line(Modifier.testTag("person-row")) {
                                    NuphosAvatar(NuphosUser(person.id, person.email, person.name, avatarURL = person.avatarURL.orEmpty()), Grouped.avatar)
                                    Name(name)
                                    if (pending == person.id) Spinner()
                                    else if (person.isOwner) Text(stringResource(R.string.chat_share_owner), style = IosText.body, color = LocalMuted.current)
                                }
                            }
                            RowDivider(Grouped.avatar + Grouped.gap)
                        }
                    }
                    ActionLine(R.drawable.members_user_plus, stringResource(R.string.chat_share_add_people), "members-add-people", onClick = onAddPeople)
                }
                members.sharing.loadError != null -> Line { Text(members.sharing.loadError.orEmpty(), style = IosText.body, color = LocalMuted.current) }
                else -> Line { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Spinner() } }
            }
        }
    }
    item(key = "leave") {
        Group(null) {
            ActionLine(R.drawable.members_log_out, stringResource(R.string.chats_members_leave), "members-leave", IosColor.attention,
                enabled = members.sharing.access != null && pending == null && !members.busy, onClick = onLeave)
        }
    }
}

/** A Bot that could join, with why it cannot reply now when it can't. */
@Composable
private fun AddBotLine(id: String, runtime: String?, name: String, presence: BotPresence?, enabled: Boolean, adding: Boolean, onAdd: () -> Unit) {
    val add = stringResource(R.string.chats_members_add, name)
    Line(Modifier.testTag("add-bot-row"), enabled = enabled, onClick = onAdd) {
        AgentAvatar(id, runtime, Grouped.avatar)
        Name(name)
        presence?.takeIf { it.tag.first != BotPresence.Tone.Ready }?.let { PresenceTag(it) }
        if (adding) Spinner() else AddMark(add)
    }
}

/** The Share sheet's invite list, for the people of this chat's team (ShareSessionSheet.swift:200-234). */
@Composable
private fun addPeople(members: ChannelMembers, teamName: String?, search: String, pending: String?, onAdd: (TeamMember) -> Unit) {
    val sharing = members.sharing
    val invitable = sharing.invitable(search)
    Group(teamName, top = Grouped.firstGap, card = sharing.members == null || sharing.membersError != null || invitable.isNotEmpty()) {
        when {
            sharing.membersError != null -> Line { Text(sharing.membersError.orEmpty(), style = IosText.body, color = LocalMuted.current) }
            sharing.members == null -> Line { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Spinner() } }
            else -> invitable.forEachIndexed { i, member ->
                // The invite list's separators run from the face, as iOS draws them there.
                if (i > 0) RowDivider(0.dp)
                val add = stringResource(R.string.chats_members_add, member.displayName)
                Line(Modifier.testTag("add-person-row"), gap = Grouped.inviteGap, minHeight = Grouped.twoLineRowHeight, enabled = sharing.canInvite && pending == null && !members.busy,
                    onClick = { onAdd(member) }) {
                    NuphosAvatar(member.asUser(), Grouped.avatar)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(member.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
                        Text(member.email, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.caption, color = LocalMuted.current)
                    }
                    if (pending == member.id) Spinner() else AddMark(add)
                }
            }
        }
    }
}

@Composable
private fun LeaveDialog(members: ChannelMembers, title: String, onDismiss: () -> Unit, onLeave: () -> Unit) {
    val heir = members.heir
    NuphosAlertDialog(onDismissRequest = onDismiss, title = { Text(stringResource(R.string.chats_members_leave_title, title)) },
        text = { Text(when {
            members.last -> stringResource(R.string.chats_members_leave_last)
            heir != null -> stringResource(R.string.chats_members_leave_owner, heir.displayName)
            else -> stringResource(R.string.chats_members_leave_member)
        }) },
        confirmButton = { NuphosDialogButton(onClick = onLeave) { Text(stringResource(R.string.chats_members_leave_confirm), color = MaterialTheme.colorScheme.error) } },
        dismissButton = { NuphosDialogButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } })
}

/** iOS's sheet behind the grouped cards, and the cards: white and the light grouped grey. */
@Composable @ReadOnlyComposable private fun sheetColor() = LocalGroupedColors.current?.sheet ?: MaterialTheme.colorScheme.surfaceContainerLowest
@Composable @ReadOnlyComposable private fun cardColor() = LocalGroupedColors.current?.card ?: MaterialTheme.colorScheme.surfaceContainer

/** A sheet that sits on iOS's `Theme.canvas` with `Theme.surface` cards, as the Share sheet, instead of the system grouped greys. */
internal class GroupedColors(val sheet: Color, val card: Color)
internal val LocalGroupedColors = androidx.compose.runtime.compositionLocalOf<GroupedColors?> { null }

/** The sheet's navigation bar: a centred title, Done on the members, a back button on the pages under them. */
@Composable
internal fun SheetBar(title: String, back: String? = null, onDone: (() -> Unit)? = null, onClose: (() -> Unit)? = null, onBack: () -> Unit = {}) {
    NuphosSheetHeader(
        title = title,
        onClose = if (back == null) onClose else null,
        closeContentDescription = stringResource(R.string.shell_close),
        closeModifier = Modifier.testTag("members-close"),
        leading = if (back == null) null else ({
            NuphosIconButton(onClick = onBack, contentDescription = back, modifier = Modifier.testTag("members-back")) { tint ->
                Image(painterResource(R.drawable.login_chevron_left), contentDescription = null, colorFilter = ColorFilter.tint(tint))
            }
        }),
        actions = {
            if (onDone != null) NuphosSheetTextAction(stringResource(R.string.done), onDone, Modifier.testTag("members-done"), emphasized = true)
        },
    )
}

/** iOS 26's glass toolbar button, as a raised capsule. */
@Composable
internal fun GlassButton(modifier: Modifier, shape: Shape, onClick: () -> Unit, enabled: Boolean = true, content: @Composable () -> Unit) {
    Box(modifier.shadow(2.dp, shape).clip(shape).background(sheetColor())
        .border(0.5.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f), shape)
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick).alpha(if (enabled) 1f else 0.4f),
        contentAlignment = Alignment.Center) { content() }
}

/**
 * `.searchable` in the navigation bar's drawer, always shown: a capsule field with a magnifier. [filled] draws it as
 * the grey fill iOS gives it over a grouped List, instead of the raised glass over a sheet.
 */
@Composable
internal fun SearchField(value: String, placeholder: String = stringResource(R.string.chat_share_search_teammates), tag: String = "members-search",
    filled: Boolean = false, enabled: Boolean = true, onChange: (String) -> Unit) {
    val shape = CircleShape
    Row(Modifier.padding(horizontal = Grouped.margin, vertical = 8.dp).fillMaxWidth().height(Grouped.search)
        .then(if (filled) Modifier.clip(shape).background(LocalMuted.current.copy(alpha = 0.12f))
            else Modifier.shadow(1.dp, shape).clip(shape).background(sheetColor())
                .border(0.5.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f), shape))
        .padding(horizontal = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.members_search), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurface)
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(placeholder, style = IosText.body, color = LocalMuted.current, maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicTextField(value, onChange, Modifier.fillMaxWidth().testTag(tag).semantics { contentDescription = placeholder }, enabled = enabled, singleLine = true,
                textStyle = IosText.body.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary))
        }
    }
}

/**
 * A grouped List section: its header above a rounded card, its footer below. [card] false leaves only the header and
 * footer, as an empty iOS section shows.
 */
@Composable
internal fun Group(header: String?, footer: String? = null, card: Boolean = true, shape: Shape = Grouped.card,
    top: Dp = if (header == null) Grouped.sectionGap else Grouped.headerGap, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = top)) {
        header?.let {
            Text(it, Modifier.padding(start = Grouped.inset, end = Grouped.inset, bottom = 8.dp), style = Grouped.header,
                color = LocalMuted.current, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        if (card) Column(Modifier.fillMaxWidth().clip(shape).background(cardColor()), content = content)
        footer?.let {
            Text(it, Modifier.padding(start = Grouped.inset, end = Grouped.inset, top = 8.dp), style = IosText.footnote, color = LocalMuted.current)
        }
    }
}

/**
 * Under a list of Bots while a teammate's is picked or offered: its owner reads the chat without being a member (#8208).
 * TalkBack announces text put into a live region it already knew, and Compose leaves a node with no height out of its
 * tree, so the empty region stays, 1dp high.
 */
@Composable
internal fun BotOwnerNote(shown: Boolean) =
    Text(if (shown) stringResource(R.string.chats_bot_owner_note) else "",
        Modifier.testTag("bot-owner-note").semantics { liveRegion = LiveRegionMode.Polite }.fillMaxWidth()
            .then(if (shown) Modifier.padding(horizontal = Grouped.margin + Grouped.inset, vertical = 8.dp) else Modifier.height(1.dp)),
        style = IosText.footnote, color = LocalMuted.current)

/** A row of a card: [gap] between its leading face and the rest, the trailing detail at the end. */
@Composable
internal fun Line(modifier: Modifier = Modifier, gap: Dp = Grouped.gap, enabled: Boolean = true, minHeight: Dp = Grouped.rowHeight, onClick: (() -> Unit)? = null,
    content: @Composable RowScope.() -> Unit) {
    Row(modifier.fillMaxWidth().background(cardColor())
        .then(if (onClick != null) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick) else Modifier)
        .heightIn(min = minHeight).padding(horizontal = Grouped.inset, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(gap), content = content)
}

@Composable
private fun RowScope.Name(text: String) =
    Text(text, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.body, color = MaterialTheme.colorScheme.onSurface)

/** A name with a [note] under it, in full, when there is one. */
@Composable
private fun RowScope.Name(text: String, note: String?) {
    if (note == null) return Name(text)
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(text, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
        Text(note, Modifier.testTag("member-presence-note"), style = IosText.caption, color = LocalMuted.current)
    }
}

/** iOS's separator: hairline, from the text's start to the card's trailing inset. */
@Composable
internal fun RowDivider(lead: Dp) =
    HorizontalDivider(Modifier.background(cardColor()).padding(start = Grouped.inset + lead, end = Grouped.inset), thickness = 0.5.dp,
        color = MaterialTheme.colorScheme.outlineVariant)

/** A `Label` row: its template icon and title in [color], as iOS's actionRow. */
@Composable
internal fun ActionLine(icon: Int, text: String, tag: String, color: Color = IosColor.link, enabled: Boolean = true, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(cardColor()).clickable(enabled = enabled, role = Role.Button, onClick = onClick).testTag(tag)
        .heightIn(min = Grouped.actionHeight).padding(horizontal = Grouped.inset, vertical = 12.dp)
        .alpha(if (enabled) 1f else 0.4f), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(Grouped.avatar), contentAlignment = Alignment.Center) { Icon(painterResource(icon), null, Modifier.size(Grouped.icon), tint = color) }
        Spacer(Modifier.width(Grouped.gap))
        Text(text, style = IosText.body, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** A row's spinner, as iOS's ProgressView. */
@Composable
internal fun Spinner() = NuphosSpinner(Modifier.size(18.dp).testTag("grouped-pending"), color = LocalMuted.current)

/** The add page's `circle-plus` in brand text. */
@Composable
internal fun AddMark(description: String) =
    Icon(painterResource(R.drawable.members_circle_plus), description, Modifier.size(Grouped.icon), tint = IosColor.link)

/** iOS's destructive swipe: a red Remove. */
@Composable
private fun removeAction(enabled: Boolean, onRemove: () -> Unit) =
    BotSwipeAction("remove", stringResource(R.string.chat_share_remove), icon = null, enabled = enabled, color = IosColor.destructive, invoke = onRemove)

/** A row iOS lets you swipe to remove; without [remove] it only shows. TalkBack gets the same action. */
@Composable
private fun Swipeable(id: String, remove: BotSwipeAction?, swipes: ConversationRowInteractions, content: @Composable () -> Unit) {
    if (remove == null) content()
    else BotRowSwipe(id, leading = null, trailing = remove, interactions = swipes,
        accessibilityActions = if (remove.enabled) listOf(remove.label to remove.invoke) else emptyList(), content = content)
}

/** A Bot's dot and the word for whether it can reply now. */
@Composable
private fun PresenceTag(presence: BotPresence) {
    val (tone, word) = presence.tag
    val color = when (tone) {
        BotPresence.Tone.Ready -> IosColor.success
        BotPresence.Tone.Waiting -> IosColor.attention
        BotPresence.Tone.Down -> IosColor.destructive
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(6.dp).background(color, CircleShape))
        Text(word, style = IosText.caption, color = LocalMuted.current, maxLines = 1)
    }
}
