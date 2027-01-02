package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.layout.*
import androidx.compose.ui.Alignment
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.AgentRuntimeApi
import ai.nuphos.android.data.RuntimeQuota
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.agent.RuntimeUsage
import ai.nuphos.android.ui.agent.signsInFromPicker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/** The current usage stays readable even when changing agents is unavailable. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConversationAgentSheet(
    session: ChatSession,
    token: String,
    quotas: Map<String, RuntimeQuota>,
    isCurrent: () -> Boolean,
    onDismiss: () -> Unit,
    loadCatalog: (suspend () -> List<AgentRuntime>)? = null,
    onManage: (() -> Unit)? = null,
) {
    val scope = rememberCoroutineScope()
    val resources = androidx.compose.ui.platform.LocalResources.current
    val devices = ai.nuphos.android.ui.agent.rememberRuntimeDevices(token, session.teamId)
    var catalog by remember(session) { mutableStateOf<List<AgentRuntime>?>(null) }
    var error by remember(session) { mutableStateOf<String?>(null) }
    var refreshing by remember(session) { mutableStateOf(false) }
    var refresh by remember(session) { mutableIntStateOf(0) }
    var pendingLocal by remember(session) { mutableStateOf<AgentRuntime?>(null) }
    var signingIn by remember(session) { mutableStateOf<AgentRuntime?>(null) }
    var committing by remember(session) { mutableStateOf(false) }
    LaunchedEffect(session, token, refresh) {
        refreshing = true
        try {
            val loaded = loadCatalog?.invoke() ?: AgentRuntimeApi(token, session.teamId).catalog()
            if (isCurrent()) { catalog = loaded; error = null }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { if (isCurrent()) error = e.message ?: resources.getString(R.string.composer_load_runtimes_failed) }
        finally { refreshing = false }
    }
    fun move(target: AgentRuntime) {
        if (!isCurrent() || !session.canMoveAgent || committing) return
        if (catalog?.none { it == target && it.selectable && it.local?.online != false } != false || quotas[target.id]?.needsSignIn == true ||
            target.local?.deviceId?.let { id -> devices.firstOrNull { it.id == id }?.online == false } == true) return
        committing = true
        scope.launch {
            error = null
            try {
                session.moveAgent(target)
                if (isCurrent()) onDismiss()
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                if (isCurrent()) {
                    error = e.message ?: resources.getString(R.string.composer_switch_runtime_failed)
                    // Reconcile ambiguous network failures without optimistically changing placement.
                    session.reloadFromServer()
                }
            } finally { committing = false }
        }
    }
    // Keep one expanded anchor and a stable viewport while the catalog loads or changes.
    // Content remains scrollable on short screens and with large text.
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, 
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background,
        onDismissRequest = { if (!session.movingAgent && !committing) onDismiss() },
    ) {
        Column(Modifier.testTag("conversation-runtime-sheet").fillMaxWidth().heightIn(max = 720.dp).fillMaxHeight()) {
            ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { ai.nuphos.android.ui.agent.RuntimePickerHeader(enabled = !session.movingAgent && !committing, onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss)) }) {
            Column(Modifier.fillMaxSize()) {
Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(horizontal = 20.dp, vertical = 16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (session.movingAgent || committing) { NuphosLoading(Modifier.fillMaxWidth()); Text(stringResource(R.string.composer_switching_runtime)) }
                error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
                if (!session.canManage) Text(stringResource(R.string.composer_runtime_view_only))
                else if (!session.canMoveAgent && !session.movingAgent) Text(stringResource(R.string.composer_runtime_wait))
                if (refreshing) { NuphosLoading(Modifier.fillMaxWidth()); Text(stringResource(R.string.composer_loading_runtimes)) }
                val choices = catalog?.filter { session.isOwner && (it.signsInFromPicker(session.runtimeId, quotas) ||
                    it.selectable && it.local?.online != false && quotas[it.id]?.needsSignIn != true) }
                if (choices != null && choices.isEmpty()) {
                    Text(stringResource(R.string.composer_no_runtimes), style = MaterialTheme.typography.titleMedium)
                    Text(stringResource(R.string.composer_no_runtimes_body), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (choices != null) ai.nuphos.android.ui.agent.RuntimeChoiceList(choices, session.runtimeId, quotas,
                    enabled = !refreshing && !committing && session.canMoveAgent, devices = devices, onSignIn = { signingIn = it }, onSelect = { target ->
                        if (!isCurrent() || committing || session.movingAgent) return@RuntimeChoiceList
                        if (target.id == session.runtimeId) onDismiss()
                        else if (target.kind == "local") pendingLocal = target
                        else move(target)
                    })
                onManage?.let { manage ->
                    NuphosTextButton(enabled = !committing && !session.movingAgent && isCurrent(), onClick = ai.nuphos.android.ui.components.rememberAnimatedDismiss(manage)) {
                        Text(stringResource(R.string.composer_manage_runtimes))
                    }
                }
                NuphosTextButton(enabled = !refreshing && !committing && !session.movingAgent, onClick = { refresh++ }) { Text(stringResource(R.string.composer_refresh_runtimes)) }
            }
            }
        }
        }
    }
    signingIn?.let { runtime -> ai.nuphos.android.ui.agent.RuntimeSignInSheet(runtime, devices) { signingIn = null; refresh++ } }
    pendingLocal?.let { target ->
        NuphosAlertDialog(onDismissRequest = { pendingLocal = null }, title = { Text(stringResource(R.string.composer_move_to, target.label)) },
            text = { Text(stringResource(R.string.composer_move_local_body)) },
            confirmButton = { NuphosDialogButton(enabled = isCurrent() && session.canMoveAgent, onClick = { pendingLocal = null; move(target) }) { Text(stringResource(R.string.composer_move)) } },
            dismissButton = { NuphosDialogButton(onClick = { pendingLocal = null }) { Text(stringResource(R.string.cancel)) } })
    }
}
