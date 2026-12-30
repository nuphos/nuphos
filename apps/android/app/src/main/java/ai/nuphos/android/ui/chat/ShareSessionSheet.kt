package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.GeneralAccess
import ai.nuphos.android.data.SessionAccess
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.SharingState
import ai.nuphos.android.ui.chats.ActionLine
import ai.nuphos.android.ui.chats.GroupedColors
import ai.nuphos.android.ui.chats.Group
import ai.nuphos.android.ui.chats.Grouped
import ai.nuphos.android.ui.chats.Line
import ai.nuphos.android.ui.chats.LocalGroupedColors
import ai.nuphos.android.ui.chats.RowDivider
import ai.nuphos.android.ui.chats.SheetBar
import ai.nuphos.android.ui.chats.Spinner
import ai.nuphos.android.ui.chats.AddMark
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import kotlinx.coroutines.launch
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.components.NuphosMenu

/**
 * The Task's Share sheet, as iOS's ShareSessionSheet: a centred title and Done over grouped cards on the
 * canvas, the link, General access, who is in the Task, and Add people. Only the owner changes any of it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ShareSessionSheet(state: SharingState, url: String?, viewerId: String?, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val accessTitles = GeneralAccess.entries.associateWith { stringResource(it.title) }
    var search by remember(state) { mutableStateOf("") }
    var copied by remember(url) { mutableStateOf(false) }
    val colors = GroupedColors(sheet = MaterialTheme.colorScheme.background, card = MaterialTheme.colorScheme.surface)
    LaunchedEffect(state) { state.load() }
    CompositionLocalProvider(LocalGroupedColors provides colors) {
        ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false), containerColor = colors.sheet) {
            Column(Modifier.fillMaxWidth().imePadding()) {
                ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { SheetBar(stringResource(R.string.chat_share_add_people), onDone = onDismiss) }) {
LazyColumn(Modifier.fillMaxWidth().testTag("share-sheet"),
                    contentPadding = PaddingValues(start = Grouped.margin, end = Grouped.margin, top = ai.nuphos.android.ui.components.LocalNuphosSheetTopInset.current, bottom = 24.dp)) {
                    if (url != null) item(key = "link") {
                        // iOS insets a List's first header-less section a full section gap under the bar.
                        Group(null) {
                            ActionLine(R.drawable.dock_lucide_link, stringResource(R.string.chat_share_link), "share-link", color = MaterialTheme.colorScheme.onSurface) {
                                val intent = Intent(Intent.ACTION_SEND).apply {
                                    type = "text/plain"
                                    putExtra(Intent.EXTRA_TEXT, url)
                                }
                                context.startActivity(Intent.createChooser(intent, resources.getString(R.string.chat_share_task)))
                            }
                            RowDivider(0.dp)
                            ActionLine(
                                R.drawable.failed_turn_copy,
                                stringResource(if (copied) R.string.chat_share_copied else R.string.chat_share_copy_link),
                                "share-copy-link",
                            ) {
                                context.getSystemService(ClipboardManager::class.java).setPrimaryClip(
                                    ClipData.newPlainText(resources.getString(R.string.chat_share_clip_label), url),
                                )
                                copied = true
                            }
                        }
                    }
                    val access = state.access
                    if (access == null || state.loadError != null) item(key = "loading") {
                        if (state.loadError == null) Box(Modifier.fillMaxWidth().padding(top = Grouped.sectionGap), contentAlignment = Alignment.Center) {
                            NuphosSpinner(Modifier.size(24.dp).testTag("share-loading"), color = LocalMuted.current)
                        } else Group(null) {
                            Line { Text(state.loadError.orEmpty(), style = IosText.body, color = LocalMuted.current) }
                            RowDivider(0.dp)
                            ActionLine(R.drawable.failed_turn_retry, stringResource(R.string.chat_share_retry), "share-retry",
                                enabled = !state.loading && state.pending == null) { scope.launch { state.load() } }
                        }
                    }
                    if (access != null && state.loadError == null) {
                        item(key = "general") {
                            Group(stringResource(R.string.chat_share_general_access), shape = SingleRow) {
                                TeamAccessRow(state, access, accessTitles) { scope.launch { state.general(it) } }
                            }
                        }
                        item(key = "people") {
                            Group(stringResource(R.string.chat_share_in_this_task), footer = if (state.canManage) null else stringResource(R.string.chat_share_owner_only)) {
                                access.participants.forEachIndexed { i, person ->
                                    if (i > 0) RowDivider(Grouped.avatar + Grouped.inviteGap)
                                    ParticipantRow(state, person, viewerId) { block -> scope.launch { block() } }
                                }
                            }
                        }
                        if (state.canManage) {
                            // Android's receipt for an invite, with Undo; iOS has none.
                            state.added?.let { added -> item(key = "added") {
                                Group(null) {
                                    Line(Modifier.testTag("share-added")) {
                                        Text(stringResource(R.string.chat_share_added, added.displayName), Modifier.weight(1f), style = IosText.body, color = LocalMuted.current)
                                        NuphosTextButton(enabled = state.editable, onClick = { scope.launch { state.undo() } }) {
                                            Text(stringResource(R.string.chat_share_undo_invite), style = IosText.body, color = IosColor.link)
                                        }
                                    }
                                }
                            } }
                            item(key = "add") {
                                Group(stringResource(R.string.chat_share_add_people)) {
                                    InviteCard(state, search, { search = it }, { scope.launch { state.loadMembers() } }) { scope.launch { state.invite(it) } }
                                }
                            }
                        }
                    }
                }
}
            }
        }
    }
    ComputerUseDialog(state) { scope.launch { state.confirmComputer() } }
    state.error?.let { message -> NuphosAlertDialog(onDismissRequest = state::clearError, title = { Text(stringResource(R.string.chat_share_update_failed)) }, text = { Text(message) },
        confirmButton = { NuphosDialogButton(onClick = state::clearError) { Text(stringResource(R.string.chat_ok)) } }) }
}

/** A card of one row is as round as it is tall, as iOS 26 draws an inset-grouped section of one row. */
private val SingleRow = RoundedCornerShape(24.dp)

/** "Also give use of this computer?": an invite the server refused until it does. A group chat's Members asks it too. */
@Composable
internal fun ComputerUseDialog(state: SharingState, onConfirm: () -> Unit) {
    if (state.needsComputer == null) return
    NuphosAlertDialog(onDismissRequest = state::cancelComputer, title = { Text(stringResource(R.string.chat_share_computer_title)) },
        text = { Text(stringResource(R.string.chat_share_computer_body)) },
        confirmButton = { NuphosDialogButton(enabled = state.canInvite, onClick = onConfirm) { Text(stringResource(R.string.chat_continue)) } },
        dismissButton = { NuphosDialogButton(onClick = state::cancelComputer) { Text(stringResource(R.string.cancel)) } })
}

/** iOS's `Picker("Team access")` as a menu: the label, and the value with its up-down chevrons; a plain value for anyone but the owner. */
@Composable
private fun TeamAccessRow(state: SharingState, access: SessionAccess, titles: Map<GeneralAccess, String>, onSelect: (GeneralAccess) -> Unit) {
    val label = stringResource(R.string.chat_share_team_access)
    val value = titles.getValue(access.generalAccess)
    Line(minHeight = Grouped.actionHeight - 2.dp) {
        Text(label, Modifier.weight(1f), style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
        // Only a chat lets the whole team reply; elsewhere replying follows the computer.
        if (!state.canManage) Text(value, style = IosText.body, color = LocalMuted.current)
        else MenuBox(label = "$label: $value", value = value, color = MaterialTheme.colorScheme.onSurface, enabled = state.editable, tag = "share-team-access") { close ->
            GeneralAccess.entries.filter { it != GeneralAccess.Reply || access.generalAccess == GeneralAccess.Reply }.forEach { option ->
                NuphosMenuItem(text = titles.getValue(option), selected = option == access.generalAccess,
                    onClick = { close(); onSelect(option) })
            }
        }
    }
}

@Composable
private fun ParticipantRow(state: SharingState, person: SessionAccess.Participant, viewerId: String?, run: (suspend () -> Unit) -> Unit) {
    val name = if (person.id == viewerId) stringResource(R.string.chats_members_you, person.displayName) else person.displayName
    val role = stringResource(person.roleTitle)
    // iOS's role menu makes the row taller than the Owner's.
    val menu = !person.isOwner && state.canManage
    Line(Modifier.testTag("share-participant"), gap = Grouped.inviteGap,
        minHeight = if (menu) Grouped.controlRowHeight else Grouped.rowHeight) {
        NuphosAvatar(NuphosUser(person.id, person.email, person.name, avatarURL = person.avatarURL.orEmpty()), Grouped.avatar,
            Modifier.alpha(if (person.deactivated) 0.5f else 1f))
        Column(Modifier.weight(1f)) {
            Text(name, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
            // Android's own note; iOS only fades the face.
            if (person.deactivated) Text(stringResource(R.string.chat_share_deactivated), style = IosText.caption, color = LocalMuted.current)
        }
        when {
            person.isOwner -> Text(stringResource(R.string.chat_share_owner), style = IosText.body, color = LocalMuted.current)
            !state.canManage -> Text(role, style = IosText.body, color = LocalMuted.current)
            state.pending == person.id -> Spinner()
            // "Can view": they cannot use the session's computer yet.
            // iOS's role menu is `Theme.body`, darker than the muted Owner beside it.
            else -> MenuBox(label = stringResource(R.string.chat_share_role_for, person.displayName, role), value = role,
                color = MaterialTheme.colorScheme.onSurfaceVariant, enabled = state.editable, tag = "share-role") { close ->
                if (!person.canReply) NuphosMenuItem(text = stringResource(R.string.chat_share_let_reply),
                    leadingIcon = { Icon(painterResource(R.drawable.share_lucide_message_circle), null, Modifier.size(18.dp), tint = it) },
                    onClick = { close(); run { state.letReply(person) } })
                NuphosMenuItem(text = stringResource(R.string.chat_share_remove), destructive = true,
                    leadingIcon = { Icon(painterResource(R.drawable.share_lucide_user_minus), null, Modifier.size(18.dp), tint = it) },
                    onClick = { close(); run { state.remove(person) } })
            }
        }
    }
}

/** A value and its chevrons in [color] that open a menu, as iOS's `Menu` label (`HStack(spacing: 2)`). */
@Composable
private fun MenuBox(label: String, value: String, color: Color, enabled: Boolean, tag: String, items: @Composable ColumnScope.(close: () -> Unit) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.semantics { contentDescription = label }.testTag(tag).alpha(if (enabled) 1f else 0.4f)
            .clickable(enabled = enabled, role = Role.Button) { open = true },
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(value, style = IosText.body, color = color)
            Icon(painterResource(R.drawable.share_lucide_chevrons_up_down), null, Modifier.size(14.dp), tint = color)
        }
        NuphosMenu(expanded = open && enabled, onDismissRequest = { open = false }) { items { open = false } }
    }
}

/** The search field and the teammates not in yet, each added with a tap (ShareSessionSheet.swift:200-234). */
@Composable
private fun InviteCard(state: SharingState, search: String, onSearch: (String) -> Unit, onRetry: () -> Unit, onInvite: (TeamMember) -> Unit) {
    if (state.members != null && state.membersError == null) Line(Modifier.testTag("share-search-row")) {
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (search.isEmpty()) Text(stringResource(R.string.chat_share_search_teammates), style = IosText.body, color = LocalMuted.current, maxLines = 1)
            BasicTextField(search, onSearch, Modifier.fillMaxWidth().testTag("share-search"), singleLine = true,
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                textStyle = IosText.body.copy(color = MaterialTheme.colorScheme.onSurface), cursorBrush = SolidColor(MaterialTheme.colorScheme.primary))
        }
    }
    when {
        state.membersError != null -> {
            Line { Text(state.membersError.orEmpty(), style = IosText.body, color = LocalMuted.current) }
            RowDivider(0.dp)
            ActionLine(R.drawable.failed_turn_retry, stringResource(R.string.chat_share_retry), "share-retry",
                enabled = !state.loading && state.pending == null, onClick = onRetry)
        }
        state.members == null -> Line {
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Spinner() }
        }
        else -> {
            val invitable = state.invitable(search)
            // iOS lists nobody here; Android says so.
            if (invitable.isEmpty()) { RowDivider(0.dp); Line { Text(stringResource(R.string.chat_share_no_teammates), style = IosText.body, color = LocalMuted.current) } }
            invitable.forEach { member ->
                RowDivider(0.dp)
                Line(Modifier.testTag("share-invite-row"), gap = Grouped.inviteGap, minHeight = Grouped.twoLineRowHeight, enabled = state.canInvite, onClick = { onInvite(member) }) {
                    NuphosAvatar(member.asUser(), Grouped.avatar)
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(member.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
                        Text(member.email, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.caption, color = LocalMuted.current)
                    }
                    if (state.pending == member.id) Spinner() else AddMark(stringResource(R.string.chats_members_add, member.displayName))
                }
            }
        }
    }
}
