package ai.nuphos.android.ui.vault

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.data.VaultDevice
import ai.nuphos.android.data.VaultItemSummary
import ai.nuphos.android.data.VaultKey
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.profile.PushedPage
import ai.nuphos.android.vault.VaultCrypto
import ai.nuphos.android.vault.VaultDeviceId
import ai.nuphos.android.vault.VaultKeys
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.view.WindowManager
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private const val CLIPBOARD_SECONDS = 45L
private const val CLIP_LABEL = "nuphos-vault"

/** A value shown on screen, with the `updatedAt` it was read at. */
private data class Revealed(val name: String, val value: String, val seen: String)

private data class Snapshot(val devices: List<VaultDevice>, val items: List<VaultItemSummary>)

/** A value being written. [seen] is the `updatedAt` it was read at, null for a new item. */
private data class Draft(val name: String, val value: String, val seen: String?)

private sealed interface Ask {
    data class Approve(val device: VaultDevice) : Ask
    data class Remove(val device: VaultDevice) : Ask
    data class Delete(val name: String) : Ask
}

/**
 * The Vault: this phone's key, the devices that hold it and the items it can open. The private key never
 * leaves [VaultKeys]; a plaintext value lives only in [revealed] and [draft], and both are dropped when the
 * app stops. The page is excluded from screenshots and the recents thumbnail.
 */
@Composable
fun VaultPage(onDismiss: () -> Unit, newApi: (String) -> VaultApi = { VaultApi(it) }) {
    val auth = LocalAuthSession.current
    val token = auth.token ?: return
    val user = auth.user ?: return
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val keys = remember(user.id) { VaultKeys(context, user.id) }
    val api = remember(token) { newApi(token) }
    var snapshot by remember(token) { mutableStateOf<Snapshot?>(null) }
    var me by remember(token) { mutableStateOf(keys.device()) }
    var failed by remember(token) { mutableStateOf(false) }
    var busy by remember(token) { mutableStateOf(false) }
    var notice by remember(token) { mutableStateOf<String?>(null) }
    var ask by remember(token) { mutableStateOf<Ask?>(null) }
    var revealed by remember(token) { mutableStateOf<Revealed?>(null) }
    var draft by remember(token) { mutableStateOf<Draft?>(null) }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) { revealed = null; draft = null } }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); revealed = null; draft = null }
    }

    fun message(e: Exception) = when {
        e is OutdatedBackend -> resources.getString(R.string.vault_backend_old)
        e is UncomparedDevice -> resources.getString(R.string.vault_compare_first, e.device)
        e is NuphosApi.Failure.Http && e.code == 409 -> resources.getString(R.string.vault_changed)
        else -> resources.getString(R.string.vault_failed)
    }

    /** Runs [block] with the account still signed in, turning a failure into [notice]. */
    fun run(block: suspend () -> Unit) {
        busy = true; notice = null
        scope.launch {
            try { block() }
            catch (e: CancellationException) { throw e }
            catch (e: NuphosApi.Failure.Unauthorized) { onDismiss(); auth.signOut(e.message) }
            catch (e: Exception) { notice = message(e) }
            finally { busy = false }
        }
    }

    suspend fun refresh() {
        try {
            val devices = api.devices()
            // A device removed elsewhere has nothing left to protect: drop its key.
            if (me != null && devices.none { it.id == me?.deviceId }) { keys.forget(); me = null }
            me?.gone(devices)?.forEach { keys.trust(it, null) }
            me = keys.device()
            val member = me?.takeIf { mine -> devices.any { it.id == mine.deviceId && it.enrolled } }
            // A phone still waiting can confirm no one: it lists the others as the backend does.
            snapshot = if (member == null) Snapshot(devices, emptyList()) else Snapshot(member.compared(devices), api.items())
            failed = false
        } catch (e: CancellationException) { throw e
        } catch (e: NuphosApi.Failure.Unauthorized) { onDismiss(); auth.signOut(e.message)
        } catch (e: Exception) { failed = true }
    }
    LaunchedEffect(token) { refresh() }

    /** The private key, asking for the biometric or device credential when it has lapsed. */
    suspend fun privateKey(): ByteArray? {
        runCatching { keys.privateKey() }.getOrNull()?.let { return it }
        if (!VaultKeys.authenticate(context, resources.getString(R.string.vault_unlock))) return null
        // Passed, yet unreadable: the Keystore key is gone (a new lock screen or enrolled finger voids it).
        val key = runCatching { keys.privateKey() }.getOrNull()
        if (key == null) {
            notice = resources.getString(R.string.vault_key_lost)
            snapshot?.devices?.firstOrNull { it.id == me?.deviceId }?.let { ask = Ask.Remove(it) }
        }
        return key
    }

    PushedPage(stringResource(R.string.vault_title), onDismiss) {
        SecureWindow()
        VaultContent(
            snapshot = snapshot, me = me, failed = failed, busy = busy, notice = notice, secure = keys.available(),
            revealed = revealed?.name,
            onRetry = { failed = false; scope.launch { refresh() } },
            onSetUp = {
                run {
                    if (!VaultKeys.authenticate(context, resources.getString(R.string.vault_unlock))) return@run
                    val key = VaultCrypto.generateDeviceKey()
                    var added: String? = null
                    try {
                        val sealed = keys.seal(key.privateKey)
                        val publicKey = VaultCrypto.b64(key.publicKey)
                        val device = api.addDevice(Build.MODEL.take(60) + " (Android)", publicKey)
                        added = device.id
                        keys.store(device.id, publicKey, sealed)
                        me = VaultDeviceId(device.id, publicKey)
                    } catch (e: Exception) {
                        keys.forget()
                        // A device whose key was never kept could approve nobody: take it back out.
                        added?.let { id -> runCatching { api.removeDevice(id) } }
                        throw e
                    }
                    finally { key.privateKey.fill(0) }
                    refresh()
                }
            },
            onApprove = { ask = Ask.Approve(it) },
            onRemove = { ask = Ask.Remove(it) },
            onShow = { name ->
                if (revealed?.name == name) revealed = null
                else run {
                    val key = privateKey() ?: return@run
                    try {
                        val item = api.item(name)
                        val wrapped = item.keys.first { it.deviceId == me?.deviceId }.wrapped
                        revealed = Revealed(name, VaultCrypto.openWith(name, item.ciphertext, wrapped, key).decodeToString(), item.updatedAt)
                    } finally { key.fill(0) }
                }
            },
            valueOf = { revealed?.takeIf { r -> r.name == it }?.value },
            onCopy = { name -> revealed?.takeIf { it.name == name }?.let { copySensitive(context, it.value) } },
            onEdit = { name ->
                revealed?.takeIf { it.name == name }?.let { draft = Draft(name, it.value, it.seen) }
            },
            onAdd = { draft = Draft("", "", null) },
            onDelete = { ask = Ask.Delete(it) },
        )
    }

    ask?.let { pending ->
        val (title, body, confirm) = when (pending) {
            is Ask.Approve -> Triple(stringResource(R.string.vault_approve_title, pending.device.name),
                stringResource(R.string.vault_approve_body, fingerprintOf(pending.device.publicKey)), stringResource(R.string.vault_approve))
            is Ask.Remove -> Triple(stringResource(R.string.vault_remove_title, pending.device.name),
                stringResource(R.string.vault_remove_body), stringResource(R.string.vault_remove))
            is Ask.Delete -> Triple(stringResource(R.string.vault_delete_title, pending.name),
                stringResource(R.string.vault_delete_body), stringResource(R.string.vault_delete))
        }
        NuphosAlertDialog(
            onDismissRequest = { ask = null },
            title = { Text(title) },
            text = { SecureWindow(); Text(body) },
            confirmButton = {
                NuphosDialogButton(onClick = {
                    ask = null
                    run {
                        when (pending) {
                            is Ask.Approve -> {
                                // Only the key whose fingerprint was just shown: one swapped in since is refused.
                                val current = api.devices().firstOrNull { it.id == pending.device.id }
                                if (current?.publicKey != pending.device.publicKey) throw NuphosApi.Failure.Http(409, null)
                                if (!current.enrolled) api.approve(current.id)
                                keys.trust(current.id, current.publicKey)
                                me = keys.device()
                            }
                            is Ask.Remove -> {
                                api.removeDevice(pending.device.id)
                                if (pending.device.id == me?.deviceId) { keys.forget(); me = null }
                                else if (me != null) { keys.trust(pending.device.id, null); me = keys.device() }
                            }
                            is Ask.Delete -> { api.delete(pending.name); if (revealed?.name == pending.name) revealed = null }
                        }
                        refresh()
                    }
                }) { Text(confirm, color = if (pending is Ask.Approve) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error) }
            },
            dismissButton = { NuphosDialogButton(onClick = { ask = null }) { Text(stringResource(R.string.cancel)) } },
        )
    }

    draft?.let { current ->
        DraftDialog(
            draft = current,
            leftOut = leftOut(snapshot?.devices.orEmpty()),
            busy = busy,
            onChange = { draft = it },
            onDismiss = { draft = null },
            onSave = {
                run {
                    // A new item goes to the personal devices, never a computer; an edit keeps who already had it.
                    val devices = api.devices()
                    // An older backend does not say which devices are computers: sharing blind could reach one.
                    if (current.seen == null && devices.all { it.computer == null }) throw OutdatedBackend()
                    // Only devices the dialog named may be left out: show the list as it is now, and let the person save again.
                    val named = leftOut(snapshot?.devices.orEmpty()).map { it.id }
                    if (current.seen == null && leftOut(checkNotNull(me).compared(devices)).any { it.id !in named }) {
                        refresh()
                        throw NuphosApi.Failure.Http(409, null)
                    }
                    val existing = snapshot?.items?.firstOrNull { it.name == current.name }?.deviceIds.orEmpty()
                    val targets = vaultTargets(devices, checkNotNull(me), current.seen == null, existing)
                    val (ciphertext, wrapped) = VaultCrypto.sealFor(
                        current.name, current.value.encodeToByteArray(), targets.associate { it.id to VaultCrypto.fromB64(it.publicKey) })
                    api.put(current.name, ciphertext, wrapped.map { VaultKey(it.key, it.value) }, current.seen)
                    draft = null; revealed = null
                    refresh()
                }
            },
        )
    }
}

private class OutdatedBackend : Exception()

/** An item is shared with [device], whose key was never compared on this phone. */
internal class UncomparedDevice(val device: String) : Exception()

/** Keeps a dialog out of screenshots and the recents thumbnail; call it inside the dialog's content. */
@Composable
private fun SecureWindow() {
    val window = (LocalView.current.parent as? DialogWindowProvider)?.window
    DisposableEffect(window) {
        window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { window?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
}

/**
 * The enrolled devices an item is wrapped for, each under the key compared on this phone: everything but computers
 * when it is new, else who already had it. An edit never leaves one of those out without saying so.
 */
internal fun vaultTargets(devices: List<VaultDevice>, me: VaultDeviceId, isNew: Boolean, existing: List<String>): List<VaultDevice> {
    val compared = me.compared(devices).filter { it.enrolled }
    if (isNew) return compared.filter { it.computer != true }
    devices.firstOrNull { it.enrolled && it.id in existing && compared.none { kept -> kept.id == it.id } }
        ?.let { throw UncomparedDevice(it.name) }
    return compared.filter { it.id in existing }
}

/** The devices of a [VaultDeviceId.compared] list that a new item would go to if they were approved on this phone. */
internal fun leftOut(compared: List<VaultDevice>) = compared.filter { !it.enrolled && it.computer != true }

internal fun fingerprintOf(publicKey: String) = VaultCrypto.fingerprint(VaultCrypto.fromB64(publicKey))

private fun copySensitive(context: Context, value: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    val clip = ClipData.newPlainText(CLIP_LABEL, value)
    clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
    clipboard.setPrimaryClip(clip)
    Handler(Looper.getMainLooper()).postDelayed({
        // Only this copy (the description is readable in the background, the text is not): leave anything copied since.
        if (clipboard.primaryClipDescription?.label == CLIP_LABEL) clipboard.clearPrimaryClip()
    }, CLIPBOARD_SECONDS * 1000)
}

@Composable
private fun VaultContent(
    snapshot: Snapshot?,
    me: VaultDeviceId?,
    failed: Boolean,
    busy: Boolean,
    notice: String?,
    secure: Boolean,
    revealed: String?,
    onRetry: () -> Unit,
    onSetUp: () -> Unit,
    onApprove: (VaultDevice) -> Unit,
    onRemove: (VaultDevice) -> Unit,
    onShow: (String) -> Unit,
    valueOf: (String) -> String?,
    onCopy: (String) -> Unit,
    onEdit: (String) -> Unit,
    onAdd: () -> Unit,
    onDelete: (String) -> Unit,
) {
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(horizontal = 24.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(stringResource(R.string.vault_intro), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        when {
            failed -> Row(verticalAlignment = Alignment.CenterVertically) {
                Text(stringResource(R.string.vault_load_failed), Modifier.weight(1f), color = MaterialTheme.colorScheme.onSurfaceVariant)
                NuphosTextButton(onClick = onRetry) { Text(stringResource(R.string.profile_retry)) }
            }
            snapshot == null -> NuphosSpinner(Modifier.align(Alignment.CenterHorizontally).padding(16.dp))
            else -> {
                val mine = snapshot.devices.firstOrNull { it.id == me?.deviceId }
                if (mine == null) {
                    Text(
                        stringResource(if (secure) R.string.vault_set_up_body else R.string.vault_needs_lock),
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    NuphosFilledButton(onClick = onSetUp, enabled = secure && !busy) { Text(stringResource(R.string.vault_set_up)) }
                }
                if (snapshot.devices.isNotEmpty()) {
                    Text(stringResource(R.string.vault_devices), style = MaterialTheme.typography.titleSmall)
                    Card {
                        snapshot.devices.forEachIndexed { index, device ->
                            if (index > 0) HorizontalDivider()
                            DeviceRow(device, publicKey = if (device.id == me?.deviceId) me.publicKey else device.publicKey, mine = device.id == me?.deviceId, canApprove = mine?.enrolled == true, enabled = !busy,
                                onApprove = { onApprove(device) }, onRemove = { onRemove(device) })
                        }
                    }
                }
                when {
                    mine?.enrolled == true -> {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(stringResource(R.string.vault_items), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                            NuphosTextButton(onClick = onAdd, enabled = !busy) { Text(stringResource(R.string.vault_add)) }
                        }
                        if (snapshot.items.isEmpty()) {
                            Text(stringResource(R.string.vault_empty), color = MaterialTheme.colorScheme.onSurfaceVariant)
                        } else Card {
                            snapshot.items.forEachIndexed { index, item ->
                                if (index > 0) HorizontalDivider()
                                ItemRow(item, snapshot.devices, openable = me?.deviceId in item.deviceIds, value = valueOf(item.name),
                                    shown = revealed == item.name, enabled = !busy,
                                    onShow = { onShow(item.name) }, onCopy = { onCopy(item.name) }, onEdit = { onEdit(item.name) }, onDelete = { onDelete(item.name) })
                            }
                        }
                    }
                    mine != null -> Text(stringResource(R.string.vault_waiting_note), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        notice?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.error) }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun Card(content: @Composable ColumnScope.() -> Unit) {
    Surface(shape = RoundedCornerShape(16.dp), color = MaterialTheme.colorScheme.surfaceContainerLow) {
        Column(Modifier.fillMaxWidth(), content = content)
    }
}

@Composable
private fun DeviceRow(device: VaultDevice, publicKey: String, mine: Boolean, canApprove: Boolean, enabled: Boolean, onApprove: () -> Unit, onRemove: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
                if (mine) stringResource(R.string.vault_this_device, device.name) else device.name,
                style = MaterialTheme.typography.bodyLarge, maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
            Text(fingerprintOf(publicKey), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (!device.enrolled) Text(stringResource(R.string.vault_waiting), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.primary)
        }
        if (!device.enrolled && canApprove && !mine) NuphosTextButton(onClick = onApprove, enabled = enabled) { Text(stringResource(R.string.vault_approve)) }
        NuphosTextButton(onClick = onRemove, enabled = enabled) { Text(stringResource(R.string.vault_remove), color = MaterialTheme.colorScheme.error) }
    }
}

@Composable
private fun ItemRow(
    item: VaultItemSummary,
    devices: List<VaultDevice>,
    openable: Boolean,
    value: String?,
    shown: Boolean,
    enabled: Boolean,
    onShow: () -> Unit,
    onCopy: () -> Unit,
    onEdit: () -> Unit,
    onDelete: () -> Unit,
) {
    Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 12.dp, bottom = 4.dp)) {
        Text(item.name, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
        val names = item.deviceIds.mapNotNull { id -> devices.firstOrNull { it.id == id }?.name }
        Text(
            stringResource(R.string.vault_shared_with, names.joinToString(", ")),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (shown && value != null) Text(value, Modifier.padding(top = 6.dp), style = MaterialTheme.typography.bodyMedium)
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            if (openable) NuphosTextButton(onClick = onShow, enabled = enabled) { Text(stringResource(if (shown) R.string.vault_hide else R.string.vault_show)) }
            if (shown) {
                NuphosTextButton(onClick = onCopy) { Text(stringResource(R.string.vault_copy)) }
                NuphosTextButton(onClick = onEdit, enabled = enabled) { Text(stringResource(R.string.vault_edit)) }
            }
            Spacer(Modifier.weight(1f))
            NuphosTextButton(onClick = onDelete, enabled = enabled) { Text(stringResource(R.string.vault_delete), color = MaterialTheme.colorScheme.error) }
        }
    }
}

@Composable
private fun DraftDialog(draft: Draft, leftOut: List<VaultDevice>, busy: Boolean, onChange: (Draft) -> Unit, onDismiss: () -> Unit, onSave: () -> Unit) {
    var visible by remember { mutableStateOf(false) }
    val nameOk = VaultCrypto.validName(draft.name)
    val tooLong = draft.value.encodeToByteArray().size > VaultCrypto.MAX_VALUE
    NuphosAlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(if (draft.seen == null) R.string.vault_add else R.string.vault_edit)) },
        text = {
            SecureWindow()
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (draft.seen == null) {
                    NuphosFormField(
                        draft.name, { onChange(draft.copy(name = it)) }, singleLine = true,
                        label = { Text(stringResource(R.string.vault_name)) },
                        isError = draft.name.isNotEmpty() && !nameOk,
                        errorMessage = stringResource(R.string.vault_name_rules),
                        supportingText = { Text(stringResource(R.string.vault_name_rules)) },
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii),
                    )
                } else Text(draft.name, style = MaterialTheme.typography.titleSmall)
                NuphosFormField(
                    draft.value, { onChange(draft.copy(value = it)) },
                    label = { Text(stringResource(R.string.vault_value)) },
                    isError = tooLong,
                    errorMessage = stringResource(R.string.vault_too_large),
                    supportingText = if (tooLong) ({ Text(stringResource(R.string.vault_too_large)) }) else null,
                    visualTransformation = if (visible) VisualTransformation.None else PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    modifier = Modifier.heightIn(min = 96.dp),
                )
                NuphosTextButton(onClick = { visible = !visible }) { Text(stringResource(if (visible) R.string.vault_hide else R.string.vault_show)) }
                if (draft.seen == null && leftOut.isNotEmpty()) {
                    Text(stringResource(R.string.vault_left_out, leftOut.joinToString(", ") { it.name }), style = MaterialTheme.typography.bodySmall)
                }
            }
        },
        confirmButton = { NuphosDialogButton(onClick = onSave, enabled = nameOk && draft.value.isNotEmpty() && !tooLong && !busy) { Text(stringResource(R.string.vault_save)) } },
        dismissButton = { NuphosDialogButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}
