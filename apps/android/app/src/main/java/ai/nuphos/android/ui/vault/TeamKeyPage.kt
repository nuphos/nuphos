package ai.nuphos.android.ui.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyServerTooOld
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.TeamMembersApi
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.data.VaultDevice
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.GroupedCard
import ai.nuphos.android.ui.components.GroupedHeader
import ai.nuphos.android.ui.components.GroupedList
import ai.nuphos.android.ui.components.NuphosAlert
import ai.nuphos.android.ui.components.NuphosBadge
import ai.nuphos.android.ui.components.NuphosButton
import ai.nuphos.android.ui.components.NuphosSecondaryButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosTextField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.profile.PushedPage
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.vault.TeamKey
import ai.nuphos.android.vault.TeamKeyAccess
import ai.nuphos.android.vault.TeamKeyMemory
import ai.nuphos.android.vault.TeamKeyRefused
import ai.nuphos.android.vault.TeamKeyUnproven
import ai.nuphos.android.vault.TeamKeyUnusable
import ai.nuphos.android.vault.VaultCrypto
import ai.nuphos.android.vault.VaultDeviceId
import ai.nuphos.android.vault.VaultKeys
import ai.nuphos.android.vault.approveTeamKeyRequest
import ai.nuphos.android.vault.open
import ai.nuphos.android.vault.teamKeyAccess
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** How often an open page looks for an approval or a new request. */
private const val REFRESH_MS = 10_000L

private class Loaded(val key: TeamKeyState, devices: List<VaultDevice>, val members: List<TeamMember>, private val device: VaultDeviceId?, teamId: String, memory: TeamKeyMemory) {
    val mine = key.recipients.firstOrNull { it.deviceId == device?.deviceId }

    /** What an administrator types to approve this phone, while it waits. */
    val code = if (device != null && mine?.approved == false) TeamKey.code(VaultCrypto.fromB64(device.publicKey), memory.secret(teamId)) else null
    val access = teamKeyAccess(key, devices, device?.deviceId, memory.team(teamId))

    /** This phone's comes from the key it holds, not from the list. */
    fun fingerprint(r: TeamKeyRecipient) = fingerprintOf(if (r == mine && device != null) device.publicKey else r.publicKey)
}

/**
 * A team's key as seen from this phone: asking for it, and an administrator approving the devices that
 * asked. Creating or rotating the key and its recovery code stay on a computer. It shows only names and
 * public key fingerprints, so unlike the Vault it may be captured.
 */
@Composable
fun TeamKeyPage(
    team: Team,
    onDismiss: () -> Unit,
    newApi: (String) -> VaultApi = { VaultApi(it) },
    readMembers: suspend (token: String) -> List<TeamMember> = { TeamMembersApi(it, team.id).members() },
) {
    val auth = LocalAuthSession.current
    val token = auth.token ?: return
    val user = auth.user ?: return
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val keys = remember(user.id) { VaultKeys(context, user.id) }
    val api = remember(token) { newApi(token) }
    var loaded by remember(token, team.id) { mutableStateOf<Loaded?>(null) }
    var failed by remember(token, team.id) { mutableStateOf<Int?>(null) }
    var busy by remember(token, team.id) { mutableStateOf(false) }
    var notice by remember(token, team.id) { mutableStateOf<String?>(null) }
    var approving by remember(token, team.id) { mutableStateOf<TeamKeyRecipient?>(null) }
    var showingVault by remember(token, team.id) { mutableStateOf(false) }

    suspend fun refresh() {
        try {
            loaded = coroutineScope {
                val key = async { api.teamKey(team.id) }
                val devices = async { api.devices() }
                // Only names a row; without it the row says so and still shows the fingerprint.
                val members = async {
                    try { readMembers(token) } catch (e: CancellationException) { throw e } catch (_: Exception) { loaded?.members.orEmpty() }
                }
                Loaded(key.await(), devices.await(), members.await(), keys.device(), team.id, keys.teams)
            }
            failed = null
        } catch (e: CancellationException) { throw e
        } catch (e: NuphosApi.Failure.Unauthorized) { onDismiss(); auth.signOut(e.message)
        } catch (_: TeamKeyServerTooOld) { failed = R.string.team_key_server_old
        } catch (_: Exception) { failed = R.string.team_key_load_failed }
    }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(token, team.id, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { while (true) { refresh(); delay(REFRESH_MS) } }
    }

    fun message(e: Exception) = resources.getString(when {
        e is TeamKeyRefused -> e.reason
        e is TeamKeyServerTooOld -> R.string.team_key_server_old
        e is TeamKeyUnusable || e is TeamKeyUnproven -> R.string.team_key_incomplete
        e is NuphosApi.Failure.Http && e.errorCode == "vault_team_recipient_limit" -> R.string.team_key_limit
        e is NuphosApi.Failure.Http && (e.code == 409 || e.code == 404) -> R.string.vault_changed
        else -> R.string.vault_failed
    })

    /** Runs [block], turning a failure into [notice], and reads the state again either way. */
    fun run(block: suspend () -> Unit) {
        busy = true; notice = null
        scope.launch {
            try {
                try { block() } catch (e: CancellationException) { throw e }
                catch (e: NuphosApi.Failure.Unauthorized) { onDismiss(); auth.signOut(e.message); return@launch }
                catch (e: Exception) { notice = message(e) }
                refresh()
            } finally { busy = false }
        }
    }

    /** Runs [block] with this phone's Vault key once the person has unlocked it; false when they declined. */
    suspend fun unlocked(block: suspend (deviceId: String, privateKey: ByteArray) -> Unit): Boolean {
        val key = runCatching { keys.privateKey() }.getOrNull()
            ?: if (VaultKeys.authenticate(context, resources.getString(R.string.vault_unlock)))
                runCatching { keys.privateKey() }.getOrElse { throw TeamKeyUnusable(it as? Exception ?: Exception(it)) }
            else return false
        try { block(checkNotNull(keys.device()).deviceId, key) } finally { key.fill(0) }
        return true
    }

    PushedPage(stringResource(R.string.team_key_title), onDismiss, titleTag = "team-key-title") {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(vertical = 16.dp).testTag("team-key-page"),
            verticalArrangement = Arrangement.spacedBy(17.dp),
        ) {
            notice?.let { Problem(it, Modifier.testTag("team-key-notice")) }
            val now = loaded
            failed?.let {
                Problem(stringResource(it))
                if (now == null) NuphosSecondaryButton(stringResource(R.string.profile_retry), onClick = { failed = null; scope.launch { refresh() } },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = GroupedList.margin))
            }
            if (now == null) {
                if (failed == null) NuphosSpinner(Modifier.align(Alignment.CenterHorizontally))
            } else {
                ThisPhone(now, busy, team.isAdministrator,
                    onVault = { showingVault = true },
                    onRequest = { run { api.requestTeamKey(team.id, checkNotNull(keys.device()).deviceId) } },
                    onCheck = { run { unlocked { deviceId, key -> api.teamKey(team.id).open(team.id, deviceId, key, keys.teams).values.forEach { it.fill(0) } } } },
                    onRemove = { id -> run { api.removeTeamKey(team.id, id) } })
                if (now.key.rotationRequired && now.access != TeamKeyAccess.NeedsVersion) Card {
                    Headline(stringResource(R.string.team_key_rotate), color = NuphosTheme.colors.warning)
                    Note(stringResource(R.string.team_key_rotate_body))
                }
                Recipients(now, user.id, team.isAdministrator, busy,
                    onApprove = { approving = it },
                    onDecline = { r -> run { api.removeTeamKey(team.id, r.id) } })
            }
        }
    }

    approving?.let { target ->
        Approval(target, onDismiss = { approving = null }) { code ->
            try {
                if (unlocked { deviceId, key -> api.approveTeamKeyRequest(team.id, target, code, deviceId, key, keys.teams) }) {
                    approving = null
                    refresh()
                }
                null
            } catch (e: CancellationException) { throw e
            } catch (e: NuphosApi.Failure.Unauthorized) { onDismiss(); auth.signOut(e.message); null
            } catch (e: Exception) { message(e) }
        }
    }
    if (showingVault) VaultPage(onDismiss = { showingVault = false; scope.launch { refresh() } }, newApi = newApi)
}

/** Asks for the code the waiting device shows, and stays open with the reason [approve] gives when it was not approved. */
@Composable
private fun Approval(target: TeamKeyRecipient, onDismiss: () -> Unit, approve: suspend (code: String) -> String?) {
    var code by remember(target.id) { mutableStateOf("") }
    var busy by remember(target.id) { mutableStateOf(false) }
    var error by remember(target.id) { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    NuphosAlert(
        title = stringResource(R.string.vault_approve_title, target.name),
        message = stringResource(R.string.team_key_approve_body, target.name),
        confirmText = stringResource(R.string.vault_approve),
        dismissText = stringResource(R.string.cancel),
        onConfirm = {
            busy = true; error = null
            scope.launch { try { error = approve(code) } finally { busy = false } }
        },
        onDismiss = { if (!busy) onDismiss() },
        confirmModifier = Modifier.testTag("team-key-approve-confirm"),
        confirmEnabled = !busy && code.isNotBlank(),
    ) {
        NuphosTextField(
            code, { code = it; error = null }, Modifier.fillMaxWidth().padding(vertical = 10.dp).testTag("team-key-approval-code"),
            enabled = !busy, label = stringResource(R.string.team_key_code_shown, target.name), supportingText = error, isError = error != null,
            // A whole code is wider than the dialog.
            singleLine = false,
            keyboardOptions = KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false),
        )
        Note(stringResource(R.string.team_key_approve_permanent))
    }
}

/** What this phone can do next about the key. */
@Composable
private fun ThisPhone(now: Loaded, busy: Boolean, admin: Boolean, onVault: () -> Unit, onRequest: () -> Unit, onCheck: () -> Unit, onRemove: (String) -> Unit) {
    val title: Int
    val body: Int?
    when (now.access) {
        TeamKeyAccess.NoTeamKey -> {
            title = R.string.team_key_none
            body = if (admin) R.string.team_key_none_admin else R.string.team_key_none_member
        }
        TeamKeyAccess.NeedsVault -> { title = R.string.team_key_phone_without; body = R.string.team_key_needs_vault }
        TeamKeyAccess.CanRequest -> { title = R.string.team_key_phone_without; body = R.string.team_key_can_request }
        TeamKeyAccess.Waiting -> { title = R.string.team_key_phone_waiting; body = R.string.team_key_code }
        TeamKeyAccess.NeedsVersion -> { title = R.string.team_key_rotate; body = R.string.team_key_rotate_body }
        TeamKeyAccess.Unchecked -> { title = R.string.team_key_phone_approved; body = R.string.team_key_unchecked }
        TeamKeyAccess.Holds -> { title = R.string.team_key_phone_holds; body = null }
        TeamKeyAccess.Incomplete -> { title = R.string.team_key_phone_without; body = R.string.team_key_incomplete }
    }
    Column {
        Card(Modifier.testTag("team-key-phone:${now.access}")) {
            Headline(stringResource(title), color = if (now.access == TeamKeyAccess.NeedsVersion) NuphosTheme.colors.warning else NuphosTheme.colors.textPrimary)
            body?.let { Note(stringResource(it)) }
            val mine = now.mine
            now.code?.let { Code(it, Modifier.testTag("team-key-code")) }
            val action = Modifier.padding(top = 8.dp).fillMaxWidth()
            when (now.access) {
                TeamKeyAccess.NeedsVault -> NuphosButton(stringResource(R.string.team_key_open_vault), onVault, action, enabled = !busy)
                TeamKeyAccess.CanRequest -> NuphosButton(stringResource(R.string.team_key_request), onRequest, action, enabled = !busy)
                TeamKeyAccess.Waiting -> NuphosSecondaryButton(stringResource(R.string.team_key_cancel_request), { mine?.let { onRemove(it.id) } }, action, enabled = !busy)
                TeamKeyAccess.Incomplete -> NuphosSecondaryButton(stringResource(R.string.vault_remove), { mine?.let { onRemove(it.id) } }, action, enabled = !busy)
                TeamKeyAccess.Unchecked -> NuphosButton(stringResource(R.string.team_key_check), onCheck, action, enabled = !busy)
                TeamKeyAccess.NoTeamKey, TeamKeyAccess.NeedsVersion, TeamKeyAccess.Holds -> Unit
            }
        }
        // Nothing in this app turns encryption on, and holding the key must not read as if it had.
        Note(stringResource(R.string.team_key_not_encryption), FooterPadding)
    }
}

/** The requests, with this phone's own above them in [ThisPhone], and who holds the key. */
@Composable
private fun Recipients(now: Loaded, userId: String, admin: Boolean, busy: Boolean, onApprove: (TeamKeyRecipient) -> Unit, onDecline: (TeamKeyRecipient) -> Unit) {
    val devices = now.key.recipients.filter { it.deviceId != RECOVERY }
    val requests = devices.filter { !it.approved && it.id != now.mine?.id }
    val holders = devices.filter { it.approved }
    if (requests.isNotEmpty()) Column {
        GroupedHeader(stringResource(R.string.team_key_requests))
        requests.forEachIndexed { i, r ->
            RecipientRow(now, r, first = i == 0, last = i == requests.lastIndex) {
                NuphosBadge(stringResource(R.string.vault_waiting), NuphosTheme.colors.warning)
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (admin && now.access == TeamKeyAccess.Holds) NuphosButton(stringResource(R.string.team_key_approve), { onApprove(r) },
                        Modifier.weight(1f).testTag("team-key-approve:${r.id}"), enabled = !busy)
                    if (admin || r.userId == userId) NuphosSecondaryButton(
                        stringResource(if (r.userId == userId) R.string.team_key_cancel_request else R.string.team_key_decline), { onDecline(r) },
                        Modifier.weight(1f).testTag("team-key-decline:${r.id}"), enabled = !busy)
                }
            }
        }
        Note(stringResource(R.string.team_key_requests_note), FooterPadding)
    }
    if (holders.isNotEmpty()) Column {
        GroupedHeader(stringResource(R.string.team_key_holders))
        holders.forEachIndexed { i, r -> RecipientRow(now, r, first = i == 0, last = i == holders.lastIndex) {} }
    }
}

/** The recovery key's device id, as the backend names it; it is no device to list. */
private const val RECOVERY = "recovery"

/** Text under a card, in line with [GroupedHeader]. */
private val FooterPadding = Modifier.padding(start = GroupedList.margin + 4.dp, end = GroupedList.margin + 4.dp, top = 8.dp)

@Composable
private fun RecipientRow(now: Loaded, r: TeamKeyRecipient, first: Boolean, last: Boolean, below: @Composable ColumnScope.() -> Unit) {
    Card(Modifier.testTag("team-key-recipient:${r.id}"), first, last) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Headline(r.name, Modifier.weight(1f, fill = false), maxLines = 1)
            if (r.id == now.mine?.id) NuphosBadge(stringResource(R.string.team_key_this_phone), NuphosTheme.colors.textSecondary)
            else if (r.computer) NuphosBadge(stringResource(R.string.team_key_computer), NuphosTheme.colors.textSecondary)
        }
        Note(now.members.firstOrNull { it.id == r.userId }?.displayName ?: stringResource(R.string.team_key_unknown_member))
        Code(now.fingerprint(r))
        below()
    }
}

@Composable
private fun Card(modifier: Modifier = Modifier, first: Boolean = true, last: Boolean = true, content: @Composable ColumnScope.() -> Unit) =
    GroupedCard(first, last, modifier) {
        Column(Modifier.fillMaxWidth().padding(horizontal = GroupedList.inset, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(4.dp), content = content)
    }

@Composable
private fun Headline(text: String, modifier: Modifier = Modifier, color: Color = NuphosTheme.colors.textPrimary, maxLines: Int = Int.MAX_VALUE) =
    BasicText(text, modifier, IosText.body.copy(color = color), overflow = TextOverflow.Ellipsis, maxLines = maxLines)

@Composable
private fun Note(text: String, modifier: Modifier = Modifier) =
    BasicText(text, modifier, IosText.footnote.copy(color = NuphosTheme.colors.textSecondary))

@Composable
private fun Problem(text: String, modifier: Modifier = Modifier) =
    BasicText(text, modifier.padding(horizontal = GroupedList.margin + 4.dp), IosText.subheadline.copy(color = NuphosTheme.colors.danger))

@Composable
private fun Code(text: String, modifier: Modifier = Modifier) =
    BasicText(text, modifier, IosText.subheadline.copy(color = NuphosTheme.colors.textPrimary, fontFamily = FontFamily.Monospace))
