package ai.nuphos.android.ui.invitations

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.ui.profile.TeamAvatar

/** The role an invitation gives, in words. */
@Composable
internal fun roleLabel(role: String?): String = stringResource(when (role) {
    "ADMINISTRATOR" -> R.string.team_role_admin
    "VIEWER" -> R.string.team_role_viewer
    else -> R.string.team_role_editor
})

/** The strip on Home that says an invitation is waiting; it is shown only when one is. */
@Composable
fun InvitationsBanner(store: InvitationsStore, onOpen: () -> Unit) {
    if (store.pendingCount == 0) return
    Surface(
        color = MaterialTheme.colorScheme.secondaryContainer,
        contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
        modifier = Modifier.fillMaxWidth().testTag("invitations-banner"),
    ) {
        Row(Modifier.padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.invitations_banner), Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
            TextButton(onClick = onOpen) { Text(stringResource(R.string.invitations_view)) }
        }
    }
}

/** The invitations waiting for an answer, each with Accept and Reject. */
@Composable
fun InvitationRows(store: InvitationsStore, enabled: Boolean = true) {
    val state = store.state
    state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
    if (state.refreshing && !state.loaded) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (state.loaded && state.invitations.isEmpty()) Text(stringResource(R.string.invitations_none))
    state.invitations.forEach { invitation ->
        InvitationRow(invitation, busy = state.busyId != null || !enabled, working = state.busyId == invitation.id,
            onAccept = { store.accept(invitation) }, onReject = { store.reject(invitation) })
    }
}

@Composable
private fun InvitationRow(invitation: TeamInvitation, busy: Boolean, working: Boolean, onAccept: () -> Unit, onReject: () -> Unit) {
    Column(Modifier.fillMaxWidth().testTag("invitation:${invitation.id}"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            TeamAvatar(Team(id = invitation.teamId, name = invitation.teamName, avatarUrl = invitation.team?.avatarUrl), size = 40.dp)
            Column(Modifier.weight(1f)) {
                Text(invitation.teamName, style = MaterialTheme.typography.titleMedium, maxLines = 1)
                Text(stringResource(R.string.invitations_invited_as, roleLabel(invitation.role)),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (working) CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onAccept, enabled = !busy) { Text(stringResource(R.string.invitations_accept)) }
            OutlinedButton(onClick = onReject, enabled = !busy) { Text(stringResource(R.string.invitations_reject)) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InvitationsSheet(store: InvitationsStore, onDismiss: () -> Unit) {
    LaunchedEffect(store) { store.refresh() }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Text(stringResource(R.string.invitations_title), style = MaterialTheme.typography.headlineSmall)
            InvitationRows(store)
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.shell_close)) }
            Spacer(Modifier.height(16.dp))
        }
    }
}
