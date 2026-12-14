package ai.nuphos.android.ui.members

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.model.TeamRoleCapability
import ai.nuphos.android.model.roleCapabilities
import ai.nuphos.android.ui.theme.IosColor

/** The role's name, the same word Desktop and iOS use. */
@StringRes
fun teamRoleNameRes(role: String?): Int = when (role) {
    "ADMINISTRATOR" -> R.string.team_role_administrator
    "VIEWER" -> R.string.team_role_viewer
    else -> R.string.team_role_editor
}

/** One line on what the role may do, for the role menus, the invite form and invitation cards. */
@StringRes
fun teamRoleSummaryRes(role: String?): Int = when (role) {
    "ADMINISTRATOR" -> R.string.team_role_summary_administrator
    "VIEWER" -> R.string.team_role_summary_viewer
    else -> R.string.team_role_summary_editor
}

/** The words for a row of [ai.nuphos.android.model.TEAM_ROLE_CAPABILITIES]. */
@StringRes
fun teamCapabilityRes(id: String): Int = when (id) {
    "view-team" -> R.string.team_capability_view_team
    "chat" -> R.string.team_capability_chat
    "query-databases" -> R.string.team_capability_query_databases
    "use-credentials" -> R.string.team_capability_use_credentials
    "edit-shared-work" -> R.string.team_capability_edit_shared_work
    "change-databases" -> R.string.team_capability_change_databases
    "change-monitors" -> R.string.team_capability_change_monitors
    "write-team-knowledge" -> R.string.team_capability_write_team_knowledge
    "create-triggers" -> R.string.team_capability_create_triggers
    "rename-team" -> R.string.team_capability_rename_team
    "connect-integrations" -> R.string.team_capability_connect_integrations
    "manage-members" -> R.string.team_capability_manage_members
    "manage-team-settings" -> R.string.team_capability_manage_team_settings
    else -> error("No words for team capability $id")
}

@Composable
fun teamRoleName(role: String?): String = stringResource(teamRoleNameRes(role))

/** A role in a picker: its name, and under it what it may do. */
@Composable
fun RoleOption(role: String) {
    Column(Modifier.widthIn(max = 280.dp).padding(vertical = 4.dp)) {
        Text(teamRoleName(role), style = MaterialTheme.typography.bodyLarge)
        Text(stringResource(teamRoleSummaryRes(role)), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Where [role] stops, the can / can't list Desktop shows, so it is clear before an invite or a change (#6839). */
@Composable
fun RoleCapabilityList(role: String?, modifier: Modifier = Modifier) {
    val (can, cannot) = roleCapabilities(role)
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(8.dp),
        modifier = modifier.fillMaxWidth().testTag("role-capabilities")) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            CapabilityGroup(stringResource(R.string.team_role_can), can, allowed = true)
            if (cannot.isNotEmpty()) CapabilityGroup(stringResource(R.string.team_role_cannot), cannot, allowed = false)
        }
    }
}

@Composable
private fun CapabilityGroup(title: String, items: List<TeamRoleCapability>, allowed: Boolean) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, style = MaterialTheme.typography.labelMedium, color = muted)
        items.forEach { item ->
            Row(Modifier.testTag((if (allowed) "can:" else "cannot:") + item.id), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Icon(if (allowed) Icons.Outlined.Check else Icons.Outlined.Close, null,
                    Modifier.padding(top = 2.dp).size(14.dp), tint = if (allowed) IosColor.success else muted)
                Text(stringResource(teamCapabilityRes(item.id)), style = MaterialTheme.typography.bodySmall,
                    color = if (allowed) MaterialTheme.colorScheme.onSurface else muted)
            }
        }
    }
}

/** The role's summary, opening onto its can / can't list; for the invite form and a received invitation, which have room for one line. */
@Composable
fun RoleSummaryDisclosure(role: String?, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val state = stringResource(if (open) R.string.chat_collapse else R.string.chat_expand)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // The same surface, corners and insets as the list it opens onto.
        Surface(onClick = { open = !open }, color = MaterialTheme.colorScheme.surfaceContainer, shape = RoundedCornerShape(8.dp),
            modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).testTag("role-summary").semantics { stateDescription = state }) {
            Row(Modifier.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(teamRoleSummaryRes(role)), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Icon(if (open) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, null, Modifier.size(18.dp),
                    tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (open) RoleCapabilityList(role)
    }
}
