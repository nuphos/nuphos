package ai.nuphos.android.ui.profile

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.model.SignInSession
import ai.nuphos.android.model.SignInSessions
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.time.Instant
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalResources
import ai.nuphos.android.R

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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SignedInDevicesSheet(onDismiss: () -> Unit) {
    val auth = LocalAuthSession.current
    val token = auth.token ?: return
    val generation = auth.generation
    val scope = rememberCoroutineScope()
    val resources = LocalResources.current
    var load by remember(token, generation) { mutableStateOf<DevicesLoad>(DevicesLoad.Loading) }
    var busy by remember(token, generation) { mutableStateOf(false) }
    var notice by remember(token, generation) { mutableStateOf<String?>(null) }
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
    LaunchedEffect(token, generation) { refresh() }
    PushedPage(stringResource(R.string.profile_devices_title), onDismiss) {
        SignedInDevicesContent(
            load = load,
            busy = busy,
            notice = notice,
            onSignOut = { target ->
                busy = true; notice = null
                scope.launch {
                    try {
                        notice = if (target == null) {
                            val revoked = AccountApi(token).signOutOtherSessions()
                            resources.getQuantityString(R.plurals.profile_devices_signed_out_others, revoked, revoked)
                        } else {
                            AccountApi(token).signOutSession(target.id)
                            resources.getString(R.string.profile_devices_signed_out, SignInSessions.device(target))
                        }
                    } catch (e: CancellationException) { throw e
                    } catch (e: Exception) {
                        if (!failed(e)) notice = resources.getString(R.string.profile_devices_sign_out_failed)
                    } finally {
                        if (current()) { refresh(); busy = false }
                    }
                }
            },
            onSignInAgain = { onDismiss(); auth.signOut() },
            onRetry = { load = DevicesLoad.Loading; scope.launch { refresh() } },
        )
    }
}

// SignedInDevicesView.swift's inset-grouped List, its points as dp.
private val Margin = 16.dp
private val Inset = 20.dp
private val CardShape = RoundedCornerShape(26.dp)
private val RowMinHeight = 51.5.dp
private val NameStyle = TextStyle(fontSize = 15.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.sp)
private val BadgeStyle = TextStyle(fontSize = 11.sp, lineHeight = 13.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.sp)
private val DetailStyle = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, letterSpacing = 0.sp)

/** `onSignOut(null)` signs out every other device. Both actions ask first. */
@Composable
internal fun SignedInDevicesContent(
    load: DevicesLoad,
    busy: Boolean,
    notice: String?,
    onSignOut: (SignInSession?) -> Unit,
    onSignInAgain: () -> Unit,
    onRetry: () -> Unit,
    now: Instant = Instant.now(),
) {
    var confirming by remember { mutableStateOf<Confirming?>(null) }
    val description = stringResource(R.string.profile_devices_intro)
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(start = Margin, end = Margin, top = 20.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(25.dp),
    ) {
        when (load) {
            DevicesLoad.Loading -> Section(footer = description) {
                Box(Modifier.fillMaxWidth().heightIn(min = RowMinHeight), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                }
            }
            DevicesLoad.SignInAgain -> Section(footer = description) {
                Column(Modifier.padding(horizontal = Inset, vertical = 15.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.profile_devices_sign_in_again_title), style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
                    Text(stringResource(R.string.profile_devices_sign_in_again_body), style = IosText.footnote, color = LocalMuted.current)
                }
                RowDivider()
                ActionRow(stringResource(R.string.profile_sign_out_and_sign_in_again), IosColor.link, onClick = onSignInAgain)
            }
            DevicesLoad.Failed -> Section {
                Text(stringResource(R.string.profile_devices_load_failed), Modifier.padding(horizontal = Inset, vertical = 15.dp),
                    style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
                RowDivider()
                ActionRow(stringResource(R.string.profile_retry), IosColor.link, onClick = onRetry)
            }
            is DevicesLoad.Ready -> {
                Section(footer = description) {
                    load.sessions.forEachIndexed { index, session ->
                        if (index > 0) RowDivider()
                        DeviceRow(session, now, enabled = !busy, onSignOut = { confirming = Confirming(session) })
                    }
                }
                if (load.sessions.any { it.current != true }) {
                    Section(footer = notice, footerTag = "devices-notice") {
                        ActionRow(stringResource(R.string.profile_devices_sign_out_all), IosColor.destructive, enabled = !busy) {
                            confirming = Confirming(null)
                        }
                    }
                }
            }
        }
        // After the last other device is signed out, the result has no action to sit under.
        if (notice != null && (load as? DevicesLoad.Ready)?.sessions?.any { it.current != true } != true) {
            Text(notice, Modifier.padding(horizontal = Inset).testTag("devices-notice"), style = IosText.footnote, color = LocalMuted.current)
        }
    }
    confirming?.let { (session) ->
        ConfirmSheet(
            title = if (session == null) stringResource(R.string.profile_devices_sign_out_all_confirm)
                else stringResource(R.string.profile_devices_sign_out_device_confirm, SignInSessions.device(session)),
            message = stringResource(if (session == null) R.string.profile_devices_sign_out_all_body else R.string.profile_devices_sign_out_device_body),
            onDismiss = { confirming = null },
            onConfirm = { confirming = null; onSignOut(session) },
        )
    }
}

/** Asking before signing out [session], or every other device when it is null. */
private data class Confirming(val session: SignInSession?)

/** iOS's destructive confirmation dialog, as an Android bottom sheet of actions. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConfirmSheet(title: String, message: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.surface) {
        Column(Modifier.fillMaxWidth().padding(bottom = 16.dp).testTag("devices-confirm")) {
            Text(title, Modifier.padding(horizontal = 24.dp), style = IosText.headline, color = MaterialTheme.colorScheme.onSurface)
            Text(message, Modifier.padding(start = 24.dp, end = 24.dp, top = 6.dp, bottom = 12.dp), style = IosText.subheadline, color = LocalMuted.current)
            ActionRow(stringResource(R.string.sign_out), IosColor.destructive, Modifier.testTag("devices-confirm-sign-out"), inset = 24.dp, onClick = onConfirm)
            ActionRow(stringResource(R.string.cancel), MaterialTheme.colorScheme.onSurface, Modifier.testTag("devices-confirm-cancel"), inset = 24.dp, onClick = onDismiss)
        }
    }
}

@Composable
private fun Section(footer: String? = null, footerTag: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column {
        Surface(shape = CardShape, color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxWidth(), content = content)
        }
        if (footer != null) Text(
            footer,
            Modifier.padding(start = Inset, end = Inset, top = 10.dp).then(if (footerTag != null) Modifier.testTag(footerTag) else Modifier),
            style = IosText.footnote,
            color = LocalMuted.current,
        )
    }
}

@Composable
private fun RowDivider() = HorizontalDivider(Modifier.padding(horizontal = Inset), thickness = 0.5.dp, color = IosColor.separator)

/** A whole-row button, as a `Button` row in an iOS List. */
@Composable
private fun ActionRow(
    label: String,
    color: Color,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    inset: Dp = Inset,
    onClick: () -> Unit,
) {
    Text(
        label,
        modifier.fillMaxWidth().heightIn(min = RowMinHeight).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .wrapContentHeight().padding(horizontal = inset).alpha(if (enabled) 1f else 0.4f),
        style = IosText.body,
        color = color,
    )
}

@Composable
private fun DeviceRow(session: SignInSession, now: Instant, enabled: Boolean, onSignOut: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = Inset, vertical = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    SignInSessions.device(session),
                    Modifier.weight(1f, fill = false),
                    style = NameStyle,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (session.current == true) {
                    Text(
                        stringResource(R.string.profile_devices_this_device),
                        Modifier.background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f), RoundedCornerShape(4.dp))
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        color = IosColor.link,
                        style = BadgeStyle,
                        maxLines = 1,
                    )
                }
            }
            // Keep location and activity separate so long places cannot hide activity.
            Text(SignInSessions.place(session), style = DetailStyle, color = LocalMuted.current, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                SignInSessions.activity(session, now) ?: stringResource(R.string.profile_devices_last_active_unknown),
                style = DetailStyle,
                color = LocalMuted.current,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (session.current != true) {
            // iOS's `.bordered` `.small` button: a grey capsule, 28pt tall.
            Text(
                stringResource(R.string.sign_out),
                Modifier.minimumInteractiveComponentSize().clip(CircleShape).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.12f))
                    .clickable(enabled = enabled, role = Role.Button, onClick = onSignOut)
                    .heightIn(min = 28.dp).wrapContentHeight().padding(horizontal = 11.dp).alpha(if (enabled) 1f else 0.4f),
                style = IosText.subheadline,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
            )
        }
    }
}
