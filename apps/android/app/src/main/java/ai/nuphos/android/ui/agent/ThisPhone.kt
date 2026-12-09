package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.phone.PhoneCodexState
import ai.nuphos.android.phone.PhoneRuntime
import ai.nuphos.android.phone.PhoneRuntimeController
import ai.nuphos.android.phone.PhoneRuntimeService
import ai.nuphos.android.phone.PhoneRuntimeState
import ai.nuphos.android.phone.StopReason
import ai.nuphos.android.session.RuntimeGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** This phone's own runtime on the Runtimes page (#6328): its controls sit in its own computer group. */
class ThisPhone(
    /** The device id the phone registered with, once its runtime has started for this account. */
    val deviceId: String?,
    val controls: @Composable () -> Unit,
    /** Opens Codex's sign-in for a runtime on this phone. */
    val onRuntime: (AgentRuntime) -> Unit,
)

/** The group for this phone: its own device's group once it is registered, else an empty one placed first. */
internal fun withThisPhone(groups: List<RuntimeGroup>, deviceId: String?, title: String): List<RuntimeGroup> {
    if (deviceId != null && groups.any { it.key == thisPhoneKey(deviceId) }) return groups
    val cloud = groups.takeWhile { it.key == "cloud" }
    return cloud + RuntimeGroup(THIS_PHONE, title, null, emptyList()) + groups.drop(cloud.size)
}

internal fun isThisPhone(group: RuntimeGroup, deviceId: String?) =
    group.key == THIS_PHONE || (deviceId != null && group.key == thisPhoneKey(deviceId))

private fun thisPhoneKey(deviceId: String) = "device:$deviceId"
private const val THIS_PHONE = "this-phone"

/** What the phone's runtime says about itself, in the words Desktop and iOS use. */
internal fun phoneStatusWords(state: PhoneRuntimeState): Int = when (state) {
    PhoneRuntimeState.Starting -> R.string.phone_runtime_starting
    PhoneRuntimeState.Ready -> R.string.phone_runtime_online
    PhoneRuntimeState.Reconnecting -> R.string.phone_runtime_connecting
    is PhoneRuntimeState.Stopped -> when (state.reason) {
        StopReason.Unavailable -> R.string.phone_runtime_unavailable
        StopReason.Background -> R.string.phone_runtime_paused
        StopReason.Off, StopReason.User, StopReason.AccountChanged -> R.string.phone_runtime_off
    }
}

/** What Codex on this phone says on its sign-in sheet. */
internal fun phoneCodexWords(codex: PhoneCodexState, ready: Boolean): Int = when {
    !ready || !codex.known -> R.string.phone_codex_waiting
    codex.deviceCode != null -> R.string.phone_codex_enter_code
    codex.busy -> R.string.phone_codex_working
    codex.signedIn && codex.apiKey -> R.string.phone_codex_signed_in_key
    codex.signedIn -> R.string.phone_codex_signed_in
    codex.expired -> R.string.phone_codex_expired
    else -> R.string.phone_codex_signed_out
}

/** This phone on the Runtimes page, or null when the build does not run a runtime on the phone. */
@Composable
internal fun rememberThisPhone(onRefresh: () -> Unit): ThisPhone? {
    val controller = PhoneRuntime.controller ?: return null
    val context = LocalContext.current
    val state by controller.state.collectAsState()
    var codexOpen by rememberSaveable { mutableStateOf(false) }
    val deviceId by produceState<String?>(null, controller, state) {
        value = withContext(Dispatchers.IO) { PhoneRuntime.deviceId(context) }
    }
    // A freshly registered phone shows up in the inventory on the next refresh, not 15 seconds later.
    LaunchedEffect(state) { if (state == PhoneRuntimeState.Ready) onRefresh() }
    if (codexOpen) PhoneCodexSheet(controller) { codexOpen = false }
    return remember(controller, deviceId) {
        ThisPhone(deviceId, controls = { ThisPhoneControls(controller) { codexOpen = true } }, onRuntime = { codexOpen = true })
    }
}

@Composable
private fun ThisPhoneControls(controller: PhoneRuntimeController, onCodex: () -> Unit) {
    val context = LocalContext.current
    val state by controller.state.collectAsState()
    val codex by controller.codex.collectAsState()
    val running = state !is PhoneRuntimeState.Stopped
    // Re-read when the user returns from the battery settings.
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var exempt by remember { mutableStateOf(PhoneRuntimeService.ignoresBatteryOptimizations(context)) }
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { exempt = PhoneRuntimeService.ignoresBatteryOptimizations(context) }
    }
    Column(Modifier.padding(start = 60.dp, end = 20.dp, bottom = 8.dp).testTag("this-phone-controls"),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(stringResource(R.string.phone_runtime_this_phone) + " · " + stringResource(phoneStatusWords(state)),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.testTag("this-phone-status"))
        if (state == PhoneRuntimeState.Stopped(StopReason.Unavailable)) Text(stringResource(R.string.phone_runtime_unavailable_body),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        else if (!running) Text(stringResource(R.string.phone_runtime_use_body),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (running && !exempt) Text(stringResource(R.string.phone_runtime_battery_body),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            if (running) {
                if (state == PhoneRuntimeState.Ready && codex.known && !codex.signedIn)
                    OutlinedButton(onClick = onCodex, modifier = Modifier.testTag("this-phone-codex")) { Text(stringResource(R.string.phone_codex_sign_in)) }
                if (!exempt) TextButton(onClick = { PhoneRuntimeService.requestBatteryExemption(context) },
                    modifier = Modifier.testTag("this-phone-battery")) { Text(stringResource(R.string.phone_runtime_battery)) }
                TextButton(onClick = controller::stop, modifier = Modifier.testTag("this-phone-stop")) { Text(stringResource(R.string.phone_runtime_stop)) }
            } else if (state != PhoneRuntimeState.Stopped(StopReason.Unavailable))
                OutlinedButton(onClick = controller::start, modifier = Modifier.testTag("this-phone-use")) { Text(stringResource(R.string.phone_runtime_use)) }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun PhoneCodexSheet(controller: PhoneRuntimeController, onDismiss: () -> Unit) {
    val state by controller.state.collectAsState()
    val codex by controller.codex.collectAsState()
    val uri = LocalUriHandler.current
    val ready = state == PhoneRuntimeState.Ready
    var key by remember { mutableStateOf("") }
    var invalidKey by remember { mutableStateOf(false) }
    val close = {
        if (codex.deviceCode != null) controller.codexCancelSignIn()
        onDismiss()
    }
    ModalBottomSheet(onDismissRequest = close, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background) {
        RuntimePickerHeader(stringResource(R.string.phone_codex_title), onClose = close)
        Column(Modifier.fillMaxWidth().heightIn(max = 640.dp).verticalScroll(rememberScrollState()).padding(24.dp).padding(bottom = 24.dp)
            .testTag("phone-codex-sheet"), verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            ai.nuphos.android.ui.components.RuntimeMark("codex", 56.dp)
            Text(stringResource(phoneCodexWords(codex, ready)), style = MaterialTheme.typography.titleMedium)
            val code = codex.deviceCode
            when {
                !ready || !codex.known -> Unit
                code != null -> {
                    SelectionContainer {
                        Text(code.code, style = MaterialTheme.typography.headlineSmall, fontFamily = FontFamily.Monospace,
                            modifier = Modifier.testTag("phone-codex-code"))
                    }
                    Text(stringResource(R.string.phone_codex_enter_code_body), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedButton(onClick = { uri.openUri(code.url) }) { Text(stringResource(R.string.phone_codex_open)) }
                    TextButton(onClick = controller::codexCancelSignIn) { Text(stringResource(R.string.cancel)) }
                }
                codex.busy -> Unit
                codex.signedIn -> TextButton(onClick = controller::codexSignOut,
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    modifier = Modifier.testTag("phone-codex-sign-out")) { Text(stringResource(R.string.phone_codex_sign_out)) }
                else -> {
                    OutlinedButton(onClick = controller::codexSignIn, modifier = Modifier.testTag("phone-codex-chatgpt")) {
                        Text(stringResource(R.string.phone_codex_chatgpt))
                    }
                    Text(stringResource(R.string.phone_codex_or_key), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    OutlinedTextField(key, { key = it; invalidKey = false }, singleLine = true, isError = invalidKey,
                        label = { Text(stringResource(R.string.phone_codex_key_label)) },
                        supportingText = if (invalidKey) ({ Text(stringResource(R.string.phone_codex_key_invalid)) }) else null,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
                        modifier = Modifier.fillMaxWidth().testTag("phone-codex-key"))
                    TextButton(onClick = { if (controller.codexApiKey(key)) key = "" else invalidKey = true }, enabled = key.isNotBlank()) {
                        Text(stringResource(R.string.phone_codex_use_key))
                    }
                }
            }
            TextButton(onClick = close) { Text(stringResource(R.string.done)) }
        }
    }
}
