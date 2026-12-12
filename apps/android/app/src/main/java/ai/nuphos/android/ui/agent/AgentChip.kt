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
import androidx.compose.ui.unit.dp

/**
 * The current runtime pill in the composer's top row, matching iOS `ComposerControls.runtimeChip`
 * (`CredentialPickerSheet.swift:203-226`). Tapping opens the runtime switcher or usage details.
 */
@Composable
fun AgentChip(
    selection: RuntimeSelections.Selection?,
    enabled: Boolean,
    onClick: () -> Unit,
    labelOverride: String? = null,
    provider: String? = null,
    contentDescriptionOverride: String? = null,
    modifier: Modifier = Modifier,
) {
    val selected = selection?.selected
    val resolvedProvider = selected?.provider ?: provider
    val label = labelOverride ?: when {
        selection?.reselectionRequired == true -> stringResource(R.string.agent_choose_available_runtime)
        selected != null -> ai.nuphos.android.model.RuntimeIdentity.detail(selected.provider, selected.label)
        else -> stringResource(R.string.agent_choose_runtime)
    }
    val description = contentDescriptionOverride ?: if (labelOverride == null) {
        stringResource(R.string.agent_runtime_for_new_tasks, label)
    } else {
        stringResource(R.string.agent_runtime_for_this_task, label)
    }
    ComposerChip(
        title = label,
        onClick = onClick,
        isActive = labelOverride != null || selected != null,
        enabled = enabled,
        modifier = modifier
            .testTag("composer-chip-runtime")
            .semantics { contentDescription = description },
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
