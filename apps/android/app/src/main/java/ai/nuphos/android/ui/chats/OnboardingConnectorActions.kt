package ai.nuphos.android.ui.chats

import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.OnboardingBotChat
import ai.nuphos.android.data.OnboardingLanguage
import ai.nuphos.android.model.ComposerSubmission
import ai.nuphos.android.model.ConnectorCatalog
import ai.nuphos.android.model.ConnectorProvider
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.OnboardingConnectors
import ai.nuphos.android.model.Words
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ConnectorsStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The first Bot's chat offers its picked connectors as buttons, as iOS `OnboardingConnectorActions`:
 * Connect runs the same team sign-in as Connectors, then gives the Bot's own session the credential;
 * Try then asks the Bot for a small read-only task with it.
 */
@Composable
internal fun OnboardingConnectorActions(
    target: OnboardingBotChat,
    store: AgentStore,
    connectors: ConnectorsStore,
    token: String,
    send: (ComposerSubmission) -> Unit,
) {
    val context = LocalContext.current
    val resources = LocalResources.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val scope = rememberCoroutineScope()
    val language = OnboardingLanguage.code(LocalConfiguration.current.locales[0])
    var active by remember { mutableStateOf<String?>(null) }
    var choices by remember { mutableStateOf<List<CredentialCatalog.Item>>(emptyList()) }
    var choosing by remember { mutableStateOf<ConnectorProvider?>(null) }
    var connected by remember { mutableStateOf(setOf<String>()) }
    var tried by remember { mutableStateOf(setOf<String>()) }
    var failure by remember { mutableStateOf<String?>(null) }

    suspend fun available(connector: ConnectorProvider): List<CredentialCatalog.Item> {
        store.loadCredentialOptions(force = true)
        return store.credentialCatalog?.answering(listOf(connector.key))?.allItems?.filter {
            !it.unavailable && it.provider.selectionKey == CredentialCatalog.CONNECT_KEYS[connector.key]
        } ?: emptyList()
    }

    /**
     * The team sign-in, as iOS `ConnectorsStore.connect`: true once the provider's account is saved.
     * It finishes in the browser, whose return [ConnectorsStore.handleCallback] takes; closed without
     * finishing, it is cancelled once the app is back.
     */
    suspend fun signIn(connector: ConnectorProvider): Boolean {
        openConnectorSignIn(connectors, connector) { url ->
            CustomTabsIntent.Builder().setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().launchUrl(context, url.toUri())
        }?.let { failure = it; return false }
        // Away in the browser, then back.
        lifecycle.currentStateFlow.first { !it.isAtLeast(Lifecycle.State.RESUMED) }
        lifecycle.currentStateFlow.first { it.isAtLeast(Lifecycle.State.RESUMED) }
        val settled = withTimeoutOrNull(1500) { snapshotFlow { connectors.pending == null && !connectors.busy }.first { it } }
        if (settled == null) {
            connectors.cancel()
            return false
        }
        return connectors.notice == Words(R.string.storetext_connectors_saved)
    }

    suspend fun grant(item: CredentialCatalog.Item, connector: ConnectorProvider) {
        try {
            val detail = NuphosApi.conversationDetail(token, target.teamId, target.botId, tail = 1, runtimeState = false)
            val selection = CredentialSelection(detail.credentialAccess ?: JsonValue.Obj(emptyMap()))
            if (!selection.contains(item)) {
                AgentChatApi.updateCredentials(token, target.teamId, target.botId, selection.toggle(item).json)
            }
            connected = connected + connector.key
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failure = e.message ?: e.toString()
        } finally {
            active = null
        }
    }

    suspend fun connect(connector: ConnectorProvider) {
        if (active != null) return
        active = connector.key
        var items = available(connector)
        if (items.isEmpty()) {
            store.credentialCatalogError?.let { failure = it; active = null; return }
            if (!signIn(connector)) {
                // A sign-in closed without finishing says nothing, as iOS.
                if (failure == null) failure = connectors.actionError
                active = null
                return
            }
            items = available(connector)
        }
        when (items.size) {
            0 -> { failure = store.credentialCatalogError ?: Words(R.string.onboarding_connector_no_credentials); active = null }
            1 -> grant(items[0], connector)
            else -> { choices = items; active = null; choosing = connector }
        }
    }

    // Each tour tool's own small read-only task in the chat's language, as iOS `tryPrompt`. A Bot made
    // before the tour narrowed its tools may still hold another connector, which gets a general ask.
    fun tryConnector(connector: ConnectorProvider) {
        val english = OnboardingLanguage.englishName(language)
        val tool = OnboardingConnectors.tool(connector.key)
        val prompt = if (tool != null) resources.getString(tool.tryPrompt) else {
            if (language == "zh-Hant") "${connector.title} 已連接。請示範一個唯讀的小任務，用繁體中文說明結果。"
            else "${connector.title} is connected. Please show me one small read-only task I can try and reply in $english."
        }
        tried = tried + connector.key
        send(ComposerSubmission(prompt))
    }

    Row(
        Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).horizontalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 4.dp).testTag("onboarding.connectors"),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (connector in target.connectorKeys.mapNotNull(ConnectorCatalog::named)) {
            if (connector.key in connected) {
                if (connector.key !in tried) OutlinedButton(onClick = { tryConnector(connector) }, contentPadding = PaddingValues(horizontal = 14.dp)) {
                    Text(stringResource(R.string.onboarding_connector_try, connector.title))
                }
            } else {
                OutlinedButton(
                    onClick = { scope.launch { connect(connector) } },
                    enabled = active == null && choosing == null,
                    contentPadding = PaddingValues(horizontal = 14.dp),
                    modifier = Modifier.testTag("onboarding.connect.${connector.key}"),
                ) {
                    if (active == connector.key) CircularProgressIndicator(strokeWidth = 2.dp, modifier = Modifier.size(16.dp))
                    else Text(stringResource(R.string.onboarding_connector_connect, connector.title))
                }
            }
        }
    }

    choosing?.let { connector ->
        AlertDialog(
            onDismissRequest = { choosing = null },
            title = { Text(stringResource(R.string.onboarding_connector_choose)) },
            text = {
                androidx.compose.foundation.layout.Column {
                    for (item in choices) TextButton(onClick = {
                        choosing = null
                        if (active == null) { active = connector.key; scope.launch { grant(item, connector) } }
                    }) { Text(item.label) }
                }
            },
            confirmButton = {},
            dismissButton = { TextButton(onClick = { choosing = null }) { Text(stringResource(R.string.onboarding_connector_cancel)) } },
        )
    }

    failure?.let { message ->
        AlertDialog(
            onDismissRequest = { failure = null },
            title = { Text(stringResource(R.string.onboarding_connector_failed)) },
            text = { Text(message) },
            confirmButton = { TextButton(onClick = { failure = null }) { Text(stringResource(R.string.onboarding_connector_ok)) } },
        )
    }
}

/**
 * Starts the team sign-in and opens it with [open]: null once the browser is open, otherwise the
 * message to show. As Connectors' add, a browser that cannot open cancels the pending sign-in.
 */
internal suspend fun openConnectorSignIn(connectors: ConnectorsStore, connector: ConnectorProvider, open: (String) -> Unit): String? {
    val url = connectors.start(connector) ?: return connectors.actionError ?: Words(R.string.storetext_connectors_start_failed)
    return try {
        open(url)
        null
    } catch (e: Exception) {
        val message = Words(R.string.connectors_browser_failed)
        connectors.cancel(message)
        message
    }
}
