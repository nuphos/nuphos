package ai.nuphos.android.ui.workspace

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.session.WorkspaceSetupState
import ai.nuphos.android.session.WorkspaceSetupStore
import ai.nuphos.android.ui.invitations.InvitationRows
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkspaceSetupSheet(store: WorkspaceSetupStore, invitations: InvitationsStore? = null, onDismiss: () -> Unit) {
    var name by remember { mutableStateOf("") }
    val state = store.state
    // Answering an invitation reads memberships back, so it and a create or join take turns.
    val answering = invitations?.state?.busyId != null || invitations?.state?.let { it.joining != null && it.refreshing } == true
    DisposableEffect(store) {
        store.open()
        onDispose { store.close() }
    }
    LaunchedEffect(invitations) { invitations?.refresh() }
    // Fully expanded, so Create is never left under the navigation bar of a half-open sheet.
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = {

            NuphosSheetHeader(stringResource(R.string.shell_set_up_workspace), onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), closeContentDescription = stringResource(R.string.shell_close))
}) {
Column(Modifier.fillMaxWidth().imePadding().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.shell_workspace_setup_body))
            if (invitations != null && (invitations.pendingCount > 0 || invitations.state.error != null)) {
                Text(stringResource(R.string.invitations_title), style = MaterialTheme.typography.titleMedium)
                InvitationRows(invitations, enabled = !state.busy)
            }
            state.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            state.message?.let { Text(it) }
            if (state.busy) NuphosLoading(Modifier.fillMaxWidth())
            NuphosFormField(value = name, onValueChange = { name = it }, label = { Text(stringResource(R.string.shell_workspace_name)) },
                enabled = !state.busy && !state.reviewRequired && !answering, singleLine = true, modifier = Modifier.fillMaxWidth())
            NuphosFilledButton(onClick = { store.create(name) }, enabled = !state.busy && !state.reviewRequired && !answering && WorkspaceSetupStore.isValidName(name)) {
                Text(stringResource(R.string.shell_create_workspace))
            }
            Text(stringResource(R.string.shell_workspaces_to_join), style = MaterialTheme.typography.titleMedium)
            state.discoveryError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (state.discoveryLoaded && state.discoverable.isEmpty()) Text(stringResource(R.string.shell_no_workspaces_to_join))
            state.discoverable.forEach { team ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(team.name, Modifier.weight(1f).padding(end = 8.dp))
                    NuphosTonalButton(onClick = { store.join(team.id) }, enabled = !state.busy && !state.reviewRequired && !answering) { Text(stringResource(R.string.shell_join_workspace, team.name)) }
                }
            }
            NuphosTonalButton(onClick = { store.refresh() }, enabled = !state.busy && !answering) { Text(stringResource(R.string.shell_refresh_workspaces)) }
            WorkspaceReview(store)
            NuphosTextButton(onClick = onDismiss) { Text(stringResource(R.string.shell_close)) }
            Spacer(Modifier.height(16.dp))
        }
}
    }
}

/**
 * After a create or join whose result is unknown, the saved teams to pick from or confirm, since writes stay blocked
 * until one is reviewed. Shown only while [WorkspaceSetupState.reviewRequired]; shared by setup and Create team.
 */
@Composable
internal fun ColumnScope.WorkspaceReview(store: WorkspaceSetupStore) {
    val state = store.state
    if (!state.reviewRequired) return
    Text(stringResource(R.string.shell_workspace_may_have_completed))
    Text(stringResource(R.string.shell_saved_workspaces), style = MaterialTheme.typography.titleMedium)
    state.memberships.forEach { team ->
        NuphosTextButton(onClick = { store.reviewSaved(team.id) }, enabled = !state.busy && state.reconciled) { Text(stringResource(R.string.shell_use_workspace, team.name)) }
    }
    NuphosTonalButton(onClick = { store.confirmReviewed() }, enabled = !state.busy && state.reconciled) {
        Text(stringResource(R.string.shell_reviewed_workspaces))
    }
}
