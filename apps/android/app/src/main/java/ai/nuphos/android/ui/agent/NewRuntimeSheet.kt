package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.R
import ai.nuphos.android.data.*
import ai.nuphos.android.session.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NewRuntimeSheet(store: NewRuntimeStore, setup: RuntimeSetupStore, computer: RuntimeComputerTransport? = null) {
    val runtime = store.runtime
    if (runtime != null) {
        RuntimeSetupSheet(setup, onDismiss = store::cancel, initialManaging = true,
            initialSignInRuntimeId = runtime.id, inventoryMode = true, devices = listOf(store.device),
            dismissEnabled = !store.busy, externalError = store.error, onConnected = store::complete, computer = computer)
    } else ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = { if (!store.busy) store.cancel() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { it != SheetValue.Hidden || !store.busy }),
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !store.busy,
            // The Custom ACP form holds secrets.
            securePolicy = if (store.provider == "custom") androidx.compose.ui.window.SecureFlagPolicy.SecureOn else androidx.compose.ui.window.SecureFlagPolicy.Inherit),
        containerColor = MaterialTheme.colorScheme.background) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { RuntimePickerHeader(stringResource(R.string.new_runtime_title), onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss({ store.cancel() }).let { d -> { if (!store.busy) d() } }) }) {
            Column(Modifier.fillMaxWidth()) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(20.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (store.provider == null) {
                Text(store.device.label, style = MaterialTheme.typography.titleMedium)
                (NewRuntime.providersOn(store.device.platform) + listOfNotNull("custom".takeIf { store.offersCustomAcp })).forEach { provider ->
                    val actions = store.actions(provider)
                    actions.forEach { action -> NuphosTonalButton(onClick = { store.choose(provider, action) },
                        modifier = Modifier.fillMaxWidth().testTag("new-runtime-provider-$provider")) {
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            ai.nuphos.android.ui.components.RuntimeMark(provider, 30.dp)
                            Column {
                                val label = inventoryProviderName(provider)
                                Text(when {
                                    // By its own name when the provider's would not tell it apart.
                                    action is NewRuntime.Action.SignIn -> stringResource(R.string.new_runtime_sign_in,
                                        action.runtime.local?.agentLabel?.takeIf { actions.size > 1 } ?: label)
                                    provider in NewRuntime.previews -> stringResource(R.string.new_runtime_preview, label)
                                    else -> label
                                })
                            }
                        }
                    } }
                }
            } else {
                val custom = store.provider == "custom"
                if (custom) ai.nuphos.android.ui.components.RuntimeMark("custom", 64.dp)
                Text(inventoryProviderName(requireNotNull(store.provider)), style = MaterialTheme.typography.titleMedium)
                // A Custom ACP has no sign-in to follow.
                Text(if (custom) store.device.label else stringResource(R.string.new_runtime_on_computer, store.device.label))
                NuphosFormField(store.name, { if (store.canEditName) store.name = it }, enabled = store.canEditName,
                    label = { Text(stringResource(R.string.new_runtime_name)) }, singleLine = true,
                    isError = store.nameTaken, errorMessage = stringResource(R.string.new_runtime_name_taken), modifier = Modifier.fillMaxWidth().testTag("new-runtime-name"))
                Text(stringResource(if (store.nameTaken) R.string.new_runtime_name_taken else R.string.new_runtime_name_help))
                if (custom) CustomAcpFields(store.acp, { store.acp = it }, store.device.label, enabled = !store.busy)
                NuphosFilledButton(onClick = store::create, enabled = store.canCreate, modifier = Modifier.testTag("new-runtime-continue")) { Text(stringResource(R.string.agent_continue)) }
            }
            if (store.busy) NuphosLoading(Modifier.fillMaxWidth())
            store.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        }
            }
        }
    }
}

/** What a Custom ACP runtime runs. The computer never reports it back, so it can only be removed and added again. */
@Composable
private fun CustomAcpFields(draft: CustomAcpDraft, onDraft: (CustomAcpDraft) -> Unit, computer: String, enabled: Boolean) {
    SetupField(draft.command, { onDraft(draft.copy(command = it)) }, R.string.new_runtime_acp_command, stringResource(R.string.new_runtime_acp_command_help),
        "custom-acp-command", placeholder = "/usr/local/bin/my-agent", enabled = enabled)
    SetupField(draft.args, { onDraft(draft.copy(args = it)) }, R.string.new_runtime_acp_args, stringResource(R.string.new_runtime_acp_args_help),
        "custom-acp-args", enabled = enabled, lines = 2)
    SetupField(draft.env, { onDraft(draft.copy(env = it)) }, R.string.new_runtime_acp_env,
        stringResource(if (draft.envInvalid) R.string.new_runtime_acp_env_invalid else R.string.new_runtime_acp_env_help),
        "custom-acp-env", placeholder = "NAME=value", isError = draft.envInvalid, enabled = enabled, lines = 2,
        keyboard = androidx.compose.ui.text.input.KeyboardType.Password, transformation = EnvironmentMask)
    Text(stringResource(R.string.new_runtime_acp_readable), style = ai.nuphos.android.ui.theme.IosText.footnote, color = androidx.compose.material3.MaterialTheme.colorScheme.onSurface)
    Text(stringResource(R.string.new_runtime_acp_notice, computer), style = ai.nuphos.android.ui.theme.IosText.footnote, color = ai.nuphos.android.ui.theme.LocalMuted.current)
}
