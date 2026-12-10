package ai.nuphos.android.ui.members

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material3.*
import androidx.compose.runtime.*
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.TeamMembersApi
import ai.nuphos.android.data.WorkspaceApi
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.TeamMembersStore
import ai.nuphos.android.ui.components.NuphosAvatar

/** Builds the members store for [team] and shows its page; [onLeft] runs after the viewer has left. */
@Composable
fun TeamMembersHost(store: AgentStore, team: Team, user: NuphosUser, onLeft: () -> Unit) {
    val auth = LocalAuthSession.current
    val scope = rememberCoroutineScope()
    val strings = androidx.compose.ui.platform.LocalResources.current
    val members = remember(store, team.id, store.workspaceRevision, auth.generation, auth.token, AiAccess.revision) {
        val accountGeneration = auth.generation
        val token = auth.token.orEmpty()
        val access = AiAccess.bind(token)
        val revision = store.workspaceRevision
        val current = { auth.generation == accountGeneration && auth.token == token && auth.user?.id == user.id &&
            access() && store.workspaceRevision == revision && store.selectedTeam?.id == team.id }
        lateinit var created: TeamMembersStore
        created = TeamMembersStore(TeamMembersApi(token, team.id), scope, user.id, team.ownerID, team.isAdministrator, current,
            { if (current()) auth.signOut(NuphosApi.Failure.Unauthorized.message) },
            {
                scope.launch {
                    // The server confirmed the leave, so the team goes even if the follow-up read fails.
                    val saved = runCatching { WorkspaceApi(token).memberships() }.getOrNull()
                        ?: store.teams.filter { it.id != team.id }
                    store.acceptMemberships(saved, null)
                    onLeft()
                }
            }, strings)
        created
    }
    TeamMembersPage(members)
}

private val ROLES = listOf("ADMINISTRATOR", "EDITOR", "VIEWER")

@Composable
private fun roleName(role: String?): String = stringResource(when (role) {
    "ADMINISTRATOR" -> R.string.team_role_admin
    "VIEWER" -> R.string.team_role_viewer
    else -> R.string.team_role_editor
})

/** What a confirm dialog is about to do. */
private sealed interface Confirm {
    data class Remove(val member: TeamMember) : Confirm
    data class Cancel(val invitation: TeamInvitation) : Confirm
    data object Leave : Confirm
}

/** The team's people and invitations; an admin can also invite, change roles and remove. */
@Composable
fun TeamMembersPage(store: TeamMembersStore) {
    val state = store.state
    var confirm by remember { mutableStateOf<Confirm?>(null) }
    DisposableEffect(store) {
        store.refresh()
        onDispose { store.close() }
    }
    val locked = state.busy != null
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        state.error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("members-error")) }
        state.notice?.let { Text(it, modifier = Modifier.testTag("members-notice")) }
        if (state.refreshing && !state.loaded) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (store.canManage) InviteForm(store, locked)
        Section(stringResource(R.string.members_section_members)) {
            state.members.forEach { member -> MemberRow(store, member, locked, onRemove = { confirm = Confirm.Remove(member) }) }
        }
        if (state.invitations.isNotEmpty()) Section(stringResource(R.string.members_section_invitations)) {
            state.invitations.forEach { invitation ->
                InvitationRow(invitation, manage = store.canManage, locked = locked,
                    onResend = { store.resend(invitation) }, onCancel = { confirm = Confirm.Cancel(invitation) })
            }
        }
        if (store.canLeave && state.loaded) {
            OutlinedButton(onClick = { confirm = Confirm.Leave }, enabled = !locked, modifier = Modifier.fillMaxWidth().testTag("members-leave"),
                colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)) {
                Text(stringResource(R.string.members_leave))
            }
        }
        Spacer(Modifier.height(16.dp))
    }
    when (val ask = confirm) {
        is Confirm.Remove -> ConfirmDialog(stringResource(R.string.members_remove_confirm, ask.member.displayName),
            stringResource(R.string.members_remove), onDismiss = { confirm = null }) { store.remove(ask.member) }
        is Confirm.Cancel -> ConfirmDialog(stringResource(R.string.members_cancel_confirm, ask.invitation.inviteeEmail),
            stringResource(R.string.members_cancel_invite), onDismiss = { confirm = null }) { store.cancel(ask.invitation) }
        Confirm.Leave -> ConfirmDialog(stringResource(R.string.members_leave_confirm),
            stringResource(R.string.members_leave), onDismiss = { confirm = null }) { store.leave() }
        null -> Unit
    }
}

@Composable
private fun ConfirmDialog(message: String, action: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(message) },
        confirmButton = { TextButton(onClick = { onDismiss(); onConfirm() }) { Text(action, color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 4.dp))
        Column(verticalArrangement = Arrangement.spacedBy(4.dp), content = content)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun InviteForm(store: TeamMembersStore, locked: Boolean) {
    var email by remember { mutableStateOf("") }
    var role by remember { mutableStateOf("EDITOR") }
    var picking by remember { mutableStateOf(false) }
    Section(stringResource(R.string.members_invite_title)) {
        OutlinedTextField(value = email, onValueChange = { email = it }, singleLine = true, enabled = !locked,
            label = { Text(stringResource(R.string.members_email)) }, modifier = Modifier.fillMaxWidth().testTag("members-invite-email"))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box {
                OutlinedButton(onClick = { picking = true }, enabled = !locked) {
                    Text(stringResource(R.string.members_role) + ": " + roleName(role))
                }
                DropdownMenu(expanded = picking, onDismissRequest = { picking = false }) {
                    ROLES.forEach { option ->
                        DropdownMenuItem(text = { Text(roleName(option)) }, onClick = { role = option; picking = false },
                            trailingIcon = { if (option == role) Icon(Icons.Outlined.Check, null) })
                    }
                }
            }
            Button(onClick = { store.invite(email, role) { email = "" } }, enabled = !locked && email.isNotBlank(),
                modifier = Modifier.testTag("members-invite-send")) {
                Text(stringResource(R.string.members_invite))
            }
        }
    }
}

@Composable
private fun MemberRow(store: TeamMembersStore, member: TeamMember, locked: Boolean, onRemove: () -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).testTag("member:${member.id}"), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        NuphosAvatar(member.asUser(), size = 40.dp)
        Column(Modifier.weight(1f)) {
            Text(member.displayName, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (member.email.isNotEmpty() && member.email != member.displayName) {
                Text(member.email, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Text(if (store.isOwner(member)) stringResource(R.string.members_owner) else roleName(member.role),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (store.canChange(member)) Box {
            IconButton(onClick = { menu = true }, enabled = !locked, modifier = Modifier.testTag("member-menu:${member.id}")) {
                Icon(Icons.Outlined.MoreVert, stringResource(R.string.members_actions, member.displayName))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                ROLES.forEach { option ->
                    val name = roleName(option)
                    DropdownMenuItem(text = { Text(name) }, trailingIcon = { if (option == member.role) Icon(Icons.Outlined.Check, null) },
                        onClick = { menu = false; store.setRole(member, option, name) })
                }
                HorizontalDivider()
                DropdownMenuItem(text = { Text(stringResource(R.string.members_remove), color = MaterialTheme.colorScheme.error) },
                    onClick = { menu = false; onRemove() })
            }
        }
    }
}

@Composable
private fun InvitationRow(invitation: TeamInvitation, manage: Boolean, locked: Boolean, onResend: () -> Unit, onCancel: () -> Unit) {
    Column(Modifier.fillMaxWidth().testTag("invitation:${invitation.id}")) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(invitation.inviteeEmail, Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(roleName(invitation.role), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (manage) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            TextButton(onClick = onResend, enabled = !locked) { Text(stringResource(R.string.members_resend)) }
            TextButton(onClick = onCancel, enabled = !locked) { Text(stringResource(R.string.members_cancel_invite), color = MaterialTheme.colorScheme.error) }
        }
    }
}
