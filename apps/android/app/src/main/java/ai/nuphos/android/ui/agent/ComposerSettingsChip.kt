package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.session.RuntimeSelections
import ai.nuphos.android.ui.chat.ComposerChip
import ai.nuphos.android.ui.components.RuntimeMark
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp

/** The runtime's name as the composer shows it: [labelOverride] for an open task, else the runtime picked for new tasks. */
@Composable
fun agentRuntimeLabel(selection: RuntimeSelections.Selection?, labelOverride: String? = null): String {
    val selected = selection?.selected
    return labelOverride ?: when {
        selection?.reselectionRequired == true -> stringResource(R.string.agent_choose_available_runtime)
        selected != null -> ai.nuphos.android.model.RuntimeIdentity.detail(selected.provider, selected.label)
        else -> stringResource(R.string.agent_choose_runtime)
    }
}

/**
 * The composer's one settings pill, matching iOS `ComposerControls` (#7494): the runtime's mark and
 * [summary] ("Claude Code · Sonnet"). Tapping opens the popover that holds every composer setting.
 */
@Composable
fun ComposerSettingsChip(
    selection: RuntimeSelections.Selection?,
    summary: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    provider: String? = null,
) {
    val resolvedProvider = selection?.selected?.provider ?: provider
    val description = stringResource(R.string.composer_settings)
    ComposerChip(
        title = summary,
        onClick = onClick,
        isActive = true,
        modifier = modifier
            .testTag("composer-settings")
            .semantics { contentDescription = description; stateDescription = summary },
        labelModifier = Modifier.widthIn(max = 160.dp),
        leadingIcon = {
            // Keep the control row the same height when the first runtime is selected.
            if (resolvedProvider == null) {
                Icon(painterResource(R.drawable.bot_runtime_cpu), contentDescription = null, modifier = Modifier.size(16.dp))
            } else {
                RuntimeMark(resolvedProvider, 16.dp)
            }
        },
    )
}
