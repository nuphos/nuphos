package ai.nuphos.android.ui.members

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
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
import ai.nuphos.android.ui.components.NuphosMenuDivider
import ai.nuphos.android.ui.components.NuphosMenuItem
import ai.nuphos.android.ui.components.NuphosMenu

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
                // The server confirmed the leave, so the team goes even if the follow-up read fails.
                val saved = runCatching { WorkspaceApi(token).memberships() }.getOrNull()
                    ?: store.teams.filter { it.id != team.id }
                store.acceptMemberships(saved, null)
                onLeft()
            }, strings, store.workScope)
        created
    }
    TeamMembersPage(members)
}

private val ROLES = listOf("ADMINISTRATOR", "EDITOR", "VIEWER")

/** What a confirm dialog is about to do. */
private sealed interface Confirm {
    data class Remove(val member: TeamMember) : Confirm
    data class Cancel(val invitation: TeamInvitation) : Confirm
    /** A role change says what the new role can do before it goes out (#6839). */
    data class Role(val member: TeamMember, val role: String) : Confirm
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
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        state.error?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("members-error")) }
        state.notice?.let { Text(it, modifier = Modifier.testTag("members-notice")) }
        if (state.refreshing && !state.loaded) NuphosLoading(Modifier.fillMaxWidth())
        if (store.canManage) InviteForm(store, locked)
        Section(stringResource(R.string.members_section_members)) {
            state.members.forEach { member ->
                MemberRow(store, member, locked, onRole = { confirm = Confirm.Role(member, it) }, onRemove = { confirm = Confirm.Remove(member) })
            }
        }
        if (state.invitations.isNotEmpty()) Section(stringResource(R.string.members_section_invitations)) {
            state.invitations.forEach { invitation ->
                InvitationRow(invitation, manage = store.canManage, locked = locked,
                    onResend = { store.resend(invitation) }, onCancel = { confirm = Confirm.Cancel(invitation) })
            }
        }
        if (store.canLeave && state.loaded) {
            NuphosTonalButton(onClick = { confirm = Confirm.Leave }, enabled = !locked, modifier = Modifier.fillMaxWidth().testTag("members-leave"),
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
        is Confirm.Role -> {
            val name = teamRoleName(ask.role)
            ConfirmDialog(stringResource(R.string.team_role_change_confirm, ask.member.displayName, name, teamRoleSummaryRes(ask.role)?.let { stringResource(it) }.orEmpty()),
                name, destructive = false, onDismiss = { confirm = null }) { store.setRole(ask.member, ask.role, name) }
        }
        Confirm.Leave -> ConfirmDialog(stringResource(R.string.members_leave_confirm),
            stringResource(R.string.members_leave), onDismiss = { confirm = null }) { store.leave() }
        null -> Unit
    }
}

@Composable
private fun ConfirmDialog(message: String, action: String, destructive: Boolean = true, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    NuphosAlertDialog(
        onDismissRequest = onDismiss,
        text = { Text(message) },
        confirmButton = {
            NuphosDialogButton(onClick = { onDismiss(); onConfirm() }, modifier = Modifier.testTag("confirm-action")) {
                Text(action, color = if (destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
            }
        },
        dismissButton = { NuphosDialogButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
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
        NuphosFormField(value = email, onValueChange = { email = it }, singleLine = true, enabled = !locked,
            label = { Text(stringResource(R.string.members_email)) }, modifier = Modifier.fillMaxWidth().testTag("members-invite-email"))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box {
                NuphosTonalButton(onClick = { picking = true }, enabled = !locked, modifier = Modifier.testTag("members-invite-role")) {
                    Text(stringResource(R.string.members_role) + ": " + teamRoleName(role))
                }
                NuphosMenu(expanded = picking, onDismissRequest = { picking = false }) {
                    ROLES.forEach { option ->
                        NuphosMenuItem(text = teamRoleName(option), supportingText = teamRoleSummaryRes(option)?.let { stringResource(it) },
                            onClick = { role = option; picking = false }, selected = option == role,
                            modifier = Modifier.testTag("invite-role:$option"))
                    }
                }
            }
            NuphosFilledButton(onClick = { store.invite(email, role) { email = "" } }, enabled = !locked && email.isNotBlank(),
                modifier = Modifier.testTag("members-invite-send")) {
                Text(stringResource(R.string.members_invite))
            }
        }
        // One line for the chosen role, and a link to what each role can do.
        RoleSummary(role)
    }
}

@Composable
private fun MemberRow(store: TeamMembersStore, member: TeamMember, locked: Boolean, onRole: (String) -> Unit, onRemove: () -> Unit) {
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
        Text(if (store.isOwner(member)) stringResource(R.string.members_owner) else teamRoleName(member.role),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (store.canChange(member)) Box {
            NuphosTapIcon(onClick = { menu = true }, enabled = !locked, modifier = Modifier.testTag("member-menu:${member.id}")) {
                Icon(Icons.Outlined.MoreVert, stringResource(R.string.members_actions, member.displayName))
            }
            NuphosMenu(expanded = menu, onDismissRequest = { menu = false }) {
                ROLES.forEach { option ->
                    NuphosMenuItem(text = teamRoleName(option), supportingText = teamRoleSummaryRes(option)?.let { stringResource(it) },
                        selected = option == member.role,
                        modifier = Modifier.testTag("member-role:${member.id}:$option"),
                        // Choosing the role it already has changes nothing, so there is nothing to confirm.
                        onClick = { menu = false; if (option != member.role) onRole(option) })
                }
                NuphosMenuDivider()
                NuphosMenuItem(text = stringResource(R.string.members_remove), destructive = true,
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
            Text(teamRoleName(invitation.role), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (manage) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            NuphosTextButton(onClick = onResend, enabled = !locked) { Text(stringResource(R.string.members_resend)) }
            NuphosTextButton(onClick = onCancel, enabled = !locked) { Text(stringResource(R.string.members_cancel_invite), color = MaterialTheme.colorScheme.error) }
        }
    }
}
