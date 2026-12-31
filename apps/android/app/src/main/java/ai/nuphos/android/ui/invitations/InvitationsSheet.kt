package ai.nuphos.android.ui.invitations

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import android.text.format.DateUtils
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.Instants
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.ui.members.RoleSummary
import ai.nuphos.android.ui.members.teamRoleName
import ai.nuphos.android.ui.profile.TeamAvatar
import ai.nuphos.android.ui.theme.NuphosRadius

private fun teamOf(invitation: TeamInvitation) =
    Team(id = invitation.teamId, name = invitation.teamName, avatarUrl = invitation.team?.avatarUrl)

/** "Editor · 2 days ago"; the age is left out when the backend sent no usable time. */
@Composable
private fun invitationSubtitle(invitation: TeamInvitation): String {
    val role = teamRoleName(invitation.role)
    val invitedAt = Instants.parse(invitation.invitedAt) ?: return role
    val now = System.currentTimeMillis()
    val age = DateUtils.getRelativeTimeSpanString(minOf(invitedAt.toEpochMilli(), now), now, DateUtils.MINUTE_IN_MILLIS)
    return stringResource(R.string.invitations_subtitle, role, age.toString())
}

/** The card on Home that says an invitation is waiting; it is shown only when one is. */
@Composable
fun InvitationsBanner(store: InvitationsStore, onOpen: () -> Unit) {
    if (store.state.joining != null) {
        store.state.error?.let { message ->
            NuphosTextButton(onClick = onOpen) { Text("$message · " + stringResource(R.string.invitations_review)) }
        }
        return
    }
    val invitations = store.state.invitations
    if (invitations.isEmpty()) return
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        contentColor = MaterialTheme.colorScheme.onSurface,
        shape = NuphosRadius.card,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("invitations-banner"),
    ) {
        Row(Modifier.padding(start = 12.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(horizontalArrangement = Arrangement.spacedBy((-10).dp)) {
                invitations.take(3).reversed().forEach { invitation ->
                    TeamAvatar(teamOf(invitation), size = 36.dp,
                        modifier = Modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh, RoundedCornerShape(10.dp)).padding(2.dp))
                }
            }
            Spacer(Modifier.width(12.dp))
            Text(
                if (invitations.size == 1) stringResource(R.string.invitations_banner_one, invitations.first().teamName)
                else pluralStringResource(R.plurals.invitations_count, invitations.size, invitations.size),
                Modifier.weight(1f), style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
            NuphosTextButton(onClick = onOpen, modifier = Modifier.heightIn(min = 44.dp)) { Text(stringResource(R.string.invitations_review)) }
        }
    }
}

/** The invitations waiting for an answer, one card each, with Accept and Reject. */
@Composable
fun InvitationRows(store: InvitationsStore, enabled: Boolean = true) {
    val state = store.state
    // A message for an invitation that has left the list (answered, then the read back failed) has no card to sit on.
    val listError = state.error?.takeIf { state.errorId == null || state.invitations.none { it.id == state.errorId } }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        listError?.let { message ->
            Row(Modifier.fillMaxWidth().testTag("invitations-error"), verticalAlignment = Alignment.CenterVertically) {
                Text(message, Modifier.weight(1f), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                NuphosTextButton(enabled = enabled && !state.refreshing, onClick = { store.retry(null) }) { Text(stringResource(R.string.invitations_retry)) }
            }
        }
        if (state.refreshing && !state.loaded) {
            InvitationSkeleton(); InvitationSkeleton()
        }
        if (state.loaded && state.joining == null && state.invitations.isEmpty()) InvitationsEmpty()
        state.invitations.forEach { invitation ->
            InvitationCard(
                invitation,
                busy = state.busyId != null || state.joining != null || !enabled,
                working = state.busyId == invitation.id,
                error = state.error.takeIf { state.errorId == invitation.id },
                onAccept = { store.accept(invitation) },
                onReject = { store.reject(invitation) },
                onRetry = { store.retry(invitation) },
            )
        }
    }
}

@Composable
private fun InvitationCard(
    invitation: TeamInvitation, busy: Boolean, working: Boolean, error: String?,
    onAccept: () -> Unit, onReject: () -> Unit, onRetry: () -> Unit,
) {
    Surface(
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shape = NuphosRadius.card,
        modifier = Modifier.fillMaxWidth().testTag("invitation:${invitation.id}"),
    ) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                TeamAvatar(teamOf(invitation), size = 48.dp)
                Column(Modifier.weight(1f)) {
                    Text(invitation.teamName, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(invitationSubtitle(invitation), style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            // A role newer than the app gets no summary rather than another role's, as on iOS.
            RoleSummary(invitation.role, Modifier.testTag("invitation-role:${invitation.id}"))
            if (error != null) {
                Text(error, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.testTag("invitation-error:${invitation.id}"))
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                NuphosTextButton(onClick = onReject, enabled = !busy, modifier = Modifier.heightIn(min = 44.dp)) {
                    Text(stringResource(R.string.invitations_reject))
                }
                NuphosFilledButton(onClick = if (error != null) onRetry else onAccept, enabled = !busy, modifier = Modifier.heightIn(min = 44.dp)) {
                    // The label stays in place under the spinner so the button keeps its width while it works.
                    Box(contentAlignment = Alignment.Center) {
                        Text(stringResource(if (error != null) R.string.invitations_retry else R.string.invitations_accept),
                            Modifier.alpha(if (working) 0f else 1f))
                        if (working) NuphosSpinner(Modifier.size(18.dp), color = MaterialTheme.colorScheme.onPrimary)
                    }
                }
            }
        }
    }
}

/** A card-shaped placeholder while the first read of the list is in flight. */
@Composable
private fun InvitationSkeleton() {
    val pulse by rememberInfiniteTransition(label = "invitation-skeleton").animateFloat(
        initialValue = 0.4f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(800), RepeatMode.Reverse), label = "alpha",
    )
    val bar = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f)
    Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, shape = NuphosRadius.card,
        modifier = Modifier.fillMaxWidth().alpha(pulse).testTag("invitation-skeleton")) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Box(Modifier.size(48.dp).clip(RoundedCornerShape(12.dp)).background(bar))
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Box(Modifier.height(14.dp).width(140.dp).clip(CircleShape).background(bar))
                    Box(Modifier.height(10.dp).width(96.dp).clip(CircleShape).background(bar))
                }
            }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                Box(Modifier.height(36.dp).width(72.dp).clip(CircleShape).background(bar))
                Box(Modifier.height(36.dp).width(88.dp).clip(CircleShape).background(bar))
            }
        }
    }
}

@Composable
private fun InvitationsEmpty() {
    Column(Modifier.fillMaxWidth().padding(vertical = 32.dp).testTag("invitations-empty"),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Icon(Icons.Outlined.Email, contentDescription = null, Modifier.size(40.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(stringResource(R.string.invitations_none), style = MaterialTheme.typography.titleMedium)
        Text(stringResource(R.string.invitations_empty_hint), style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InvitationsSheet(store: InvitationsStore, onDismiss: () -> Unit) {
    LaunchedEffect(store) { store.refresh() }
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(stringResource(R.string.invitations_title), onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), closeContentDescription = stringResource(R.string.shell_close)) }) {
            Column(Modifier.fillMaxWidth()) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            InvitationRows(store)
            Spacer(Modifier.height(16.dp))
        }
            }
        }
    }
}
