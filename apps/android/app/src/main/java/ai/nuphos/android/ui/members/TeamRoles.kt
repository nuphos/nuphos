package ai.nuphos.android.ui.members

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R

/** The members and roles docs page, which lists what each role can do. */
const val TEAM_ROLES_DOCS_URL = "https://docs.nuphos.ai/team/members-and-roles"

/** The role's name, the same word Desktop and iOS use. */
@StringRes
fun teamRoleNameRes(role: String?): Int = when (role) {
    "ADMINISTRATOR" -> R.string.team_role_administrator
    "VIEWER" -> R.string.team_role_viewer
    else -> R.string.team_role_editor
}

/**
 * One line on what the role may do, for the role menus, the invite form and invitation cards; null for a role
 * newer than the app, which gets no summary rather than another role's, as on iOS.
 */
@StringRes
fun teamRoleSummaryRes(role: String?): Int? = when (role) {
    "ADMINISTRATOR" -> R.string.team_role_summary_administrator
    "EDITOR" -> R.string.team_role_summary_editor
    "VIEWER" -> R.string.team_role_summary_viewer
    else -> null
}

@Composable
fun teamRoleName(role: String?): String = stringResource(teamRoleNameRes(role))

/** A role in a picker: its name, and under it what it may do. */
@Composable
fun RoleOption(role: String) {
    Column(Modifier.widthIn(max = 280.dp).padding(vertical = 4.dp)) {
        Text(teamRoleName(role), style = MaterialTheme.typography.bodyLarge)
        teamRoleSummaryRes(role)?.let {
            Text(stringResource(it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

/**
 * The role in one line, with a link to the docs page that lists what each role can do; for the invite form and a
 * received invitation. Nothing for a role the app does not know.
 */
@Composable
fun RoleSummary(role: String?, modifier: Modifier = Modifier) {
    val summary = teamRoleSummaryRes(role) ?: return
    val uri = LocalUriHandler.current
    Column(modifier.fillMaxWidth()) {
        Text(stringResource(summary), Modifier.testTag("role-summary"), style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = { runCatching { uri.openUri(TEAM_ROLES_DOCS_URL) } }, contentPadding = PaddingValues(0.dp),
            modifier = Modifier.heightIn(min = 44.dp).testTag("role-learn-more")) {
            Text(stringResource(R.string.team_role_learn_more), style = MaterialTheme.typography.bodySmall)
        }
    }
}
