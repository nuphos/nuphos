package ai.nuphos.android.ui.agent

import ai.nuphos.android.R
import ai.nuphos.android.data.*
import ai.nuphos.android.ui.components.*
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.autofill.ContentDataType
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDataType
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Points a runtime at its owner's gateway, a compatible API or an Azure OpenAI resource, as Desktop's CustomProviderFields does.
 * [onComputer] runs each request; the key stays in this composition's memory.
 */
@Composable
internal fun CustomEndpointForm(runtime: AgentRuntime, api: RuntimeComputerTransport, deviceId: String, agent: String,
    onBusy: (Boolean) -> Unit, onSaved: () -> Unit, onRemoved: () -> Unit, onComputer: suspend (suspend () -> Unit) -> Unit) {
    val scope = rememberCoroutineScope()
    var draft by remember { mutableStateOf(CustomProviderDraft(runtime.provider)) }
    var saved by remember { mutableStateOf<CustomProvider?>(null) }
    var loaded by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var check by remember { mutableStateOf<CustomProviderCheck?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var removing by remember { mutableStateOf(false) }
    val computer = runtime.local?.deviceLabel ?: "Computer"
    val requestFailed = stringResource(R.string.new_runtime_request_failed)
    /** Only a [saving] request keeps the sheet open; reading and testing can be left. */
    fun run(saving: Boolean = false, change: suspend () -> Unit) {
        if (busy) return
        busy = true; error = null; onBusy(saving)
        scope.launch {
            try { onComputer(change) }
            catch (e: Exception) {
                if (e is CancellationException) throw e
                error = (e as? RuntimeHttpFailure)?.serverMessage ?: requestFailed
            } finally { busy = false; onBusy(false) }
        }
    }
    fun load() = run {
        saved = api.customProvider(deviceId, agent)
        saved?.let { draft = CustomProviderDraft(runtime.provider, it) }
        loaded = true
    }
    fun edit(next: CustomProviderDraft) { draft = next; check = null; error = null }
    LaunchedEffect(Unit) { load() }
    DisposableEffect(Unit) { onDispose { onBusy(false) } }

    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
        RuntimeMark(runtime.provider, 64.dp)
        Text(stringResource(R.string.agent_endpoint_title, inventoryProviderName(runtime.provider)), style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
        Text(stringResource(if (draft.azure) R.string.agent_endpoint_azure_body else R.string.agent_endpoint_body),
            style = IosText.subheadline, color = LocalMuted.current, textAlign = TextAlign.Center)
    }
    if (!loaded) {
        if (busy) NuphosLoading(Modifier.fillMaxWidth())
        error?.let {
            Text(it, color = IosColor.destructive)
            NuphosSecondaryButton(stringResource(R.string.try_again), onClick = ::load, modifier = Modifier.fillMaxWidth())
        }
        return
    }
    if (draft.offersAzure) {
        var choosing by remember { mutableStateOf(false) }
        val kinds = listOf(false to R.string.agent_endpoint_compatible, true to R.string.agent_endpoint_azure)
        Box {
            InsetSection {
                InsetRow(Modifier.clickable(enabled = !busy, role = Role.DropdownList) { choosing = true }.testTag("endpoint-type")) {
                    Text(stringResource(R.string.agent_endpoint_type), Modifier.weight(1f), style = IosText.body)
                    Text(stringResource(kinds.first { it.first == draft.azure }.second), style = IosText.body, color = LocalMuted.current)
                    androidx.compose.material3.Icon(androidx.compose.ui.res.painterResource(R.drawable.share_lucide_chevrons_up_down), contentDescription = null,
                        tint = LocalMuted.current, modifier = Modifier.size(16.dp))
                }
            }
            NuphosMenu(choosing, { choosing = false }) {
                kinds.forEach { (azure, label) ->
                    NuphosMenuItem(stringResource(label), { choosing = false; if (azure != draft.azure) edit(draft.copy(azure = azure)) }, selected = azure == draft.azure)
                }
            }
        }
    }
    if (draft.azure) SetupField(draft.resource, { edit(draft.copy(resource = it)) }, R.string.agent_endpoint_resource,
        stringResource(if (draft.resourceInvalid) R.string.agent_endpoint_resource_invalid else R.string.agent_endpoint_resource_help),
        "endpoint-resource", placeholder = "acme-openai", isError = draft.resourceInvalid, enabled = !busy)
    else SetupField(draft.baseUrl, { edit(draft.copy(baseUrl = it)) }, R.string.agent_endpoint_url,
        stringResource(if (draft.urlInvalid) R.string.agent_endpoint_url_invalid else R.string.agent_endpoint_url_help),
        "endpoint-url", placeholder = "https://", isError = draft.urlInvalid, enabled = !busy, keyboard = KeyboardType.Uri)
    val kept = draft.keepsKey
    SetupField(if (kept) "" else draft.apiKey, { edit(draft.copy(apiKey = it)) }, R.string.agent_endpoint_key,
        if (draft.provider == "opencode" && !draft.azure) stringResource(R.string.agent_endpoint_key_optional) else null,
        "endpoint-key", placeholder = if (kept) stringResource(R.string.agent_endpoint_key_saved) else null,
        enabled = !busy && !kept, secret = true,
        trailing = if (kept) ({ NuphosTextButton({ edit(draft.copy(savedAt = null)) }, enabled = !busy) { Text(stringResource(R.string.agent_endpoint_key_replace)) } }) else null)
    SetupField(draft.models, { edit(draft.copy(models = it)) }, if (draft.azure) R.string.agent_endpoint_deployments else R.string.agent_endpoint_models,
        stringResource(when {
            draft.azure -> R.string.agent_endpoint_deployments_help
            draft.modelsRequired -> R.string.agent_endpoint_models_required
            else -> R.string.agent_endpoint_models_optional
        }), "endpoint-models", enabled = !busy, lines = 2)
    InsetSection {
        InsetRow(Modifier.clickable(enabled = !busy && draft.ready, role = Role.Button) {
            check = null
            run { check = api.checkCustomProvider(deviceId, agent, draft) }
        }.testTag("endpoint-check")) {
            Text(stringResource(R.string.agent_endpoint_test), Modifier.weight(1f), style = IosText.body,
                color = if (!busy && draft.ready) IosColor.link else LocalMuted.current)
            Text(stringResource(R.string.agent_endpoint_test_note), style = IosText.footnote, color = LocalMuted.current)
        }
    }
    check?.let { EndpointCheck(it, draft, runtime.label) }
    error?.let { Text(it, color = IosColor.destructive, modifier = Modifier.testTag("endpoint-error")) }
    if (busy) NuphosLoading(Modifier.fillMaxWidth())
    if (saved != null) Text(stringResource(R.string.agent_endpoint_restarts, runtime.label), style = IosText.footnote, color = LocalMuted.current)
    Text(stringResource(R.string.agent_endpoint_footer, computer), style = IosText.footnote, color = LocalMuted.current)
    // Codex speaks only the Responses API and follows no redirect, so an endpoint that failed there cannot run it.
    val refused = runtime.provider == "codex" && check?.failure in setOf(CustomProviderCheck.Failure.Api, CustomProviderCheck.Failure.Redirect)
    NuphosFilledButton(onClick = { run(saving = true) { api.saveCustomProvider(deviceId, agent, draft); onSaved() } }, enabled = !busy && draft.ready && !refused,
        modifier = Modifier.fillMaxWidth().testTag("endpoint-save")) { Text(stringResource(R.string.agent_save)) }
    if (saved != null) NuphosTextButton(onClick = { removing = true }, enabled = !busy,
        colors = androidx.compose.material3.ButtonDefaults.textButtonColors(contentColor = IosColor.destructive),
        modifier = Modifier.fillMaxWidth().testTag("endpoint-remove")) { Text(stringResource(R.string.agent_endpoint_remove)) }
    if (removing) NuphosAlert(title = stringResource(R.string.agent_endpoint_remove_title), message = stringResource(R.string.agent_endpoint_remove_body, computer, runtime.label),
        confirmText = stringResource(R.string.agent_endpoint_remove), dismissText = stringResource(R.string.cancel),
        onConfirm = { removing = false; run(saving = true) { api.removeCustomProvider(deviceId, agent); onRemoved() } }, onDismiss = { removing = false }, destructive = true)
}

/** What a test found, one line per thing it checked. */
@Composable
private fun EndpointCheck(check: CustomProviderCheck, draft: CustomProviderDraft, name: String) {
    val lines = buildList {
        add(if (check.reached) true to stringResource(R.string.agent_endpoint_reached, check.host, check.ms) else false to stringResource(R.string.agent_endpoint_unreached, check.host, name))
        if (check.reached) when (check.failure) {
            CustomProviderCheck.Failure.Key -> add(false to stringResource(R.string.agent_endpoint_key_refused))
            CustomProviderCheck.Failure.Redirect, CustomProviderCheck.Failure.Api -> add(false to stringResource(when {
                draft.azure -> R.string.agent_endpoint_no_azure
                check.failure == CustomProviderCheck.Failure.Redirect -> R.string.agent_endpoint_redirects
                draft.provider == "codex" -> R.string.agent_endpoint_no_responses
                else -> R.string.agent_endpoint_no_api
            }))
            null -> {
                add(true to stringResource(R.string.agent_endpoint_key_accepted))
                if (check.total != null && check.answered != null && check.total > 0)
                    add((check.answered == check.total) to stringResource(R.string.agent_endpoint_models_answered, check.answered, check.total))
            }
        }
    }
    InsetSection {
        Column(Modifier.fillMaxWidth().padding(16.dp).testTag("endpoint-result"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            lines.forEach { (ok, text) -> Text((if (ok) "✓ " else "✕ ") + text, style = IosText.subheadline, color = if (ok) IosColor.success else IosColor.destructive) }
        }
    }
}

/** A labelled monospace field of the runtime forms. Nothing typed here is offered to autofill or corrected. */
@Composable
internal fun SetupField(value: String, onValue: (String) -> Unit, label: Int, help: String?, tag: String, placeholder: String? = null,
    isError: Boolean = false, enabled: Boolean = true, lines: Int = 1, secret: Boolean = false, keyboard: KeyboardType = KeyboardType.Text,
    transformation: VisualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None, trailing: (@Composable () -> Unit)? = null) {
    NuphosFormField(value, onValue, Modifier.fillMaxWidth().testTag(tag).semantics { contentDataType = ContentDataType.None }, enabled = enabled,
        label = { Text(stringResource(label)) }, placeholder = placeholder?.let { { Text(it, fontFamily = FontFamily.Monospace) } }, trailingIcon = trailing,
        supportingText = help?.let { { Text(it) } }, isError = isError, errorMessage = if (isError) help.orEmpty() else "",
        singleLine = lines == 1, minLines = lines, textStyle = IosText.body.copy(fontFamily = FontFamily.Monospace), visualTransformation = transformation,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false, keyboardType = if (secret) KeyboardType.Password else keyboard))
}

/** Hides what follows the first `=` of each line, so a secret never shows while its name does. */
internal val EnvironmentMask = VisualTransformation { text ->
    var value = false
    TransformedText(androidx.compose.ui.text.AnnotatedString(text.text.map { char ->
        when { char == '\n' -> { value = false; char }; value -> '•'; else -> char.also { if (it == '=') value = true } }
    }.joinToString("")), OffsetMapping.Identity)
}
