package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.NewGroupChat
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import kotlinx.coroutines.launch

/** NewGroupChatSheet.swift's rows: a Bot's face to its name, and a person's face to their name and email. */
private val PickGap = 12.dp

/**
 * "+" → New Group Chat (#5825), as on iOS and Desktop: a name and who is in it, and nothing exists
 * until Create. Picking nobody is fine; people and Bots join later from Members. It stays open,
 * with the name and picks, when the chat could not be made.
 *
 * Laid out as iOS's NewGroupChatSheet.swift: glass Cancel and Create in the bar, the search pinned
 * under it, and an inset-grouped List of the name, your Bots, teammates' public Bots and the team.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewGroupChatSheet(onCreated: (String) -> Unit, onDismiss: () -> Unit) {
    val store = LocalAgentStore.current
    val auth = LocalAuthSession.current
    val team = store.selectedTeam ?: return
    val token = auth.token ?: return
    val state = remember(store, team.id, token) {
        NewGroupChat(object : NewGroupChat.Transport {
            override suspend fun members() = NuphosApi.teamMembers(token, team.id, includeRemoved = false)
            override suspend fun directory() = NuphosApi.teamDirectory(token, team.id)
            override suspend fun create(title: String, people: List<String>, bots: List<String>) = store.createGroupChat(title, people, bots)
        }, auth.user?.id, store.addableBots)
    }
    val scope = rememberCoroutineScope()
    var search by remember { mutableStateOf("") }
    LaunchedEffect(state) { state.load() }
    // Gone mid-create, the chat it makes would open after some later sheet instead.
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !state.creating })
    // A grouped List: the cards on the canvas, as the Share sheet.
    val colors = GroupedColors(sheet = MaterialTheme.colorScheme.background, card = MaterialTheme.colorScheme.surface)
    CompositionLocalProvider(LocalGroupedColors provides colors) {
        ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = { if (!state.creating) onDismiss() }, sheetState = sheet, containerColor = colors.sheet) {
            Column(Modifier.fillMaxWidth().imePadding().testTag("new-group-sheet")) {
                ai.nuphos.android.ui.components.NuphosSheetTopBar(modifier = Modifier.weight(1f, fill = false), header = { Column {
                GroupedSheetBar(stringResource(R.string.chats_new_group_chat), "new-group", state.creating, onCancel = onDismiss) {
                    scope.launch { state.create()?.let(onCreated) }
                }
SearchField(search, stringResource(R.string.chats_new_group_search), "new-group-search", filled = true,
                    enabled = !state.creating) { search = it }
} }) {
LazyColumn(Modifier.fillMaxWidth().testTag("new-group-list"),
                    contentPadding = PaddingValues(start = Grouped.margin, end = Grouped.margin, top = ai.nuphos.android.ui.components.LocalNuphosSheetTopInset.current, bottom = 24.dp)) {
                    item(key = "name") {
                        Group(null, footer = stringResource(R.string.chats_new_group_name_note), top = Grouped.firstGap) {
                            GroupedNameField(state.name, stringResource(R.string.chats_new_group_name), "new-group-name",
                                enabled = !state.creating, onChange = state::rename)
                        }
                    }
                    if (state.alone) item(key = "alone") { Alone(team.name) }
                    else {
                        val bots = state.bots(search)
                        if (bots.isNotEmpty()) item(key = "bots") {
                            Group(stringResource(R.string.chats_members_your_bots), footer = stringResource(R.string.chats_members_add_bot_note)) {
                                bots.forEachIndexed { i, bot ->
                                    key(bot.sessionId) {
                                        if (i > 0) RowDivider(Grouped.avatar + PickGap)
                                        Bot(bot.sessionId, bot.agentRuntime, bot.displayTitle, state)
                                    }
                                }
                            }
                        }
                        // Each says whose it is, so the card needs no header; the note above is about your own.
                        val teammateBots = state.teammateBots(search)
                        if (teammateBots.isNotEmpty()) item(key = "teammate-bots") {
                            Group(null) {
                                teammateBots.forEachIndexed { i, bot ->
                                    key(bot.sessionId) {
                                        if (i > 0) RowDivider(Grouped.avatar + PickGap)
                                        Bot(bot.sessionId, null, bot.name, state)
                                    }
                                }
                            }
                        }
                        item(key = "team") {
                            val people = state.people(search)
                            Group(team.name, card = state.members == null || people.isNotEmpty()) {
                                if (state.members == null) Line { Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Spinner() } }
                                else people.forEachIndexed { i, member ->
                                    key(member.id) {
                                        // The invite list's separators run from the face, as iOS draws them there.
                                        if (i > 0) RowDivider(0.dp)
                                        Person(member, state)
                                    }
                                }
                            }
                        }
                    }
                }
}
                BotOwnerNote(state.teammateBotPicked)
            }
        }
    }
    state.failure?.let { reason ->
        NuphosAlertDialog(onDismissRequest = state::dismissFailure, title = { Text(stringResource(R.string.chats_new_group_failed_title)) },
            text = { Text(stringResource(R.string.chats_new_group_failed_body, reason).trim()) },
            confirmButton = { NuphosDialogButton(onClick = state::dismissFailure) { Text(stringResource(R.string.chat_ok)) } })
    }
}

/**
 * A form sheet's navigation bar: Cancel and Create as glass capsules, the title inline between them, a spinner while it
 * creates. Tagged [tag]-cancel, [tag]-create and [tag]-creating.
 */
@Composable
internal fun GroupedSheetBar(title: String, tag: String, creating: Boolean, canCreate: Boolean = true, onCancel: () -> Unit, onCreate: () -> Unit) {
    NuphosSheetHeader(
        title = title,
        leading = { NuphosCloseButton(onClick = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onCancel), contentDescription = stringResource(R.string.cancel), modifier = Modifier.testTag("$tag-cancel"), enabled = !creating) },
        actions = {
            if (creating) Box(Modifier.padding(horizontal = 16.dp).testTag("$tag-creating")) { Spinner() }
            else NuphosSheetTextAction(stringResource(R.string.chats_new_bot_create), onCreate, Modifier.testTag("$tag-create"), enabled = canCreate, emphasized = true)
        },
    )
}

/** A name's row: a plain field with its placeholder, as a TextField in a List. */
@Composable
internal fun GroupedNameField(value: String, label: String, tag: String, enabled: Boolean, modifier: Modifier = Modifier,
    onChange: (String) -> Unit) {
    Line {
        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(label, style = IosText.body, color = LocalMuted.current, maxLines = 1)
            // The placeholder is only drawn: the field itself carries it as its label for TalkBack.
            BasicTextField(value, onChange, modifier.fillMaxWidth().testTag(tag).semantics { contentDescription = label },
                enabled = enabled, singleLine = true,
                textStyle = IosText.body.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary))
        }
    }
}

/** A Bot to pick: its face and name. */
@Composable
private fun Bot(id: String, runtime: String?, name: String, state: NewGroupChat) {
    Line(Modifier.picks(id, state).testTag("new-group-bot"), gap = PickGap, minHeight = Grouped.controlRowHeight) {
        AgentAvatar(id, runtime, Grouped.avatar)
        Text(name, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis,
            style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
        PickMark(id in state.picked)
    }
}

/** A teammate, as ShareSessionSheet.swift's InviteRows: their face, name and email. */
@Composable
private fun Person(member: TeamMember, state: NewGroupChat) {
    Line(Modifier.picks(member.id, state).testTag("new-group-person"), gap = PickGap, minHeight = Grouped.twoLineRowHeight) {
        NuphosAvatar(member.asUser(), Grouped.avatar)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(member.displayName, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
            Text(member.email, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.caption, color = LocalMuted.current)
        }
        PickMark(member.id in state.picked)
    }
}

/** A row that picks or unpicks its Bot or person, read out as a checkbox. */
private fun Modifier.picks(id: String, state: NewGroupChat) =
    toggleable(id in state.picked, enabled = !state.creating, role = Role.Checkbox) { state.toggle(id) }

/** Picked or not, as iOS's PickMark: a filled circle with a check, or an empty ring. */
@Composable
private fun PickMark(on: Boolean) {
    val shape = CircleShape
    if (on) Box(Modifier.size(24.dp).background(MaterialTheme.colorScheme.onSurface, shape), contentAlignment = Alignment.Center) {
        Icon(painterResource(R.drawable.team_lucide_check), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.background)
    }
    else Box(Modifier.size(24.dp).border(1.5.dp, LocalMuted.current.copy(alpha = 0.5f), shape))
}

/** Nobody else to pick, as iOS's ContentUnavailableView on the List's background. */
@Composable
private fun Alone(team: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 32.dp).testTag("new-group-alone"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.home_lucide_users), null, Modifier.size(44.dp), tint = LocalMuted.current)
        Text(stringResource(R.string.chats_new_group_alone_title), style = IosText.title2Bold, color = MaterialTheme.colorScheme.onSurface,
            textAlign = TextAlign.Center)
        Text(stringResource(R.string.chats_new_group_alone_body, team), style = IosText.subheadline, color = LocalMuted.current,
            textAlign = TextAlign.Center)
    }
}
