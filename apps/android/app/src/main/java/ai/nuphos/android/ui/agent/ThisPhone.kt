package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.phone.PhoneCodexState
import ai.nuphos.android.phone.PhoneRuntime
import ai.nuphos.android.phone.PhoneRuntimeController
import ai.nuphos.android.phone.PhoneRuntimeState
import ai.nuphos.android.phone.StopReason
import ai.nuphos.android.session.RuntimeGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** This phone's own runtime on the Runtimes page (#6328): its controls sit in its own computer group. */
class ThisPhone(
    /** The device id the phone registered with, once its runtime has started for this account. */
    val deviceId: String?,
    /** The runtime is connected. Until then its runtime rows could not answer, so the page leaves them out, as iOS does. */
    val online: Boolean,
    val controls: @Composable () -> Unit,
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

/**
 * What the phone's runtime says about itself, in the words Desktop and iOS use. Codex signs in from its
 * runtime row below, with the same sign-in sheet as a computer's runtime.
 */
internal fun phoneStatusWords(state: PhoneRuntimeState, codex: PhoneCodexState = PhoneCodexState()): Int = when (state) {
    PhoneRuntimeState.Starting -> R.string.phone_runtime_starting
    PhoneRuntimeState.Ready -> if (codex.known && !codex.signedIn) R.string.phone_runtime_online_sign_in else R.string.phone_runtime_online
    PhoneRuntimeState.Reconnecting -> R.string.phone_runtime_connecting
    is PhoneRuntimeState.Stopped -> when (state.reason) {
        StopReason.Unavailable -> R.string.phone_runtime_unavailable
        StopReason.Background -> R.string.phone_runtime_paused
        StopReason.Failed -> R.string.phone_runtime_failed
        StopReason.Off, StopReason.User, StopReason.AccountChanged -> R.string.phone_runtime_off
    }
}

/** This phone on the Runtimes page, or null when the build does not run a runtime on the phone. */
@Composable
internal fun rememberThisPhone(onRefresh: () -> Unit): ThisPhone? {
    val controller = PhoneRuntime.controller ?: return null
    val context = LocalContext.current
    val state by controller.state.collectAsState()
    val deviceId by produceState<String?>(null, controller, state) {
        value = withContext(Dispatchers.IO) { PhoneRuntime.deviceId(context) }
    }
    // A freshly registered phone shows up in the inventory on the next refresh, not 15 seconds later.
    LaunchedEffect(state) { if (state == PhoneRuntimeState.Ready) onRefresh() }
    val online = state == PhoneRuntimeState.Ready
    return remember(controller, deviceId, online) {
        ThisPhone(deviceId, online, controls = { ThisPhoneControls(controller) })
    }
}

@Composable
internal fun ThisPhoneControls(controller: PhoneRuntimeController) {
    val state by controller.state.collectAsState()
    val codex by controller.codex.collectAsState()
    val running = state !is PhoneRuntimeState.Stopped
    Column(Modifier.padding(start = 60.dp, end = 20.dp, bottom = 8.dp).testTag("this-phone-controls"),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        controller.download?.let { download ->
            val status by download.status.collectAsState()
            status?.let {
                PhoneDownloadControls(it, download, controller::stop)
                return@Column
            }
        }
        Text(stringResource(R.string.phone_runtime_this_phone) + " · " + stringResource(phoneStatusWords(state, codex)),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.testTag("this-phone-status"))
        if (state == PhoneRuntimeState.Stopped(StopReason.Unavailable)) Text(stringResource(R.string.phone_runtime_unavailable_body),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        else if (state == PhoneRuntimeState.Stopped(StopReason.Failed)) Text(stringResource(R.string.phone_runtime_failed_body),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        else if (!running) Text(stringResource(R.string.phone_runtime_use_body),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            if (running) TextButton(onClick = controller::stop, modifier = Modifier.testTag("this-phone-stop")) { Text(stringResource(R.string.phone_runtime_stop)) }
            else if (state != PhoneRuntimeState.Stopped(StopReason.Unavailable))
                OutlinedButton(onClick = controller::start, modifier = Modifier.testTag("this-phone-use")) { Text(stringResource(R.string.phone_runtime_use)) }
        }
    }
}
