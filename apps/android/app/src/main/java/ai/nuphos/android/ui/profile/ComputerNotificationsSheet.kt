package ai.nuphos.android.ui.profile

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.theme.NuphosRadius
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.IosColor
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.draw.clip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.Icons
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.border
import androidx.compose.foundation.background
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosSwitch
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntimeApi
import ai.nuphos.android.data.ComputerSubscriptionsApi
import ai.nuphos.android.data.RuntimeDevice
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComputerNotificationsSheet(token: String, teamId: String, onDismiss: () -> Unit) {
    val subscriptions = remember(token) { ComputerSubscriptionsApi(token) }
    val runtime = remember(token, teamId) { AgentRuntimeApi(token, teamId) }
    val scope = rememberCoroutineScope()
    var computers by remember(runtime) { mutableStateOf<List<RuntimeDevice>>(emptyList()) }
    var selected by remember(runtime) { mutableStateOf<Set<String>>(emptySet()) }
    var saving by remember(runtime) { mutableStateOf<Set<String>>(emptySet()) }
    var loading by remember(runtime) { mutableStateOf(true) }
    var failed by remember(runtime) { mutableStateOf(false) }
    var loaded by remember(runtime) { mutableStateOf(false) }
    var retry by remember(runtime) { mutableIntStateOf(0) }

    LaunchedEffect(runtime, retry) {
        loading = true
        failed = false
        try {
            computers = runtime.devices(metrics = false).sortedBy { it.label.lowercase() }
            selected = subscriptions.list()
            loaded = true
        } catch (error: CancellationException) {
            throw error
        } catch (_: Exception) {
            failed = true
            loaded = false
        } finally {
            loading = false
        }
    }

    PushedPage(stringResource(R.string.account_computer_alerts), onDismiss) {
        val ink = MaterialTheme.colorScheme.onSurface
        val muted = LocalMuted.current
        val card = NuphosRadius.card
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Column(Modifier.padding(bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(stringResource(R.string.computer_notifications_intro_title), fontSize = 22.sp, fontWeight = FontWeight.SemiBold,
                    color = ink, modifier = Modifier.semantics { heading() })
                Text(stringResource(R.string.computer_notifications_intro), fontSize = 15.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (loading) NuphosSpinner(Modifier.align(Alignment.CenterHorizontally).padding(16.dp))
            if (failed && !loaded && !loading) Text(stringResource(R.string.computer_notifications_load_failed), color = muted)
            computers.forEach { computer ->
                Row(
                    Modifier.fillMaxWidth().clip(card).background(MaterialTheme.colorScheme.surface)
                        .border(0.5.dp, IosColor.outline, card).padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Box(Modifier.size(42.dp).clip(NuphosRadius.button).background(NuphosTheme.colors.sunken), contentAlignment = Alignment.Center) {
                        Icon(painterResource(R.drawable.bot_access_laptop), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(computer.label, fontSize = 16.sp, fontWeight = FontWeight.Medium, color = ink)
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Box(Modifier.size(6.dp).background(if (computer.online) IosColor.success else muted.copy(alpha = 0.5f), CircleShape))
                            Text(stringResource(if (computer.online) R.string.computer_notifications_online
                                else R.string.computer_notifications_offline), fontSize = 13.sp, color = muted)
                        }
                    }
                    NuphosSwitch(
                        checked = computer.id in selected,
                        enabled = loaded && !loading && computer.id !in saving,
                        modifier = Modifier.testTag("computer-notifications.${computer.id}"),
                        onCheckedChange = { enabled ->
                            saving = saving + computer.id
                            scope.launch {
                                try {
                                    subscriptions.set(computer.id, enabled)
                                    selected = if (enabled) selected + computer.id else selected - computer.id
                                } catch (error: CancellationException) {
                                    throw error
                                } catch (_: Exception) {
                                    failed = true
                                } finally {
                                    saving = saving - computer.id
                                }
                            }
                        },
                    )
                }
            }
            if (loaded && !loading && computers.isEmpty()) Text(stringResource(R.string.computer_notifications_empty), Modifier.padding(16.dp), color = muted)
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(Icons.Outlined.Info, null, Modifier.padding(top = 2.dp).size(14.dp), tint = muted)
                Text(stringResource(R.string.computer_notifications_help), fontSize = 13.sp, lineHeight = 18.sp, color = muted)
            }
            if (failed) {
                NuphosTextButton(enabled = saving.isEmpty(), onClick = { retry++ }) {
                    Text(stringResource(R.string.try_again), color = MaterialTheme.colorScheme.error)
                }
            }
        }
    }
}
