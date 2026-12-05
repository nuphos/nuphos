package ai.nuphos.android.ui.chats

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.outlined.Circle
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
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
import kotlinx.coroutines.launch

/**
 * "+" → New Group Chat (#5825), as on iOS and Desktop: a name and who is in it, and nothing exists
 * until Create. Picking nobody is fine; people and Bots join later from Members. It stays open,
 * with the name and picks, when the chat could not be made.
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
            override suspend fun create(title: String, people: List<String>, bots: List<String>) = store.createGroupChat(title, people, bots)
        }, auth.user?.id, store.addableBots)
    }
    val scope = rememberCoroutineScope()
    var search by remember { mutableStateOf("") }
    LaunchedEffect(state) { state.load() }
    // Gone mid-create, the chat it makes would open after some later sheet instead.
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true,
        confirmValueChange = { it != SheetValue.Hidden || !state.creating })
    ModalBottomSheet(onDismissRequest = { if (!state.creating) onDismiss() }, sheetState = sheet) {
        Column(Modifier.fillMaxWidth().imePadding().testTag("new-group-sheet")) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onDismiss, enabled = !state.creating, modifier = Modifier.testTag("new-group-cancel")) {
                    Text(stringResource(R.string.cancel))
                }
                Text(stringResource(R.string.chats_new_group_chat), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium,
                    textAlign = TextAlign.Center, maxLines = 1)
                Box(Modifier.widthIn(min = 72.dp), contentAlignment = Alignment.Center) {
                    if (state.creating) CircularProgressIndicator(Modifier.size(24.dp).testTag("new-group-creating"))
                    else TextButton(onClick = { scope.launch { state.create()?.let(onCreated) } }, modifier = Modifier.testTag("new-group-create")) {
                        Text(stringResource(R.string.chats_new_bot_create))
                    }
                }
            }
            LazyColumn(Modifier.fillMaxWidth().testTag("new-group-list"), contentPadding = PaddingValues(bottom = 24.dp)) {
                item(key = "name") {
                    OutlinedTextField(state.name, state::rename, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).testTag("new-group-name"),
                        enabled = !state.creating, singleLine = true, label = { Text(stringResource(R.string.chats_new_group_name)) },
                        supportingText = { Text(stringResource(R.string.chats_new_group_name_note)) })
                }
                item(key = "search") {
                    OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp).testTag("new-group-search"),
                        enabled = !state.creating, singleLine = true, placeholder = { Text(stringResource(R.string.chats_new_group_search), maxLines = 1, overflow = TextOverflow.Ellipsis) },
                        leadingIcon = { Icon(Icons.Outlined.Search, null) })
                }
                if (state.alone) item(key = "alone") { Alone(team.name) }
                else {
                    val bots = state.bots(search)
                    if (bots.isNotEmpty()) {
                        item(key = "bots") { SectionLabel(stringResource(R.string.chats_members_your_bots), Modifier.padding(top = 8.dp)) }
                        items(bots, key = { "bot:${it.sessionId}" }) { bot ->
                            Picked(bot.sessionId, state) {
                                MemberRow({ AgentAvatar(bot.sessionId, bot.agentRuntime, 32.dp) }, bot.displayTitle, Modifier.testTag("new-group-bot")) {
                                    PickMark(bot.sessionId in state.picked)
                                }
                            }
                        }
                        item(key = "bots-note") { Note(stringResource(R.string.chats_members_add_bot_note)) }
                    }
                    item(key = "team") { SectionLabel(team.name, Modifier.padding(top = 8.dp)) }
                    if (state.members == null) item(key = "loading") { CircularProgressIndicator(Modifier.padding(20.dp).size(24.dp)) }
                    items(state.people(search), key = { "person:${it.id}" }) { member -> Person(member, state) }
                }
            }
        }
    }
    state.failure?.let { reason ->
        AlertDialog(onDismissRequest = state::dismissFailure, title = { Text(stringResource(R.string.chats_new_group_failed_title)) },
            text = { Text(stringResource(R.string.chats_new_group_failed_body, reason).trim()) },
            confirmButton = { TextButton(onClick = state::dismissFailure) { Text(stringResource(R.string.chat_ok)) } })
    }
}

@Composable
private fun Person(member: TeamMember, state: NewGroupChat) = Picked(member.id, state) {
    MemberRow({ NuphosAvatar(member.asUser(), 32.dp) }, member.displayName, Modifier.testTag("new-group-person"), member.email) {
        PickMark(member.id in state.picked)
    }
}

/** A row that picks or unpicks its Bot or person, read out as a checkbox. */
@Composable
private fun Picked(id: String, state: NewGroupChat, row: @Composable () -> Unit) {
    Box(Modifier.toggleable(id in state.picked, enabled = !state.creating, role = Role.Checkbox) { state.toggle(id) }) { row() }
}

/** Picked or not: a filled check or an empty ring, as iOS marks it. */
@Composable
private fun PickMark(on: Boolean) {
    Icon(if (on) Icons.Filled.CheckCircle else Icons.Outlined.Circle, null, Modifier.padding(end = 12.dp).size(24.dp),
        tint = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline)
}

@Composable
private fun Alone(team: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 24.dp).testTag("new-group-alone"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(painterResource(R.drawable.home_lucide_users), null, Modifier.size(32.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(stringResource(R.string.chats_new_group_alone_title), style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Text(stringResource(R.string.chats_new_group_alone_body, team), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
}
