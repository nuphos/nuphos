package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.R
import ai.nuphos.android.data.ComputerUpdate
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.data.RuntimeHttpFailure
import ai.nuphos.android.session.ComputerSoftwareStore
import ai.nuphos.android.session.RuntimeGroup
import ai.nuphos.android.session.RuntimesStore
import ai.nuphos.android.session.runtimeGroups
import ai.nuphos.android.session.softwareTargets
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import ai.nuphos.android.ui.theme.IosColor
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * What the Runtimes page puts on each computer's header, what its pull to refresh also reads, whether Nuphos restarts on a
 * computer, and whether a provider's CLI there, or the Nuphos on it, restarts for an update.
 */
internal class ComputerSoftwareEntry(val chip: @Composable (RuntimeGroup) -> Unit, val refresh: () -> Unit, val restarting: (deviceId: String) -> Boolean,
    val updating: (deviceId: String, provider: String) -> Boolean)

/**
 * The Runtimes page's software (#7042): reads each listed computer's, polls every 3 seconds while a
 * CLI updates or Nuphos restarts on one, sheet open or not (#7115), and draws the open sheet.
 * Updates run in [scope], the page's.
 */
@Composable
internal fun computerSoftware(store: ComputerSoftwareStore, runtimes: RuntimesStore, current: () -> Boolean, scope: CoroutineScope): ComputerSoftwareEntry {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var open by remember { mutableStateOf<String?>(null) }
    val targets = softwareTargets(runtimeGroups(runtimes.runtimes, runtimes.devices, includeEmptyDevices = true))
    val latest by rememberUpdatedState(targets)
    LaunchedEffect(store, targets) { if (current()) store.load(targets) }
    fun busy() = ComputerUpdate.updating(store.updates, latest.map { it.deviceId }).map { it.substringBefore(':') } + store.restarts.keys
    val polling = busy().isNotEmpty()
    LaunchedEffect(store, lifecycle, polling) {
        if (!polling) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive && current()) {
                delay(3_000)
                val ids = busy()
                store.load(latest.filter { it.deviceId in ids })
                if (store.settle()) runtimes.refresh()
            }
        }
    }
    open?.let { deviceId ->
        val target = targets.firstOrNull { it.deviceId == deviceId }
        val device = runtimes.devices.firstOrNull { it.id == deviceId }
        if (target == null || device == null || !current()) LaunchedEffect(Unit) { open = null }
        else key(deviceId) {
            ComputerSoftwareSheet(device.label, device, store.updates[deviceId], store.restarts[deviceId], scope,
                onOpen = { store.load(listOf(target)) },
                onUpdate = { row -> store.update(target, row) },
                onDismiss = { open = null })
        }
    }
    return remember(store) { ComputerSoftwareEntry(chip = { group ->
        val deviceId = group.device?.id
        val update = deviceId?.let { store.updates[it] }
        if (update != null) ComputerSoftwareChip(update, group.device?.running == true, deviceId in store.restarts, onClick = { open = deviceId },
            modifier = Modifier.testTag("software-${group.key}"))
    }, refresh = { scope.launch { store.load(latest) } }, restarting = { it in store.restarts },
        updating = { deviceId, provider -> deviceId in store.restarts ||
            runtimes.devices.any { it.id == deviceId && it.running } && ComputerUpdate.updating(store.updates[deviceId])?.id == provider }) }
}

/**
 * A computer's software on its header, once its host reported it: Update while anything is outdated,
 * Updating… while it runs, a chevron otherwise and while the computer is offline. As iOS's Runtimes page draws it.
 */
@Composable
internal fun ComputerSoftwareChip(update: ComputerUpdate.Update, online: Boolean, restarting: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    when {
        restarting || online && ComputerUpdate.updating(update) != null -> NuphosTextButton(onClick = onClick, modifier = modifier,
            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant)) {
            NuphosSpinner(Modifier.size(14.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.software_updating))
        }
        online && ComputerUpdate.outdated(update) -> NuphosTextButton(onClick = onClick, modifier = modifier,
            colors = ButtonDefaults.textButtonColors(contentColor = IosColor.link)) {
            Icon(Icons.Outlined.Refresh, null, Modifier.size(16.dp))
            Spacer(Modifier.width(6.dp))
            Text(stringResource(R.string.software_update))
        }
        else -> NuphosTapIcon(onClick = onClick, modifier = modifier) {
            Icon(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.software_entry),
                tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
        }
    }
}

/**
 * A computer's software (#7042, as iOS's `ComputerSoftwareSheet`): the Nuphos runtime and each CLI
 * with its own Update. A CLI's Update restarts only that CLI; the runtime's restarts Nuphos on the
 * computer. Update is for whoever manages the computer; the backend checks it.
 *
 * [onUpdate] runs in [scope], the page's, so an Update asked here is followed after the sheet closes.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComputerSoftwareSheet(
    label: String,
    device: RuntimeDevice?,
    update: ComputerUpdate.Update?,
    restart: ComputerUpdate.Restart?,
    scope: CoroutineScope,
    onOpen: suspend () -> Unit,
    onUpdate: suspend (target: String) -> Unit,
    onDismiss: () -> Unit,
) {
    var requesting by remember { mutableStateOf<String?>(null) }
    var confirming by remember { mutableStateOf<String?>(null) }
    var failure by remember { mutableStateOf<String?>(null) }
    /** The CLI updated on its own here, once it is back. */
    var updated by remember { mutableStateOf<String?>(null) }
    /** A computer away reports nothing, so its last read can still say installing (#8080). */
    val online = device?.running == true
    val rows = update?.let(ComputerUpdate::rows).orEmpty().map {
        // A CLI's Update sent and not answered yet shows as underway.
        val sent = it.id == requesting && it.id != ComputerUpdate.RUNTIME
        it.copy(updating = online && (it.updating || sent))
    }
    val running = ComputerUpdate.updating(update)
    val restarting = restart != null || requesting == ComputerUpdate.RUNTIME
    val busy = requesting != null || restarting || running != null
    val mayUpdate = device != null
    val outdated = rows.filter { it.newer }
    val runtimeName = stringResource(R.string.software_runtime)
    fun name(id: String) = if (id == ComputerUpdate.RUNTIME) runtimeName else inventoryProviderName(id)

    LaunchedEffect(Unit) { onOpen() }
    // A CLI that stops updating without an error came back updated.
    var previous by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(running?.id) {
        val before = previous
        if (before != null && running == null && rows.firstOrNull { it.id == before }?.error == null) updated = before
        previous = running?.id
    }

    fun start(target: String) {
        requesting = target
        updated = null
        scope.launch {
            try {
                onUpdate(target)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failure = (e as? RuntimeHttpFailure)?.serverMessage ?: ""
            } finally {
                requesting = null
            }
        }
    }

    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background, modifier = Modifier.testTag("software-sheet")) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(top = 8.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)) {
            NuphosSheetHeader(label, modifier = Modifier.outsetHorizontally(20.dp), onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), closeContentDescription = stringResource(R.string.shell_close))
            Column(Modifier.padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(stringResource(R.string.software_on_this_computer), style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                Column {
                    rows.forEachIndexed { index, row ->
                        if (index > 0) HorizontalDivider(Modifier.padding(start = 56.dp), color = IosColor.separator)
                        SoftwareRow(row, name(row.id), online, updated == row.id) {
                            when {
                                row.updating -> NuphosSpinner(Modifier.size(18.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                                restarting && row.id == ComputerUpdate.RUNTIME -> SoftwareButton(stringResource(R.string.software_updating), row.id, enabled = false) {}
                                mayUpdate && ComputerUpdate.individually(update, row.id) && (row.error != null || row.newer) ->
                                    SoftwareButton(stringResource(if (row.error != null) R.string.software_retry else R.string.software_update), row.id,
                                        enabled = !busy && online) { confirming = row.id }
                                !row.newer && row.current != null -> Icon(Icons.Outlined.CheckCircle, stringResource(R.string.software_up_to_date),
                                    tint = IosColor.success, modifier = Modifier.size(20.dp))
                            }
                        }
                    }
                }
            }
            val failed = rows.firstOrNull { it.error != null }
            val done = updated?.let { id -> rows.firstOrNull { it.id == id } }
            val underway = rows.firstOrNull { it.updating }
            when {
                restarting -> SoftwareState(null, stringResource(R.string.software_restarting_nuphos), stringResource(R.string.software_restarting_nuphos_body, label))
                !online -> SoftwareState(Icons.Outlined.WarningAmber to IosColor.attention, stringResource(R.string.agent_computer_offline),
                    stringResource(R.string.shell_desktop_unreachable))
                underway != null -> SoftwareState(null, stringResource(R.string.software_restarting_cli, name(underway.id)),
                    stringResource(R.string.software_restarting_cli_body, name(underway.id), label))
                failed != null -> {
                    // The computer's own words, as it sent them. They can already say which version it is still on,
                    // so the line after them does not; when they don't, its row does.
                    val reason = failed.error.orEmpty()
                    SoftwareState(Icons.Outlined.WarningAmber to IosColor.attention, stringResource(R.string.software_failed, name(failed.id)),
                        if (reason.isNotBlank()) "$reason\n${stringResource(R.string.software_failed_reason_body)}"
                        else stringResource(R.string.software_failed_body, name(failed.id), failed.current ?: "—"))
                }
                done != null -> SoftwareState(Icons.Outlined.CheckCircle to IosColor.success, stringResource(R.string.software_cli_updated, name(done.id)),
                    stringResource(R.string.software_cli_updated_body, name(done.id), done.current ?: "—"))
                update != null && outdated.isEmpty() -> SoftwareState(Icons.Outlined.CheckCircle to IosColor.success,
                    stringResource(R.string.software_up_to_date), stringResource(R.string.software_up_to_date_body))
                // Which Tasks an Update stops, while there is one to choose.
                mayUpdate && update?.targets != null -> {
                    val only = outdated.singleOrNull()?.takeIf { it.id != ComputerUpdate.RUNTIME }
                    val others = only?.let { rows.filter { r -> r.id != it.id && r.id != ComputerUpdate.RUNTIME }.map { r -> name(r.id) } }
                    Text(when {
                        only == null -> stringResource(R.string.software_footnote, label)
                        others.isNullOrEmpty() -> stringResource(R.string.software_restarts_only, name(only.id))
                        else -> stringResource(R.string.software_restarts_only_others, name(only.id), android.icu.text.ListFormatter.getInstance().format(others))
                    }, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 4.dp).testTag("software-footnote"))
                }
            }
        }
    }

    confirming?.let { target ->
        val latest = rows.firstOrNull { it.id == target }?.latest ?: ""
        NuphosAlertDialog(
            onDismissRequest = { confirming = null },
            title = { Text(if (target == ComputerUpdate.RUNTIME) stringResource(R.string.software_confirm_runtime_title) else stringResource(R.string.software_confirm_title, name(target))) },
            text = { Text(if (target == ComputerUpdate.RUNTIME) stringResource(R.string.software_confirm_runtime, label, latest)
                else stringResource(R.string.software_confirm_cli, name(target), label, latest, name(target))) },
            confirmButton = { NuphosDialogButton(onClick = { confirming = null; start(target) }, modifier = Modifier.testTag("software-confirm")) {
                Text(stringResource(R.string.software_update_and_restart)) } },
            dismissButton = { NuphosDialogButton(onClick = { confirming = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
    failure?.let { message ->
        NuphosAlertDialog(
            onDismissRequest = { failure = null },
            title = { Text(stringResource(R.string.software_couldnt_update)) },
            text = if (message.isNotBlank()) ({ Text(message) }) else null,
            confirmButton = { NuphosDialogButton(onClick = { failure = null }) { Text(stringResource(android.R.string.ok)) } },
        )
    }
}

/** The version a failed update left it on, when the computer's reason does not name it. Without a reason, the line under the rows names it. */
private val ComputerUpdate.Row.unnamed: String?
    get() = current?.takeIf { it.isNotEmpty() && !error.isNullOrBlank() && !namesVersion(it, error) }

/** Whether [text] names this very [version]: 1.2 is not named by 1.2.3, nor 1.2.3 by 1.2.3-beta.1. */
private fun namesVersion(version: String, text: String): Boolean =
    Regex("""(?<![0-9A-Za-z.+-])v?""" + Regex.escape(version) + """(?![0-9A-Za-z+-]|\.[0-9A-Za-z])""").containsMatchIn(text)

@Composable
private fun SoftwareRow(row: ComputerUpdate.Row, name: String, online: Boolean, justUpdated: Boolean, trailing: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 10.dp).testTag("software-${row.id}"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.width(28.dp), contentAlignment = Alignment.Center) {
            if (row.id == ComputerUpdate.RUNTIME) Icon(Icons.Outlined.Inventory2, null, Modifier.size(20.dp))
            else ai.nuphos.android.ui.components.RuntimeMark(row.id, 20.dp)
        }
        // When the name and versions don't fit beside the button, the button goes under them, so a version is never broken in two.
        BesideOrUnder(Modifier.weight(1f), label = {
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(name, style = MaterialTheme.typography.bodyLarge)
                val muted = MaterialTheme.colorScheme.onSurfaceVariant
                val caption = MaterialTheme.typography.bodyMedium
                when {
                    row.updating && row.latest != null -> Text(stringResource(R.string.software_installing, row.latest), style = caption, color = IosColor.link)
                    row.error != null -> Text(listOfNotNull(row.unnamed.takeIf { online }, stringResource(R.string.software_couldnt_update)).joinToString(" · "), style = caption, color = IosColor.attention)
                    row.newer && row.current != null && row.latest != null -> {
                        val heading = MaterialTheme.colorScheme.onSurface
                        Text(buildAnnotatedString {
                            withStyle(SpanStyle(color = muted)) { append(row.current); append(" → ") }
                            withStyle(SpanStyle(color = heading, fontWeight = FontWeight.SemiBold)) { append(row.latest) }
                        }, style = caption, softWrap = false)
                    }
                    justUpdated && row.current != null -> Text(stringResource(R.string.software_updated_version, row.current), style = caption, color = IosColor.success)
                    else -> Text(row.current ?: "—", style = caption, color = muted)
                }
            }
        }, trailing = trailing)
    }
}

@Composable
private fun BesideOrUnder(modifier: Modifier, label: @Composable () -> Unit, trailing: @Composable () -> Unit) {
    androidx.compose.ui.layout.Layout(contents = listOf(label, trailing), modifier = modifier) { (labels, trailings), constraints ->
        val gap = 8.dp.roundToPx()
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val end = trailings.map { it.measure(loose) }
        val endWidth = end.maxOfOrNull { it.width } ?: 0
        val beside = end.isEmpty() || labels.sumOf { it.maxIntrinsicWidth(constraints.maxHeight) } + gap + endWidth <= constraints.maxWidth
        val start = labels.map { it.measure(loose.copy(maxWidth = if (beside && end.isNotEmpty()) constraints.maxWidth - gap - endWidth else constraints.maxWidth)) }
        val startHeight = start.maxOfOrNull { it.height } ?: 0
        val endHeight = end.maxOfOrNull { it.height } ?: 0
        val height = if (beside) maxOf(startHeight, endHeight) else startHeight + gap + endHeight
        layout(constraints.maxWidth, height.coerceIn(constraints.minHeight, constraints.maxHeight)) {
            start.forEach { it.placeRelative(0, if (beside) (height - it.height) / 2 else 0) }
            end.forEach { if (beside) it.placeRelative(constraints.maxWidth - it.width, (height - it.height) / 2) else it.placeRelative(0, startHeight + gap) }
        }
    }
}

/** A row's Update: a small tinted capsule that stays visible while disabled. */
@Composable
private fun SoftwareButton(title: String, target: String, enabled: Boolean, onClick: () -> Unit) {
    NuphosTonalButton(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        colors = ButtonDefaults.filledTonalButtonColors(containerColor = IosColor.link.copy(alpha = 0.12f), contentColor = IosColor.link),
        modifier = Modifier.heightIn(min = 48.dp).testTag("update-$target")) {
        Text(title, style = MaterialTheme.typography.labelLarge)
    }
}

/** One line under the rows: a spinner or an icon, a title and what it means. */
@Composable
private fun SoftwareState(icon: Pair<ImageVector, Color>?, title: String, text: String) {
    Row(Modifier.padding(horizontal = 4.dp).testTag("software-state").semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.padding(top = 2.dp).size(18.dp), contentAlignment = Alignment.Center) {
            if (icon == null) NuphosSpinner(Modifier.size(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
            else Icon(icon.first, null, tint = icon.second, modifier = Modifier.size(18.dp))
        }
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
