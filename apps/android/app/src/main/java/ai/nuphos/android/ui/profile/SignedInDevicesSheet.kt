package ai.nuphos.android.ui.profile

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.model.ConnectedTools
import ai.nuphos.android.model.SignInSession
import ai.nuphos.android.model.SignInSessions
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.theme.NuphosTheme
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

sealed interface DevicesLoad {
    data object Loading : DevicesLoad
    data class Ready(val sessions: List<SignInSession>) : DevicesLoad
    /** A sign-in from before sessions: it works, but has no session to manage from. */
    data object SignInAgain : DevicesLoad
    data object Failed : DevicesLoad
}

/** The API's answer to a sign-in from before sessions. Not an error, and never a reason to sign out. */
internal fun Throwable.isSessionRequired() =
    this is NuphosApi.Failure.Http && code == 403 && errorCode == "session_required"

/** Devices & AI tools: where the account is signed in and the AI tools connected to it, with a way to end each. */
@Composable
fun SignedInDevicesSheet(onDismiss: () -> Unit) {
    val auth = LocalAuthSession.current
    val token = auth.token ?: return
    val generation = auth.generation
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var load by remember(token, generation) { mutableStateOf<DevicesLoad>(DevicesLoad.Loading) }
    var busy by remember(token, generation) { mutableStateOf(false) }
    var notice by remember(token, generation) { mutableStateOf<DevicesNotice?>(null) }
    var tools by remember(token, generation) { mutableStateOf(ConnectedToolsState()) }
    fun current() = auth.token == token && auth.generation == generation
    fun failed(e: Exception): Boolean {
        if (!current()) return true
        if (e is NuphosApi.Failure.Unauthorized) { onDismiss(); auth.signOut(e.message); return true }
        return false
    }
    suspend fun refresh() {
        try {
            val sessions = AccountApi(token).signInSessions()
            if (current()) load = DevicesLoad.Ready(SignInSessions.sorted(sessions))
        } catch (e: CancellationException) { throw e
        } catch (e: Exception) {
            if (!failed(e)) load = if (e.isSessionRequired()) DevicesLoad.SignInAgain else DevicesLoad.Failed
        }
    }
    suspend fun refreshTools() {
        try {
            val listed = AccountApi(token).connectedTools()
            if (current()) tools = tools.copy(load = listed?.let { ToolsLoad.Ready(ConnectedTools.rows(it)) } ?: ToolsLoad.Hidden)
        } catch (e: CancellationException) { throw e
        } catch (e: Exception) {
            if (failed(e)) return
            // A list already on screen stays.
            if (e.isSessionRequired()) tools = tools.copy(load = ToolsLoad.Hidden)
            else if (tools.load !is ToolsLoad.Ready) tools = tools.copy(load = ToolsLoad.Failed)
        }
    }
    LaunchedEffect(token, generation) {
        launch { refresh() }
        launch { refreshTools() }
    }
    DevicesPage(stringResource(R.string.profile_devices_page_title), onDismiss) {
        SignedInDevicesContent(
            load = load,
            busy = busy,
            notice = notice,
            tools = tools,
            onSignOut = { target ->
                busy = true; notice = null
                scope.launch {
                    try {
                        notice = DevicesNotice(if (target == null) {
                            val revoked = AccountApi(token).signOutOtherSessions()
                            resources.getQuantityString(R.plurals.profile_devices_signed_out_others, revoked, revoked)
                        } else {
                            AccountApi(token).signOutSession(target.id)
                            resources.getString(R.string.profile_devices_signed_out, SignInSessions.device(target))
                        })
                    } catch (e: CancellationException) { throw e
                    } catch (e: Exception) {
                        if (!failed(e)) notice = DevicesNotice(resources.getString(R.string.profile_devices_sign_out_failed), failed = true)
                    } finally {
                        if (current()) { refresh(); busy = false }
                    }
                }
            },
            onSignInAgain = { onDismiss(); auth.signOut() },
            onRetry = { load = DevicesLoad.Loading; scope.launch { refresh() } },
            onDisconnect = { tool ->
                tools = tools.copy(disconnecting = tool.id, notice = null)
                scope.launch {
                    try {
                        AccountApi(token).disconnectTool(tool.id)
                        if (current()) tools = tools.without(tool.id)
                            .copy(notice = DevicesNotice(resources.getString(R.string.profile_tools_disconnected, tool.name)))
                    } catch (e: CancellationException) { throw e
                    } catch (e: Exception) {
                        if (!failed(e)) tools = tools.copy(
                            notice = DevicesNotice(resources.getString(R.string.profile_tools_disconnect_failed, tool.name), failed = true),
                        )
                    } finally {
                        if (current()) { refreshTools(); tools = tools.copy(disconnecting = null) }
                    }
                }
            },
            onRetryTools = { tools = tools.copy(load = ToolsLoad.Loading); scope.launch { refreshTools() } },
        )
    }
}

/** `onSignOut(null)` signs out every other device. Each action asks first. */
@Composable
internal fun SignedInDevicesContent(
    load: DevicesLoad,
    busy: Boolean,
    notice: DevicesNotice?,
    tools: ConnectedToolsState,
    onSignOut: (SignInSession?) -> Unit,
    onSignInAgain: () -> Unit,
    onRetry: () -> Unit,
    onDisconnect: (ConnectedTools.Row) -> Unit,
    onRetryTools: () -> Unit,
    now: Instant = Instant.now(),
) {
    var confirming by remember { mutableStateOf<Confirming?>(null) }
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 24.dp)
            .testTag("devices-content"),
        verticalArrangement = Arrangement.spacedBy(28.dp),
    ) {
        DevicesList(load, now, enabled = !busy, onSignOut = { confirming = Confirming.Device(it) }, onSignInAgain, onRetry)
        if (load is DevicesLoad.Ready && load.sessions.any { it.current != true }) {
            DevicesSection(footer = stringResource(R.string.profile_devices_tools_stay), notice = notice) {
                DevicesActionRow(stringResource(R.string.profile_devices_sign_out_all), NuphosTheme.colors.attention, enabled = !busy) {
                    confirming = Confirming.OtherDevices
                }
            }
        } else if (notice != null) {
            // After the last other device is signed out, the result has no action to sit under.
            DevicesNoticeText(notice, "devices-notice")
        }
        if (load != DevicesLoad.SignInAgain) ConnectedToolsSection(tools, { confirming = Confirming.Tool(it) }, onRetryTools)
    }
    val dismiss = { confirming = null }
    when (val target = confirming) {
        null -> {}
        is Confirming.Device -> DevicesConfirmDialog(
            title = stringResource(R.string.profile_devices_sign_out_device_confirm, SignInSessions.device(target.session)),
            message = stringResource(R.string.profile_devices_sign_out_device_body),
            action = stringResource(R.string.sign_out),
            onDismiss = dismiss,
            onConfirm = { dismiss(); onSignOut(target.session) },
        )
        Confirming.OtherDevices -> DevicesConfirmDialog(
            title = stringResource(R.string.profile_devices_sign_out_all_confirm),
            message = stringResource(R.string.profile_devices_sign_out_all_body),
            action = stringResource(R.string.sign_out),
            onDismiss = dismiss,
            onConfirm = { dismiss(); onSignOut(null) },
        )
        is Confirming.Tool -> DevicesConfirmDialog(
            title = stringResource(R.string.profile_tools_disconnect_confirm, target.row.name),
            message = ConnectedTools.disconnectMessage(target.row),
            action = stringResource(R.string.profile_tools_disconnect),
            onDismiss = dismiss,
            onConfirm = { dismiss(); onDisconnect(target.row) },
        )
    }
}

/** What the open dialog asks about. */
private sealed interface Confirming {
    data class Device(val session: SignInSession) : Confirming
    data object OtherDevices : Confirming
    data class Tool(val row: ConnectedTools.Row) : Confirming
}

@Composable
private fun DevicesList(
    load: DevicesLoad,
    now: Instant,
    enabled: Boolean,
    onSignOut: (SignInSession) -> Unit,
    onSignInAgain: () -> Unit,
    onRetry: () -> Unit,
) {
    DevicesSection(
        title = if (load == DevicesLoad.SignInAgain) null else stringResource(R.string.profile_devices_title),
        footer = if (load == DevicesLoad.Failed) null else stringResource(R.string.profile_devices_intro),
    ) {
        when (load) {
            DevicesLoad.Loading -> DevicesLoadingRow()
            DevicesLoad.SignInAgain -> {
                DevicesRow(first = true) {
                    DevicesRowMessage(
                        stringResource(R.string.profile_devices_sign_in_again_title),
                        stringResource(R.string.profile_devices_sign_in_again_body),
                    )
                }
                DevicesActionRow(stringResource(R.string.profile_sign_out_and_sign_in_again), NuphosTheme.colors.textLink, first = false, onClick = onSignInAgain)
            }
            DevicesLoad.Failed -> DevicesFailedRow(stringResource(R.string.profile_devices_load_failed), onRetry)
            is DevicesLoad.Ready -> load.sessions.forEachIndexed { index, session ->
                DevicesRow(first = index == 0) {
                    DevicesRowText(
                        name = SignInSessions.device(session),
                        // Keep location and activity separate so long places cannot hide activity.
                        lines = listOf(
                            SignInSessions.place(session),
                            SignInSessions.activity(session, now) ?: stringResource(R.string.profile_devices_last_active_unknown),
                        ),
                        badge = if (session.current == true) stringResource(R.string.profile_devices_this_device) else null,
                    )
                    if (session.current != true) DevicesButton(stringResource(R.string.sign_out), enabled = enabled) { onSignOut(session) }
                }
            }
        }
    }
}

@Composable
internal fun DevicesLoadingRow() = DevicesRow(first = true) {
    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) { NuphosSpinner() }
}
