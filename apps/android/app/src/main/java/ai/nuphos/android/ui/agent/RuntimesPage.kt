package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosPullBox
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.PhoneAndroid
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.ui.semantics.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import ai.nuphos.android.data.*
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.theme.IosColor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

/**
 * A destination, not a runtime picker: inspecting a runtime never changes the composer selection.
 * [connecting] opens the Connect a computer guide from the host's own Add computer button.
 */
@Composable
fun RuntimesPage(connecting: Boolean = false, onConnectDone: () -> Unit = {}, showConnectRow: Boolean = true,
    linkedDeviceId: String? = null, onLinkedDeviceOpened: () -> Unit = {}) {
    val auth = LocalAuthSession.current
    val agents = LocalAgentStore.current
    val team = agents.selectedTeam
    val account = auth.user?.id
    val token = auth.token
    val authRevision = auth.generation
    val consent = AiAccess.revision
    val workspace = agents.workspaceRevision
    val scope = rememberCoroutineScope()
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    if (team == null || token == null || account == null || !auth.aiAllowed) return
    key(account, token, authRevision, consent, workspace, team) {
        val access = remember { AiAccess.bind(token) }
        val current = remember { { auth.user?.id == account && auth.token == token && auth.generation == authRevision &&
            auth.aiAllowed && access() && agents.workspaceRevision == workspace && agents.selectedTeam == team } }
        val api = remember { AgentRuntimeApi(token, team.id) }
        val expired = remember { { if (current()) auth.signOut(NuphosApi.Failure.Unauthorized.message) } }
        val observations = remember { RuntimesStore(scope, current, api::catalog, api::quotas, api::devices, expired) }
        val selection = remember { auth.runtimeSelections.bind(account, team.id) }
        val setup = remember { RuntimeSetupStore(api, scope, current, { current() && agents.selectedTeam?.isAdministrator == true }, selection, expired, loginAllowed = { runtime -> current() && inventoryDestination(runtime, agents.selectedTeam?.isAdministrator == true, observations.devices) == InventoryDestination.ProviderSignIn }, useSelectedRuntime = false) }
        var guide by remember { mutableStateOf(false) }
        var adding by remember { mutableStateOf<RuntimeGroup?>(null) }
        var managing by remember { mutableStateOf(false) }
        var runtimeId by remember { mutableStateOf<String?>(null) }
        var desktopRuntimeId by remember { mutableStateOf<String?>(null) }
        DisposableEffect(observations, setup) { onDispose { observations.close(); setup.close() } }
        LaunchedEffect(observations, lifecycle) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
                while (isActive && current()) { observations.refresh(); delay(15_000) }
            }
        }
        // Waits for the device list, which names only the computers this viewer may open.
        LaunchedEffect(linkedDeviceId, observations.loaded) {
            if (linkedDeviceId == null || !observations.loaded) return@LaunchedEffect
            desktopRuntimeId = observations.devices.firstOrNull { it.id == linkedDeviceId && it.online }?.desktopRuntimeId
            // An offline computer stays on the list; its screen must not open by itself later.
            onLinkedDeviceOpened()
        }
        val thisPhone = rememberThisPhone(observations::refresh)
        val software = remember { ComputerSoftwareStore(current, api::computerUpdate, api::updateComputer, expired) }
        val softwareEntry = computerSoftware(software, observations, current, scope)
        if (current()) {
        RuntimeInventory(observations, thisPhone = thisPhone,
            onRuntime = { setup.clearSignInFocus(); runtimeId = it; managing = true }, onAdd = { adding = it }, onConnect = if (showConnectRow) ({ guide = true }) else null, resume = { BoxResumeButton(it, observations::refresh) },
            onDesktop = { desktopRuntimeId = it },
            software = softwareEntry.chip, onRefresh = softwareEntry.refresh, restarting = softwareEntry.restarting, updating = softwareEntry.updating,
            deleteBox = { device ->
                if (!current()) throw CancellationException()
                try {
                    BoxApi(token, team.id).deleteBox(device.id)
                } catch (_: NuphosApi.Failure.Unauthorized) {
                    expired()
                    throw CancellationException()
                }
            })
        desktopRuntimeId?.let { id ->
            ai.nuphos.android.desktop.ComputerDesktopScreen(team.id, id, agents, eligible = {
                current() && observations.devices.any { it.online && it.desktopRuntimeId == id }
            }) { desktopRuntimeId = null }
        }
        if (guide || connecting) ConnectComputerFlow { guide = false; onConnectDone(); observations.refresh() }
        adding?.let { target ->
            val device = observations.devices.firstOrNull { it.id == target.device?.id }
            if (device?.canAddRuntime == true) key(device.id) {
                val creation = remember { NewRuntimeStore(api, scope, device,
                    { observations.runtimes.filter { it.local?.deviceId == device.id } },
                    { current() && observations.devices.any { it.id == device.id && it.canAddRuntime } }, expired,
                    refresh = observations::refresh, finished = { adding = null; observations.refresh() }) }
                val newSelection = remember { RuntimeSelections.Selection(account, team.id).also {
                    it.saveCatalog(observations.runtimes.filter { row -> row.local?.deviceId == device.id })
                } }
                val transport = remember { object : RuntimeTransport by api {
                    override suspend fun catalog(): List<AgentRuntime> {
                        val rows = api.catalog()
                        val pending = creation.runtime
                        return if (pending != null && rows.none { it.id == pending.id }) rows + pending else rows
                    }
                } }
                val newSetup = remember { RuntimeSetupStore(transport, scope, current, { false }, newSelection, expired,
                    loginAllowed = { runtime -> current() && runtime.local?.deviceId == device.id &&
                        observations.devices.any { it.id == device.id && it.canAddRuntime } }, useSelectedRuntime = false) }
                DisposableEffect(creation) { onDispose { creation.close(); newSetup.close(); newSelection.invalidate() } }
                NewRuntimeSheet(creation, newSetup, api)
            }
        }
        if (managing && setup.isSourceCurrent()) {
            val runtime = runtimeId?.let { id -> observations.runtimes.firstOrNull { it.id == id } }
            val destination = runtime?.let { inventoryDestination(it, team.isAdministrator, observations.devices) }
            val device = runtime?.local?.deviceId?.let { id -> observations.devices.firstOrNull { it.id == id } }
            val removable = runtime != null && RuntimeRemoval.canRemove(runtime, device) &&
                device?.let { softwareEntry.restarting(it.id) } != true
            val close: () -> Unit = { managing = false; runtimeId = null; observations.refresh() }
            val closeAfterRemoval: () -> Unit = { managing = false; runtimeId = null; observations.refreshAfterMutation() }
            val removeLocal: suspend (AgentRuntime) -> Unit = { target ->
                if (!current()) throw CancellationException()
                val deviceId = target.local?.deviceId?.takeIf { it.isNotBlank() } ?: throw NuphosApi.Failure.InvalidResponse
                val agent = RuntimeRemoval.localRemovalId(target) ?: throw NuphosApi.Failure.InvalidResponse
                try {
                    api.removeLocal(deviceId, agent, force = RuntimeRemoval.shouldForce(target))
                    selection.saveCatalog(selection.catalog.filterNot { it.id == target.id })
                    if (selection.loginRuntimeId == target.id) {
                        selection.loginReview = false
                        selection.loginRuntimeId = null
                        selection.loginProvider = null
                        selection.loginAttemptId = null
                    }
                } catch (_: NuphosApi.Failure.Unauthorized) {
                    expired()
                    throw CancellationException()
                }
            }
            if (runtime != null && destination == InventoryDestination.ProviderSignIn) RuntimeSetupSheet(setup, onDismiss = close,
                quotas = observations.quotas, initialManaging = true, initialSignInRuntimeId = runtime.id, inventoryMode = true, devices = observations.devices,
                onRemove = if (removable) removeLocal else null, onRemoved = closeAfterRemoval, computer = api)
            else RuntimeInventoryInstructions(runtime, destination, onClose = close,
                // A computer the device list does not have is not shared with the viewer: its owner signs it in.
                teammate = runtime?.local?.let { local -> observations.devices.none { it.id == local.deviceId } } == true,
                onRemove = if (removable && runtime != null) ({ removeLocal(runtime) }) else null,
                onRemoved = closeAfterRemoval)
        }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RuntimeInventory(store: RuntimesStore, onRuntime: (String) -> Unit, onAdd: (RuntimeGroup) -> Unit = {}, onConnect: (() -> Unit)? = null, resume: (@Composable (RuntimeDevice) -> Unit)? = null,
    deleteBox: (suspend (RuntimeDevice) -> Unit)? = null,
    onDesktop: ((String) -> Unit)? = null,
    thisPhone: ThisPhone? = null,
    /** A computer's software entry on its header (#7042), drawn only where it has one. */
    software: (@Composable (RuntimeGroup) -> Unit)? = null,
    /** Pull to refresh also reads what [software] shows. */
    onRefresh: () -> Unit = {},
    /** Whether Nuphos restarts on this computer: its other actions wait until it is back, as on iOS. */
    restarting: (deviceId: String) -> Boolean = { false },
    /** Whether a provider's CLI on a computer, or the Nuphos there, is restarting for an update. */
    updating: (deviceId: String, provider: String) -> Boolean = { _, _ -> false },
) {
    val deleteScope = rememberCoroutineScope()
    var confirmingBox by remember { mutableStateOf<RuntimeDevice?>(null) }
    var deletingBox by remember { mutableStateOf(false) }
    var deleteFailure by remember { mutableStateOf<String?>(null) }
    confirmingBox?.let { device ->
        NuphosAlertDialog(
            onDismissRequest = { confirmingBox = null },
            title = { Text(stringResource(R.string.box_delete_named, device.label)) },
            text = { Text(stringResource(R.string.box_delete_body)) },
            confirmButton = {
                NuphosDialogButton(
                    enabled = !deletingBox && !store.loading,
                    destructive = true,
                    onClick = {
                        confirmingBox = null
                        if (deleteBox != null && store.devices.any { it.id == device.id && it.box != null && it.canDelete }) {
                            deletingBox = true
                            deleteScope.launch {
                                try {
                                    deleteBox(device)
                                    store.refreshAfterMutation()
                                } catch (error: CancellationException) {
                                    throw error
                                } catch (error: Exception) {
                                    deleteFailure = (error as? RuntimeHttpFailure)?.serverMessage ?: ""
                                } finally {
                                    deletingBox = false
                                }
                            }
                        }
                    },
                ) { Text(stringResource(R.string.box_delete)) }
            },
            dismissButton = { NuphosDialogButton(onClick = { confirmingBox = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }
    deleteFailure?.let { message ->
        NuphosAlertDialog(
            onDismissRequest = { deleteFailure = null },
            title = { Text(stringResource(R.string.box_delete_failed)) },
            text = if (message.isNotBlank()) ({ Text(message) }) else null,
            confirmButton = { NuphosDialogButton(onClick = { deleteFailure = null }) { Text(stringResource(android.R.string.ok)) } },
        )
    }
    var userRefreshing by remember(store) { mutableStateOf(false) }
    LaunchedEffect(store.loading) { if (!store.loading) userRefreshing = false }
    NuphosPullBox(isRefreshing = userRefreshing && store.loading,
        onRefresh = { if (!store.loading) { userRefreshing = true; store.refresh(); onRefresh() } },
        modifier = Modifier.fillMaxSize()) {
        if (!store.loaded) {
            Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center) {
                if (store.errors.isNotEmpty()) {
                    Text(stringResource(R.string.agent_couldnt_load_runtimes), style = MaterialTheme.typography.titleMedium)
                    store.errors.forEach { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    if (store.loading) NuphosSpinner(Modifier.testTag("runtimes-loading"))
                    NuphosTonalButton(onClick = store::refresh, enabled = !store.loading) { Text(stringResource(R.string.try_again)) }
                } else NuphosSpinner(Modifier.testTag("runtimes-loading"))
            }
        } else LazyColumn(Modifier.fillMaxSize().testTag("runtime-inventory"), contentPadding = ai.nuphos.android.ui.components.nuphosSheetContentPadding(horizontal = 20.dp, vertical = 16.dp),
            verticalArrangement = Arrangement.spacedBy(20.dp)) {
            if (onConnect != null) item { NuphosTextButton(onClick = onConnect, modifier = Modifier.testTag("connect-computer")) { Icon(Icons.Outlined.Add, null); Spacer(Modifier.width(8.dp)); Text(stringResource(R.string.box_connect)) } }
            if (store.errors.isNotEmpty()) item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    store.errors.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
                    NuphosTextButton(onClick = store::refresh, enabled = !store.loading) { Text(stringResource(R.string.try_again)) }
                }
            }
            if (store.runtimes.isEmpty() && store.devices.isEmpty() && thisPhone == null) item {
                Column(Modifier.fillMaxWidth().padding(vertical = 32.dp), horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Icon(Icons.Outlined.Cloud, null)
                    Text(stringResource(R.string.agent_no_runtimes), style = MaterialTheme.typography.titleMedium)
                    Text(stringResource(R.string.agent_no_runtimes_body), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            val phoneTitle = android.os.Build.MODEL
            val groups = runtimeGroups(store.runtimes, store.devices, includeEmptyDevices = true)
                .let { if (thisPhone != null) withThisPhone(it, thisPhone.deviceId, phoneTitle) else it }
            items(groups, key = { it.key }) { group ->
                val phone = thisPhone?.takeIf { isThisPhone(group, it.deviceId) }
                Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                    Column {
                        // This phone's runtimes, and their sign-in, wait until it is online, as on iOS: until then they could not answer.
                        val waiting = phone != null && !phone.online
                        val held = group.device?.let { restarting(it.id) } == true
                        RuntimeInventoryHost(group, phone = phone != null, showCount = !waiting, trailing = software?.let { entry -> { entry(group) } })
                        // This phone's own controls sit with its runtime rows, not in a card of their own.
                        phone?.controls?.invoke()
                        val desktopId = group.device?.takeIf { it.online }?.desktopRuntimeId
                        if (desktopId != null && onDesktop != null) {
                            NuphosTextButton(onClick = { onDesktop(desktopId) }, enabled = !held, modifier = Modifier.padding(start = 60.dp)) {
                                Icon(Icons.Outlined.Computer, null, Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text(stringResource(R.string.shell_desktop))
                            }
                        }
                        group.device?.let { device -> resume?.let { Column(Modifier.padding(start = 60.dp, end = 20.dp, bottom = 8.dp)) { it(device) } } }
                        if (!waiting) group.runtimes.forEach { runtime ->
                            HorizontalDivider(Modifier.padding(start = 60.dp, end = 20.dp), thickness = (1f / androidx.compose.ui.platform.LocalDensity.current.density).dp, color = MaterialTheme.colorScheme.outlineVariant)
                            Surface(onClick = { onRuntime(runtime.id) }, color = MaterialTheme.colorScheme.surface,
                                modifier = Modifier.fillMaxWidth().testTag("runtime-row-${runtime.id}")) {
                                Row(Modifier.padding(horizontal = 20.dp, vertical = 12.dp).heightIn(min = 48.dp),
                                    verticalAlignment = androidx.compose.ui.Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    Box(Modifier.width(28.dp), contentAlignment = androidx.compose.ui.Alignment.Center) {
                                        ai.nuphos.android.ui.components.RuntimeMark(runtime.provider, 20.dp)
                                    }
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                                        val provider = inventoryProviderName(runtime.provider)
                                        val name = runtime.local?.agentLabel ?: if (runtime.local != null) provider else runtime.label
                                        Text(name, style = MaterialTheme.typography.titleMedium)
                                        if (name != provider) Text(provider, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        when {
                                            runtime.deleting -> Text(stringResource(R.string.agent_deleting), style = MaterialTheme.typography.bodySmall)
                                            group.device?.let { updating(it.id, runtime.provider) } == true -> Text(stringResource(R.string.software_updating),
                                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                            runtime.status != "active" -> Text(stringResource(R.string.agent_disabled), style = MaterialTheme.typography.bodySmall)
                                            runtime.local?.unavailableReason != null -> Text(stringResource(R.string.chats_presence_unavailable) + " · " + runtime.local.unavailableReason,
                                                style = MaterialTheme.typography.bodySmall)
                                            runtime.local?.online == false || group.device?.online == false -> Text(stringResource(offlineWords(group.device)), style = MaterialTheme.typography.bodySmall)
                                            runtime.signedIn == false || store.quotas[runtime.id]?.needsSignIn == true -> Text(stringResource(R.string.agent_signed_out),
                                                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                        RuntimeInventoryQuota(store.quotas[runtime.id])
                                    }
                                    Icon(androidx.compose.material.icons.Icons.AutoMirrored.Outlined.KeyboardArrowRight, null,
                                        tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(20.dp))
                                }
                            }
                        }
                        if (waiting) Unit
                        else if (group.device?.canAddRuntime == true) NuphosTextButton(onClick = { onAdd(group) }, enabled = !held,
                            modifier = Modifier.padding(horizontal = 16.dp).testTag("new-runtime-${group.device.id}")) {
                            Text(stringResource(R.string.new_runtime_title))
                        } else if (group.runtimes.isEmpty() && group.device?.box == null && phone == null) Text(
                            stringResource(R.string.new_runtime_install, group.title),
                            modifier = Modifier.padding(20.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        val device = group.device
                        if (deleteBox != null && device?.box != null && device.canDelete) {
                            NuphosTextButton(
                                onClick = { confirmingBox = device },
                                enabled = !deletingBox && !store.loading && !held,
                                modifier = Modifier.padding(start = 48.dp).testTag("delete-box-${device.id}"),
                                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                            ) {
                                Icon(painterResource(R.drawable.box_delete_trash), null, Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text(stringResource(R.string.box_delete))
                            }
                        }
                    }
                }
            }
        }
    }
}

/** What a computer that is not online says: a Box still coming up says so, like Desktop and iOS. */
internal fun offlineWords(device: ai.nuphos.android.data.RuntimeDevice?): Int = when (device?.box?.state) {
    "creating" -> R.string.convtext_phase_starting
    "connecting" -> R.string.convtext_phase_connecting
    else -> R.string.agent_offline
}

@Composable
internal fun RuntimeInventoryHost(group: RuntimeGroup, phone: Boolean = false, showCount: Boolean = true, trailing: (@Composable () -> Unit)? = null) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.width(28.dp), contentAlignment = androidx.compose.ui.Alignment.Center) {
            Icon(if (phone) Icons.Outlined.PhoneAndroid else if (group.device?.box != null || group.key.startsWith("runtime:"))
                androidx.compose.material.icons.Icons.Outlined.Inventory2 else Icons.Outlined.Computer, null, Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // The entry sits beside the name and count only, so the meters keep the full width, as iOS's SelectorBoxHeader.
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(group.title, style = MaterialTheme.typography.titleMedium, fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
                    val boxState = when (group.device?.box?.state) {
                        "creating" -> R.string.box_state_starting; "connecting" -> R.string.box_state_connecting
                        "paused" -> R.string.box_state_paused; "error" -> R.string.box_state_error; else -> null
                    }
                    boxState?.let { Text(stringResource(it), style = MaterialTheme.typography.bodySmall) }
                    // The count matches the rows below it, so it is left out while this phone's rows are hidden.
                    if (showCount) Text(pluralStringResource(R.plurals.agent_runtime_count, group.runtimes.size, group.runtimes.size),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                trailing?.invoke()
            }
            group.device?.takeIf { it.online && it.metricsStatus == "live" && it.cpuPercent != null && it.memory != null && it.disk != null }?.let { device ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    RuntimeResourceMeter(stringResource(R.string.agent_meter_cpu), requireNotNull(device.cpuPercent), Modifier.weight(1f))
                    RuntimeResourceMeter(stringResource(R.string.agent_meter_mem), requireNotNull(device.memory).percent.toDouble(), Modifier.weight(1f))
                    RuntimeResourceMeter(stringResource(R.string.agent_meter_disk), requireNotNull(device.disk).percent.toDouble(), Modifier.weight(1f))
                }
                Text(stringResource(R.string.agent_memory_disk, runtimeCapacity(requireNotNull(device.memory)), runtimeCapacity(requireNotNull(device.disk))),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun RuntimeInventoryQuota(usage: ai.nuphos.android.data.RuntimeQuota?) {
    val quota = usage?.withMostLeft
    val tightest = quota?.tightest
    if (tightest != null) {
        val left = tightest.leftPercent
        val tint = usageTint(tightest.usedPercent)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(3.dp), itemVerticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            Box(Modifier.width(44.dp)) { ContinuousUsageBar(left / 100f, color = tint ?: MaterialTheme.colorScheme.onSurface, trackColor = MaterialTheme.colorScheme.outlineVariant) }
            QuotaText(quota, style = MaterialTheme.typography.bodySmall, color = tint ?: MaterialTheme.colorScheme.onSurfaceVariant)
        }
    } else if (quota?.needsSignIn == true) RuntimeSignInRequired()
}

/** The "needs you" line under "Signed out" when the runtime's quota says it needs a sign-in, as iOS's QuotaLine draws it. */
@Composable
private fun RuntimeSignInRequired() {
    val attention = IosColor.attention
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Icon(Icons.Outlined.ErrorOutline, null, Modifier.size(14.dp), tint = attention)
        Text(stringResource(R.string.agent_sign_in_required), style = MaterialTheme.typography.labelMedium, color = attention)
    }
}
internal fun inventoryProviderName(provider: String) = ai.nuphos.android.model.RuntimeIdentity.name(provider)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RuntimeInventoryInstructions(runtime: ai.nuphos.android.data.AgentRuntime?, destination: InventoryDestination?, onClose: () -> Unit, teammate: Boolean = false,
    onRemove: (suspend () -> Unit)? = null, onRemoved: (() -> Unit)? = null) {
    var removing by remember(runtime?.id) { mutableStateOf(false) }
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = { if (!removing) onClose() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !removing),
        containerColor = MaterialTheme.colorScheme.background) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { RuntimePickerHeader(stringResource(R.string.agent_sign_in), enabled = !removing, onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onClose).let { d -> { if (!removing) d() } }) }) {
            Column(Modifier.fillMaxWidth()) {
Column(Modifier.fillMaxWidth().heightIn(max = 640.dp).verticalScroll(androidx.compose.foundation.rememberScrollState()).nuphosSheetTopInset().padding(24.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(12.dp),
            horizontalAlignment = androidx.compose.ui.Alignment.CenterHorizontally) {
            runtime?.let { ai.nuphos.android.ui.components.RuntimeMark(it.provider, 56.dp) }
            val host = runtime?.local?.deviceLabel
            Text(when { runtime == null -> stringResource(R.string.agent_runtime_unavailable); destination == InventoryDestination.Unavailable -> stringResource(R.string.agent_runtime_unavailable)
                host != null && teammate -> stringResource(R.string.agent_ask_owner_sign_in); host != null -> stringResource(R.string.agent_sign_in_on, host); else -> stringResource(R.string.agent_ask_admin_sign_in) }, style = MaterialTheme.typography.titleMedium)
            runtime?.let { Text(ai.nuphos.android.model.RuntimeIdentity.detail(it.provider, it.label), color = MaterialTheme.colorScheme.onSurfaceVariant) }
            Text(when {
                runtime == null -> stringResource(R.string.agent_runtime_gone_body)
                destination == InventoryDestination.Unavailable -> stringResource(R.string.agent_runtime_disabled_body)
                host != null && teammate -> stringResource(R.string.agent_teammate_sign_in_body, host)
                host != null -> stringResource(R.string.agent_host_sign_in_body, host)
                else -> stringResource(R.string.agent_admin_sign_in_body)
            }, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (runtime != null && onRemove != null) {
                RemoveRuntimeAction(runtime, enabled = true, removing = removing,
                    onRemovingChange = { removing = it }, onRemove = onRemove, onRemoved = onRemoved ?: onClose)
            }
            NuphosTextButton(onClick = onClose, enabled = !removing) { Text(stringResource(R.string.done)) }
        }
            }
        }
    }
}
