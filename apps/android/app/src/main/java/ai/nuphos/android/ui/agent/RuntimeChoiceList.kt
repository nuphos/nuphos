package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.data.RuntimeQuota
import ai.nuphos.android.session.runtimeGroups
import ai.nuphos.android.ui.components.RuntimeMark

/** The selected runtime once it is signed out: the picker keeps it, and its row signs it in again. */
internal fun AgentRuntime.signsInFromPicker(selectedId: String?, quotas: Map<String, RuntimeQuota>) =
    id == selectedId && status == "active" && !deleting && local?.online != false && (signedIn == false || quotas[id]?.needsSignIn == true)

/** Browsing a computer never changes the runtime. Both composers use this selector. */
@Composable
internal fun RuntimeChoiceList(
    runtimes: List<AgentRuntime>, selectedId: String?, quotas: Map<String, RuntimeQuota>,
    enabled: Boolean, devices: List<RuntimeDevice> = emptyList(), onDetail: ((AgentRuntime) -> Unit)? = null,
    onSignIn: (AgentRuntime) -> Unit, onSelect: (AgentRuntime) -> Unit,
) {
    val groups = runtimeGroups(runtimes, devices, selectedId = selectedId)
    var expanded by remember(selectedId) { mutableStateOf<String?>(null) }
    var initialized by remember(selectedId) { mutableStateOf(false) }
    LaunchedEffect(groups.map { it.key }, selectedId) {
        if (!initialized && groups.isNotEmpty()) {
            expanded = groups.firstOrNull { group -> group.runtimes.any { it.id == selectedId } }?.key ?: groups.first().key
            initialized = true
        }
    }
    Column(verticalArrangement = Arrangement.spacedBy(20.dp)) {
        groups.forEach { group ->
            Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                Column {
                    val groupState = stringResource(if (expanded == group.key) R.string.agent_expanded else R.string.agent_collapsed)
                    Surface(onClick = { expanded = if (expanded == group.key) null else group.key },
                        color = MaterialTheme.colorScheme.surface,
                        modifier = Modifier.semantics { stateDescription = groupState }) {
                        Row(Modifier.fillMaxWidth().padding(20.dp), verticalAlignment = Alignment.Top,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Icon(if (group.device?.box != null || group.key.startsWith("runtime:")) Icons.Outlined.Inventory2 else Icons.Outlined.Computer, null)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(group.title, style = MaterialTheme.typography.titleMedium)
                                val count = pluralStringResource(R.plurals.agent_runtime_count, group.runtimes.size, group.runtimes.size)
                                Text(if (group.runtimes.any { it.id == selectedId }) stringResource(R.string.agent_runtime_count_current, count) else count,
                                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                group.device?.takeIf { it.online && it.metricsStatus == "live" }?.let { device ->
                                    if (device.cpuPercent != null && device.memory != null && device.disk != null) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                            RuntimeResourceMeter(stringResource(R.string.agent_meter_cpu), device.cpuPercent, Modifier.weight(1f))
                                            RuntimeResourceMeter(stringResource(R.string.agent_meter_mem), device.memory.percent.toDouble(), Modifier.weight(1f))
                                            RuntimeResourceMeter(stringResource(R.string.agent_meter_disk), device.disk.percent.toDouble(), Modifier.weight(1f))
                                        }
                                        if (expanded == group.key) Text(stringResource(R.string.agent_memory_disk, runtimeCapacity(device.memory), runtimeCapacity(device.disk)),
                                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                            Icon(if (expanded == group.key) Icons.Outlined.ExpandMore else Icons.Outlined.ChevronRight,
                                stringResource(if (expanded == group.key) R.string.agent_collapse_computer else R.string.agent_expand_computer))
                        }
                    }
                    if (expanded == group.key) group.runtimes.forEach { runtime ->
                        val displayName = runtime.local?.agentLabel ?: if (runtime.local != null) runtimeProviderName(runtime.provider) else runtime.label
                        HorizontalDivider(Modifier.padding(start = 20.dp))
                        val choice = if (runtime.id == selectedId) stringResource(R.string.agent_selected_runtime_named, runtime.label)
                            else stringResource(R.string.agent_use_runtime_named, runtime.label)
                        val signsIn = runtime.signsInFromPicker(selectedId, quotas) && group.device?.online != false
                        Surface(onClick = { if (signsIn) onSignIn(runtime) else onSelect(runtime) },
                            enabled = signsIn || enabled && runtime.selectable && runtime.local?.online != false && group.device?.online != false && quotas[runtime.id]?.needsSignIn != true,
                            color = MaterialTheme.colorScheme.surface,
                            modifier = Modifier.fillMaxWidth().semantics { selected = runtime.id == selectedId; role = Role.RadioButton; contentDescription = choice }) {
                            Row(Modifier.padding(horizontal = 20.dp, vertical = 12.dp).heightIn(min = 48.dp),
                                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                RuntimeMark(runtime.provider, 20.dp)
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(displayName, style = MaterialTheme.typography.titleMedium)
                                    if (displayName != runtimeProviderName(runtime.provider)) Text(runtimeProviderName(runtime.provider),
                                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    if (signsIn) Text(stringResource(R.string.agent_sign_in_required), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    else RuntimeUsage(quotas[runtime.id], compact = true)
                                }
                                if (signsIn) Text(stringResource(R.string.agent_sign_in), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                                if (onDetail != null) NuphosTapIcon(onClick = { onDetail(runtime) }) { Icon(Icons.Outlined.Info, stringResource(R.string.agent_details_for, runtime.label)) }
                                if (runtime.id == selectedId) Icon(Icons.Outlined.Check, stringResource(R.string.agent_selected_runtime))
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun runtimeProviderName(provider: String) = ai.nuphos.android.model.RuntimeIdentity.name(provider)
@Composable
internal fun runtimeCapacity(capacity: RuntimeDevice.Capacity) = stringResource(R.string.agent_capacity_gb, capacity.used / 1_073_741_824, capacity.total / 1_073_741_824)

/** The value a resource meter draws: its bar runs from 0 to 100. */
internal fun resourceMeterPercent(value: Double) = value.coerceIn(0.0, 100.0)

/** A computer's CPU, memory or disk use, on the Runtimes page and in the runtime picker. */
@Composable
internal fun RuntimeResourceMeter(title: String, value: Double, modifier: Modifier) {
    val percent = resourceMeterPercent(value)
    val tint = usageTint(percent)
    val rounded = kotlin.math.round(percent).toInt()
    val usage = stringResource(R.string.agent_meter_usage, title)
    val used = stringResource(R.string.agent_percent_used, rounded)
    Column(modifier.semantics(mergeDescendants = true) { contentDescription = usage; stateDescription = used }, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(stringResource(R.string.agent_percent, rounded), style = MaterialTheme.typography.bodySmall, color = tint ?: MaterialTheme.colorScheme.onSurface)
        }
        ContinuousUsageBar(progress = (percent / 100).toFloat(), modifier = Modifier.height(3.dp), color = tint ?: MaterialTheme.colorScheme.primary,
            trackColor = MaterialTheme.colorScheme.outlineVariant)
    }
}
