package ai.nuphos.android.ui.agent

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosTonalButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import android.content.ActivityNotFoundException
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Cloud
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentDataType
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDataType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeComputerTransport
import ai.nuphos.android.data.RuntimeLoginOption
import ai.nuphos.android.data.apiKeyProviders
import ai.nuphos.android.data.validApiKey
import ai.nuphos.android.ui.components.NuphosLinkButton
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.clickable
import androidx.compose.ui.semantics.Role
import ai.nuphos.android.data.RuntimeHttpFailure
import ai.nuphos.android.data.RuntimeLogin
import ai.nuphos.android.data.RuntimeLoginStep
import ai.nuphos.android.data.runtimeHttpsUrl
import ai.nuphos.android.data.validRuntimeAnswer
import ai.nuphos.android.session.RuntimeRemoval
import ai.nuphos.android.ui.components.NuphosAlert
import ai.nuphos.android.ui.components.NuphosSecondaryButton
import ai.nuphos.android.ui.components.RuntimeMark
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.platform.testTag
import ai.nuphos.android.session.RuntimeSetupStore

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RuntimeSetupSheet(store: RuntimeSetupStore, onDismiss: () -> Unit,
    launchBrowser: ((String) -> Unit)? = null,
    quotas: Map<String, ai.nuphos.android.data.RuntimeQuota> = emptyMap(),
    initialManaging: Boolean = false, initialSignInRuntimeId: String? = null, inventoryMode: Boolean = false, devices: List<ai.nuphos.android.data.RuntimeDevice> = emptyList(),
    dismissEnabled: Boolean = true, externalError: String? = null, onConnected: (() -> Unit)? = null,
    onRemove: (suspend (AgentRuntime) -> Unit)? = null, onRemoved: (() -> Unit)? = null,
    computer: RuntimeComputerTransport? = null) {
    var endpoint by remember(store) { mutableStateOf(false) }
    var endpointBusy by remember(store) { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var browserError by remember { mutableStateOf(false) }
    var managing by remember(store) { mutableStateOf(initialManaging) }
    var detailId by remember(store) { mutableStateOf<String?>(null) }
    var removing by remember(store) { mutableStateOf(false) }
    var signingIn by remember(store) { mutableStateOf<AgentRuntime?>(null) }
    signingIn?.let { runtime -> RuntimeSignInSheet(runtime, devices) { signingIn = null; store.refresh() } }
    val initialCatalogRevision = remember(store) { store.state.catalogRevision }
    var pendingSignIn by remember(store) { mutableStateOf(initialSignInRuntimeId) }
    val detail = remember(store, detailId) { detailId?.let(store::detail) }
    DisposableEffect(detail) { onDispose { detail?.close() } }
    val scroll = key(managing, detailId) { rememberScrollState() }
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val state = store.state
    val selection = store.selection
    val latestConnected by rememberUpdatedState(onConnected)
    // Once connected, closing the sheet keeps the runtime, as "Done" does.
    val dismiss = { code = ""; if (state.attempt?.state == "connected") (latestConnected ?: onDismiss)() else onDismiss() }
    LaunchedEffect(state.catalogLoaded, state.catalogRevision, state.busy) {
        if (!state.busy && state.catalogLoaded && state.catalogRevision > initialCatalogRevision && pendingSignIn != null) {
            if (!store.focusSignIn(requireNotNull(pendingSignIn))) browserError = true
            pendingSignIn = null
        }
    }
    DisposableEffect(store, lifecycle) {
        store.open()
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) store.setForeground(true)
            if (event == Lifecycle.Event.ON_PAUSE) { code = ""; store.setForeground(false) }
        }
        lifecycle.addObserver(observer)
        store.setForeground(lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
        onDispose {
            code = ""; store.close(); lifecycle.removeObserver(observer)
        }
    }
    LaunchedEffect(store.signInRuntime?.id, state.attempt?.attemptId, state.attempt?.state, state.attempt?.step, state.attempt?.codeSubmitted, state.attemptMismatch, selection.selectedId, selection.selected?.provider, selection.selected?.status, selection.selected?.kind) { code = ""; browserError = false }
    val canDismiss = dismissEnabled && !removing && !endpointBusy
    val latestCanDismiss by rememberUpdatedState(canDismiss)
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, containerColor = MaterialTheme.colorScheme.background, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { it != SheetValue.Hidden || latestCanDismiss }), onDismissRequest = { if (canDismiss) dismiss() }, properties = ModalBottomSheetProperties(shouldDismissOnBackPress = canDismiss, securePolicy = androidx.compose.ui.window.SecureFlagPolicy.SecureOn)) {
        androidx.activity.compose.BackHandler(endpoint && canDismiss) { endpoint = false }
        Column(Modifier.fillMaxWidth().heightIn(max = 720.dp).fillMaxHeight()) {
            val signInTitle = store.signInRuntime?.takeIf { detail == null && (initialSignInRuntimeId != null || inventoryMode) }?.label
            ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { RuntimePickerHeader(title = if (endpoint) stringResource(R.string.agent_endpoint_custom) else signInTitle ?: stringResource(if (detail != null) R.string.agent_runtime_details else if (managing) R.string.agent_manage_runtimes else R.string.agent_choose_runtime), enabled = canDismiss, onBack = if (endpoint) ({ endpoint = false }) else null, onClose = ai.nuphos.android.ui.components.rememberAnimatedDismiss(dismiss).let { d -> { if (canDismiss) d() } }) }) {
            Column(Modifier.fillMaxSize()) {
Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(scroll).nuphosSheetTopInset().padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            externalError?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            ai.nuphos.android.ui.components.NuphosSheetPages(Pair(detail != null, managing), Modifier.fillMaxWidth()) { (showDetail, managingNow) ->
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (showDetail && detail != null) {
                RuntimeDetailPage(detail, quotas[detail.runtimeId], onBack = { if (inventoryMode) onDismiss() else detailId = null }, onSignIn = {
                    if (store.focusSignIn(detail.runtimeId)) { detailId = null; managing = true }
                })
            } else {
                if (!managingNow) Text(stringResource(R.string.agent_for_new_tasks),
                    style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (managingNow && !inventoryMode && initialSignInRuntimeId == null) NuphosTextButton(onClick = { code = ""; browserError = false; store.clearSignInFocus(); managing = false }) { Text(stringResource(R.string.agent_back_to_runtimes)) }

                }
                state.error?.let {
                    Text(it, color = MaterialTheme.colorScheme.error)
                    if (managingNow && !state.catalogLoaded) NuphosTextButton(onClick = store::refresh, enabled = !state.busy) {
                        Text(stringResource(R.string.agent_retry_runtime_list))
                    }
                }
                state.message?.let { Text(it) }
                if (state.busy) NuphosLoading(Modifier.fillMaxWidth())
                if (selection.reselectionRequired) Text(stringResource(R.string.agent_reselect_runtime))
                if (!managingNow) {
                    val ready = selection.catalog.filter { it.signsInFromPicker(selection.selectedId, quotas) ||
                        it.selectable && it.local?.online != false && quotas[it.id]?.needsSignIn != true }
                    RuntimeChoiceList(ready, selection.selectedId, quotas,
                        enabled = !state.busy && state.catalogLoaded, devices = devices,
                        onDetail = { runtime -> detailId = runtime.id },
                        onSignIn = { signingIn = it },
                        onSelect = { runtime -> code = ""; store.select(runtime.id); if (store.selection.selectedId == runtime.id && store.selection.valid) onDismiss() })
                    if (state.catalogLoaded && ready.isEmpty()) Text(stringResource(R.string.agent_no_available_runtimes))
                    NuphosTextButton(onClick = { code = ""; browserError = false; managing = true }) { Text(stringResource(R.string.agent_manage_computers_runtimes)) }
                    NuphosTonalButton(onClick = { store.refresh() }, enabled = !state.busy) { Text(stringResource(R.string.agent_refresh_runtimes)) }
                } else {
                    val signIn = store.signInRuntime
                    if (!inventoryMode && initialSignInRuntimeId == null) NuphosTonalButton(onClick = { code = ""; browserError = false; store.clearSignInFocus(); managing = false }) { Text(stringResource(R.string.agent_change_runtime)) }
                    val deviceId = signIn?.local?.deviceId
                    val agent = signIn?.let(RuntimeRemoval::localRemovalId)
                    val offersEndpoint = computer != null && deviceId != null && agent != null && devices.any { it.id == deviceId && signIn.provider in it.customProviders }
                    if (endpoint && offersEndpoint && store.canSignIn) {
                        CustomEndpointForm(signIn, computer, deviceId, agent, onBusy = { endpointBusy = it },
                            onSaved = { endpoint = false; if (latestConnected != null) latestConnected?.invoke() else store.refresh() },
                            onRemoved = { endpoint = false; store.refresh() }) { store.onComputer(it) }
                    } else if (store.canSignIn && signIn != null) {
                        RuntimeSignIn(store, signIn, quotas[signIn.id]?.needsSignIn == true, code, { code = it }, browserError, onOpen = { attemptId, url ->
                            val currentUrl = store.authorizationUrlFor(attemptId)
                            if (currentUrl != null && currentUrl == url && runtimeHttpsUrl(currentUrl)) {
                                try { if (launchBrowser != null) launchBrowser(url) else CustomTabsIntent.Builder().setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().launchUrl(context, Uri.parse(url)) }
                                catch (_: ActivityNotFoundException) { browserError = true }
                            }
                        }, onDone = { code = ""; (latestConnected ?: onDismiss)() },
                            removing = removing,
                            onRemovingChange = { removing = it },
                            onRemove = onRemove?.let { remove -> ({ remove(signIn) }) },
                            onRemoved = onRemoved ?: onDismiss,
                            onEndpoint = if (offersEndpoint) ({ code = ""; store.cancelLogin(); endpoint = true }) else null,
                            // One just added was named a moment ago.
                            onRename = if (computer != null && deviceId != null && agent != null && latestConnected == null) ({ label -> store.onComputer { computer.rename(deviceId, agent, label) }; store.refresh() }) else null)
                    } else {
                        if (!state.busy && initialSignInRuntimeId != null) Text(stringResource(R.string.agent_sign_in_unavailable))
                        else if (!store.canAdminister) Text(stringResource(R.string.agent_admins_only_create))
                        NuphosTextButton(onClick = { code = ""; onDismiss() }, enabled = dismissEnabled) { Text(stringResource(R.string.agent_close)) }
                    }
                }
            }
            }
            }
            Spacer(Modifier.height(16.dp))
        }
            }
        }
        }
    }
}

/** Signs a runtime in to the person's own provider account, laid out as iOS's AgentSetupView. */
@Composable
private fun RuntimeSignIn(store: RuntimeSetupStore, runtime: AgentRuntime, needsSignIn: Boolean, code: String, onCode: (String) -> Unit,
    browserError: Boolean, onOpen: (attemptId: String, url: String) -> Unit, onDone: () -> Unit,
    removing: Boolean = false, onRemovingChange: (Boolean) -> Unit = {},
    onRemove: (suspend () -> Unit)? = null, onRemoved: () -> Unit = {},
    onEndpoint: (() -> Unit)? = null, onRename: (suspend (String) -> Unit)? = null) {
    val state = store.state
    val selection = store.selection
    val ours = selection.loginReview && selection.loginRuntimeId == runtime.id && !state.attemptMismatch
    val attempt = state.attempt?.takeIf { ours }
    val connected = attempt?.state == "connected"
    val pending = attempt != null && attempt.pending && attempt.valid(System.currentTimeMillis()) && state.loginReconciled
    val name = inventoryProviderName(runtime.provider)
    val account = signInAccount(runtime.provider)
    // A computer's runtime that is signed in already: signing in again first signs it out,
    // so this shows its status and asks before that (#7530). One its quota says needs a sign-in is not.
    val signedIn = attempt == null && !state.waking && !needsSignIn && runtime.signedIn == true
    val keyed = runtime.local?.apiKey == true
    var keyMode by remember(runtime.id) { mutableStateOf(false) }
    val enteringKey = keyMode && !connected && !signedIn && !state.waking
    var confirmingSignInAgain by remember(runtime.id) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(contentAlignment = Alignment.BottomEnd) {
            RuntimeMark(runtime.provider, 64.dp)
            if (connected || signedIn) Icon(Icons.Filled.CheckCircle, null, Modifier.size(22.dp).offset(6.dp, 6.dp),
                tint = MaterialTheme.colorScheme.primary)
        }
        Text(when {
            connected -> stringResource(R.string.agent_signin_connected)
            signedIn || store.removingKey -> stringResource(R.string.agent_signin_signed_in)
            else -> stringResource(R.string.agent_signin_title, name)
        },
            style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
        Text(when {
            state.waking -> stringResource(R.string.agent_signin_new_runtime_starts)
            signedIn -> stringResource(R.string.agent_signin_ready, runtime.label)
            store.removingKey -> runtime.label
            enteringKey -> stringResource(R.string.agent_key_billing, account)
            attempt == null -> stringResource(R.string.agent_signin_own_account, account)
            connected -> stringResource(R.string.agent_signin_ready, runtime.label)
            attempt.pending -> stringResource(when {
                attempt.step != null && attempt.browserUrl == null -> R.string.agent_signin_choose_steps
                attempt.browserUrl == null -> R.string.agent_signin_page_getting_ready
                else -> R.string.agent_signin_with_account
            }, account)
            else -> attempt.error ?: stringResource(R.string.agent_signin_not_finished)
        }, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    }
    when {
        state.waking -> SignInProgress(stringResource(R.string.agent_signin_starting_runtime))
        store.removingKey -> SignInProgress(stringResource(R.string.agent_key_removing))
        enteringKey -> ApiKeySignIn(store, runtime.provider, attempt, account) { keyMode = false }
        pending -> {
            SignInSteps(store, requireNotNull(attempt), name, signInVendor(runtime.provider), code, onCode, browserError, onOpen)
            NuphosTextButton(onClick = { onCode(""); store.cancelLogin() }, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) {
                Text(stringResource(R.string.cancel))
            }
            if (runtime.provider in apiKeyProviders && !attempt.codeSubmitted) UseApiKey { onCode(""); keyMode = true }
        }
        connected -> NuphosFilledButton(onClick = onDone, enabled = !state.busy, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.done)) }
        signedIn -> {
            if (onRename != null) RenameRuntime(runtime, enabled = !state.busy && !removing, onRename = onRename)
            if (keyed) ai.nuphos.android.ui.components.InsetSection {
                ai.nuphos.android.ui.components.InsetRow { Text(stringResource(R.string.agent_key_signed_in), style = IosText.body) }
                ai.nuphos.android.ui.components.InsetDivider()
                ai.nuphos.android.ui.components.InsetActionRow(stringResource(R.string.agent_key_remove), ai.nuphos.android.ui.theme.IosColor.destructive,
                    Modifier.testTag("runtime-key-remove"), enabled = !state.busy && !removing) { store.removeKey() }
            }
            if (runtime.local?.customProvider == null) NuphosSecondaryButton(stringResource(R.string.agent_sign_in_again), onClick = { confirmingSignInAgain = true },
                enabled = !state.busy && !removing && !state.attemptMismatch, modifier = Modifier.fillMaxWidth().testTag("runtime-sign-in-again"))
            if (confirmingSignInAgain) NuphosAlert(
                title = stringResource(R.string.agent_sign_in_again_title),
                message = stringResource(R.string.agent_sign_in_again_body, runtime.label),
                confirmText = stringResource(R.string.agent_sign_in_again),
                dismissText = stringResource(R.string.cancel),
                onConfirm = {
                    confirmingSignInAgain = false
                    if (keyed) store.removeKey(thenAccount = true)
                    else if (!selection.loginReview || selection.loginRuntimeId != runtime.id) store.startLogin() else store.retryLogin()
                },
                onDismiss = { confirmingSignInAgain = false },
                destructive = true,
                confirmModifier = Modifier.testTag("runtime-sign-in-again-confirm"))
        }
        else -> {
            // A sign-in under review on another runtime does not hold this one back, so it starts fresh.
            val fresh = !selection.loginReview || selection.loginRuntimeId != runtime.id
            // Another sign-in was saved meanwhile; the store refuses to restart over it, so don't offer to.
            NuphosFilledButton(onClick = { if (fresh) store.startLogin() else store.retryLogin() }, enabled = !state.busy && !removing && !state.attemptMismatch,
                modifier = Modifier.fillMaxWidth().testTag("runtime-sign-in-start")) { Text(stringResource(if (fresh) R.string.agent_sign_in else R.string.try_again)) }
            if (runtime.provider in apiKeyProviders) UseApiKey { keyMode = true }
            if (onRename != null) RenameRuntime(runtime, enabled = !state.busy && !removing, onRename = onRename)
        }
    }
    if (onEndpoint != null && !state.waking && !connected && !store.removingKey && !store.answerQueued && !(pending && attempt.codeSubmitted)) {
        ai.nuphos.android.ui.components.InsetDivider()
        NuphosLinkButton(runtime.local?.customProvider?.let { "${stringResource(R.string.agent_endpoint_custom)}: $it ›" } ?: stringResource(R.string.agent_endpoint_use), onEndpoint, Modifier.fillMaxWidth().testTag("runtime-endpoint"), enabled = !state.busy && !removing)
    }
    if (onRemove != null && !state.waking && !store.removingKey && !pending && !connected) {
        RemoveRuntimeAction(runtime, enabled = !state.busy, removing = removing,
            onRemovingChange = onRemovingChange, onRemove = onRemove, onRemoved = onRemoved)
    }
}

/** Destructive Remove runtime button, confirmation dialog and inline failure state shared by computer runtime sheets. */
@Composable
internal fun RemoveRuntimeAction(
    runtime: AgentRuntime,
    enabled: Boolean,
    removing: Boolean,
    onRemovingChange: (Boolean) -> Unit,
    onRemove: suspend () -> Unit,
    onRemoved: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var confirming by remember(runtime.id) { mutableStateOf(false) }
    var failure by remember(runtime.id) { mutableStateOf<String?>(null) }

    if (removing) NuphosLoading(Modifier.fillMaxWidth())
    NuphosTextButton(
        onClick = { failure = null; confirming = true },
        enabled = enabled && !removing,
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
        modifier = Modifier.fillMaxWidth().testTag("remove-runtime-button"),
    ) { Text(stringResource(R.string.agent_remove_runtime)) }
    failure?.let {
        Text(it.ifBlank { stringResource(R.string.agent_remove_failed) }, color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("remove-runtime-error"))
    }

    if (confirming) {
        val body = RuntimeRemoval.description(runtime)
        if (body != null) ai.nuphos.android.ui.components.NuphosAlertDialog(
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.agent_remove_named, runtime.label)) },
            text = { Text(stringResource(body.resId, *body.args.toTypedArray())) },
            confirmButton = {
                NuphosTextButton(
                    enabled = !removing,
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    modifier = Modifier.testTag("remove-runtime-confirm"),
                    onClick = {
                        confirming = false
                        onRemovingChange(true)
                        failure = null
                        scope.launch {
                            try {
                                onRemove()
                                onRemovingChange(false)
                                onRemoved()
                            } catch (e: CancellationException) {
                                onRemovingChange(false)
                                throw e
                            } catch (e: Exception) {
                                onRemovingChange(false)
                                failure = (e as? RuntimeHttpFailure)?.serverMessage?.takeIf { it.isNotBlank() } ?: ""
                            }
                        }
                    },
                ) { Text(stringResource(R.string.agent_remove_runtime)) }
            },
            dismissButton = { NuphosTextButton(onClick = { confirming = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun SignInSteps(store: RuntimeSetupStore, attempt: RuntimeLogin, name: String, vendor: String, code: String, onCode: (String) -> Unit,
    browserError: Boolean, onOpen: (String, String) -> Unit) {
    val busy = store.state.busy
    val step = attempt.step
    fun submit() { val answer = code; onCode(""); store.submitCode(answer) }
    when {
        attempt.state == "starting" -> SignInProgress(stringResource(R.string.agent_signin_preparing))
        attempt.codeSubmitted -> SignInProgress(stringResource(R.string.agent_continuing_sign_in))
        step?.kind == "choose" -> {
            step.message?.let { Text(it, style = MaterialTheme.typography.titleSmall) }
            SignInOptions(step.options, !busy) { onCode(""); store.submitCode(it) }
        }
        step?.kind == "input" -> {
            step.message?.let { Text(it, style = MaterialTheme.typography.titleSmall) }
            // The heading above already names the answer; the placeholder alone hints its format.
            SignInAnswer(attempt, step, code, onCode, null, !busy)
            if (step.secret == true) Text(stringResource(R.string.agent_signin_secret_footer),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            NuphosFilledButton(onClick = ::submit, enabled = !busy && validRuntimeAnswer(attempt, code), modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.agent_continue)) }
        }
        step != null -> {
            step.instructions?.takeIf { it.isNotEmpty() }?.let { Text(it, style = MaterialTheme.typography.bodyMedium) }
            attempt.browserUrl?.let { url ->
                NuphosFilledButton(onClick = { onOpen(attempt.attemptId, url) }, modifier = Modifier.fillMaxWidth()) {
                    Text(Uri.parse(url).host?.let { stringResource(R.string.agent_signin_open_host, it) } ?: stringResource(R.string.agent_signin_open_page))
                }
            }
            if (browserError) Text(stringResource(R.string.agent_browser_error), color = MaterialTheme.colorScheme.error)
            if (step.paste != null) {
                val address = step.paste == "address" && ai.nuphos.android.data.runtimeAsksForAddress(step.url ?: attempt.browserUrl)
                SignInAnswer(attempt, step, code, onCode, stringResource(if (address) R.string.agent_redirect_address else R.string.agent_authorization_code), !busy)
                Text(stringResource(if (address) R.string.agent_signin_paste_address else R.string.agent_signin_paste_code),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                NuphosFilledButton(onClick = ::submit, enabled = !busy && validRuntimeAnswer(attempt, code), modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.agent_continue)) }
            } else SignInProgress(stringResource(R.string.agent_signin_waiting_approval))
        }
        else -> {
            // Device sign-in: the code comes first, since the page asks for it.
            attempt.userCode?.let { userCode ->
                val context = LocalContext.current
                var copied by remember(userCode) { mutableStateOf(false) }
                Text(stringResource(R.string.agent_signin_verification_code), style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(userCode, Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall.copy(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold))
                    NuphosTonalButton(onClick = {
                        (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(name, userCode))
                        copied = true
                    }) {
                        Icon(if (copied) Icons.Outlined.Check else Icons.Outlined.ContentCopy, null, Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(stringResource(if (copied) R.string.agent_signin_copied else R.string.agent_signin_copy))
                    }
                }
                Text(stringResource(R.string.agent_signin_steps, vendor),
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            attempt.browserUrl?.let { url ->
                NuphosFilledButton(onClick = { onOpen(attempt.attemptId, url) }, modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.agent_signin_open_page)) }
            }
            if (browserError) Text(stringResource(R.string.agent_browser_error), color = MaterialTheme.colorScheme.error)
            if (attempt.authorizationUrl != null) {
                SignInAnswer(attempt, null, code, onCode, stringResource(R.string.agent_authorization_code), !busy)
                Text(stringResource(R.string.agent_signin_paste_code), style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                NuphosFilledButton(onClick = ::submit, enabled = !busy && validRuntimeAnswer(attempt, code), modifier = Modifier.fillMaxWidth()) { Text(stringResource(R.string.agent_continue)) }
            } else SignInProgress(stringResource(R.string.agent_signin_waiting_for, name))
        }
    }
}

@Composable
private fun SignInAnswer(attempt: RuntimeLogin, step: RuntimeLoginStep?, code: String, onCode: (String) -> Unit, label: String?, enabled: Boolean) {
    // A sign-in code is never a saved credential. Opting out of autofill keeps password managers
    // from opening their overlay on focus, which takes focus and hides the keyboard.
    NuphosFormField(code, onCode, Modifier.fillMaxWidth().semantics { contentDataType = ContentDataType.None },
        label = label?.let { { Text(it) } },
        placeholder = { step?.placeholder?.let { Text(it) } }, singleLine = true,
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, capitalization = KeyboardCapitalization.None,
            keyboardType = if (step?.secret == true) KeyboardType.Password else KeyboardType.Text),
        visualTransformation = if (step?.secret == false) VisualTransformation.None else PasswordVisualTransformation(), enabled = enabled)
}

@Composable
private fun SignInProgress(text: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        NuphosSpinner(Modifier.size(18.dp))
        Spacer(Modifier.width(10.dp))
        Text(text, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** The company whose account signs in, as iOS names it. */
private fun signInVendor(provider: String) = when (provider) {
    "claude-code" -> "Anthropic"; "codex" -> "OpenAI"; "grok" -> "xAI"; "antigravity" -> "Google"
    "opencode" -> "OpenCode"; "hermes" -> "Nous Research"; "dsh" -> "DeepSeek"
    else -> inventoryProviderName(provider)
}

/** OpenCode and Hermes Agent sign in to whichever model provider you pick. */
@Composable
private fun signInAccount(provider: String) =
    if (provider in setOf("opencode", "hermes")) stringResource(R.string.agent_signin_model_provider) else signInVendor(provider)

@Composable
private fun UseApiKey(onClick: () -> Unit) =
    NuphosLinkButton(stringResource(R.string.agent_key_use), onClick, Modifier.fillMaxWidth().testTag("runtime-use-key"))

/** Signs Claude Code or Codex in with an API key. A refused key says why under the field, and another can follow. */
@Composable
private fun ApiKeySignIn(store: RuntimeSetupStore, provider: String, attempt: RuntimeLogin?, account: String, onAccount: () -> Unit) {
    var key by remember(provider) { mutableStateOf("") }
    val claude = provider == "claude-code"
    val sent = attempt?.pending == true && attempt.codeSubmitted
    // Reading it failed, so nothing follows on its own and it cannot be cancelled: only another read goes on.
    if (sent && !store.state.busy && !store.state.loginReconciled) {
        NuphosFilledButton(onClick = store::retryLogin, modifier = Modifier.fillMaxWidth().testTag("runtime-key-retry")) { Text(stringResource(R.string.try_again)) }
        return
    }
    if (sent || store.answerQueued) {
        var slow by remember { mutableStateOf(false) }
        LaunchedEffect(sent) { if (sent) { kotlinx.coroutines.delay(60_000); slow = true } }
        SignInProgress(stringResource(R.string.agent_continuing_sign_in))
        if (slow) Text(stringResource(R.string.agent_key_not_taken), color = MaterialTheme.colorScheme.error)
        NuphosTextButton(onClick = store::cancelLogin, enabled = !store.state.busy, modifier = Modifier.fillMaxWidth().testTag("runtime-key-cancel")) { Text(stringResource(R.string.cancel)) }
        return
    }
    val malformed = key.isNotBlank() && !validApiKey(key, provider)
    val refused = attempt?.takeIf { it.state == "failed" }?.let { it.error ?: stringResource(R.string.agent_signin_not_finished) }?.takeIf { key.isEmpty() }
    SetupField(key, { key = it }, if (claude) R.string.agent_key_anthropic else R.string.agent_key_openai, refused, "runtime-key",
        placeholder = if (claude) "sk-ant-••••" else "sk-••••", isError = refused != null, secret = true)
    Text(stringResource(R.string.agent_key_footer), style = IosText.footnote, color = LocalMuted.current)
    val uri = androidx.compose.ui.platform.LocalUriHandler.current
    NuphosLinkButton(stringResource(if (claude) R.string.agent_key_get_anthropic else R.string.agent_key_get_openai), {
        runCatching { uri.openUri(if (claude) "https://platform.claude.com/settings/keys" else "https://platform.openai.com/api-keys") }
    }, Modifier.fillMaxWidth())
    NuphosLinkButton(stringResource(R.string.agent_key_use_account, if (claude) "Claude" else "ChatGPT"), onAccount, Modifier.fillMaxWidth())
    NuphosFilledButton(onClick = { val entered = key; key = ""; store.signInWithKey(entered) }, enabled = !store.state.busy && !store.state.attemptMismatch && key.isNotBlank() && !malformed,
        modifier = Modifier.fillMaxWidth().testTag("runtime-key-sign-in")) { Text(stringResource(R.string.agent_sign_in)) }
}

/** The name the runtime shows under on its computer; it works while the computer is offline too. */
@Composable
private fun RenameRuntime(runtime: AgentRuntime, enabled: Boolean, onRename: suspend (String) -> Unit) {
    val current = runtime.local?.agentLabel.orEmpty()
    val scope = rememberCoroutineScope()
    var name by remember(runtime.id, current) { mutableStateOf(current) }
    var saving by remember(runtime.id) { mutableStateOf(false) }
    var failure by remember(runtime.id) { mutableStateOf<String?>(null) }
    val requestFailed = stringResource(R.string.new_runtime_request_failed)
    NuphosFormField(name, { if (it.length <= 100) { name = it; failure = null } }, Modifier.fillMaxWidth().testTag("runtime-name"), enabled = enabled && !saving,
        label = { Text(stringResource(R.string.new_runtime_name)) }, placeholder = { Text(inventoryProviderName(runtime.provider)) },
        supportingText = { Text(failure ?: stringResource(R.string.agent_rename_help)) }, isError = failure != null, errorMessage = failure.orEmpty(), singleLine = true)
    NuphosFilledButton(onClick = {
        saving = true
        scope.launch {
            try { onRename(name.trim()) }
            catch (e: Exception) { if (e is CancellationException) throw e; failure = (e as? RuntimeHttpFailure)?.serverMessage ?: requestFailed }
            finally { saving = false }
        }
    }, enabled = enabled && !saving && name.trim() != current, modifier = Modifier.fillMaxWidth().testTag("runtime-name-save")) { Text(stringResource(R.string.agent_rename_save)) }
}

/** A sign-in's choices as one list, searchable once it is long (OpenCode's model providers). */
@Composable
private fun SignInOptions(options: List<RuntimeLoginOption>, enabled: Boolean, onPick: (String) -> Unit) {
    var query by remember(options) { mutableStateOf("") }
    if (options.size > 8) NuphosFormField(query, { query = it }, Modifier.fillMaxWidth().testTag("runtime-option-search"),
        placeholder = { Text(stringResource(R.string.agent_signin_search)) }, singleLine = true)
    val shown = options.filter { it.label.contains(query.trim(), ignoreCase = true) }
    if (shown.isNotEmpty()) ai.nuphos.android.ui.components.InsetSection {
        shown.forEachIndexed { index, option ->
            if (index > 0) ai.nuphos.android.ui.components.InsetDivider()
            ai.nuphos.android.ui.components.InsetRow(Modifier.clickable(enabled = enabled, role = Role.Button) { onPick(option.value) }) {
                Text(option.label, Modifier.weight(1f), style = IosText.body)
                option.hint?.let { Text(it, style = IosText.footnote, color = LocalMuted.current) }
            }
        }
    }
}
