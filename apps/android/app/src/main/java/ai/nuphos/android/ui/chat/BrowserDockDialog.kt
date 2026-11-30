package ai.nuphos.android.ui.chat

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.desktop.BrowserTabDesktop
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAuthSession
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

@Serializable
private data class BrowserDockTab(val id: String, val title: String = "", val url: String? = null, val kind: String = "team.browser")

@Serializable
private data class BrowserDock(val tabs: List<BrowserDockTab> = emptyList(), val dock: BrowserDock? = null)

@Composable
internal fun BrowserDockDialog(session: ChatSession, store: AgentStore, onClose: () -> Unit) {
    val auth = LocalAuthSession.current
    val token = auth.token ?: return
    if (!auth.aiAllowed || store.selectedTeam?.id != session.teamId) return

    val scope = rememberCoroutineScope()
    var tabs by remember(session, token) { mutableStateOf<List<BrowserDockTab>>(emptyList()) }
    var selected by remember(session, token) { mutableStateOf<String?>(null) }
    var address by remember(session, token) { mutableStateOf("") }
    var busy by remember(session, token) { mutableStateOf(true) }
    var error by remember(session, token) { mutableStateOf(false) }

    val path = remember(session) {
        HttpUrl.Builder().scheme("https").host("nuphos.ai").addPathSegment("teams")
            .addPathSegment(session.teamId).addPathSegment("browser-tabs")
            .addPathSegment(session.sessionId).build()
    }
    suspend fun request(method: String, tab: String? = null, focus: Boolean = false, body: JsonValue? = null): String {
        val target = path.newBuilder().apply {
            if (tab != null) addPathSegment(tab)
            if (focus) addPathSegment("focus")
        }.build()
        return AgentChatApi.send(method, target.encodedPath.trimStart('/'), token, body = body, encodedPath = true)
    }
    suspend fun refresh() {
        val response = Http.json.decodeFromString<BrowserDock>(request("GET"))
        tabs = (response.dock ?: response).tabs.filter { it.kind == "team.browser" }
    }
    suspend fun runAction(action: suspend () -> Unit) {
        busy = true
        error = false
        try {
            action()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            error = true
        } finally {
            busy = false
        }
    }
    LaunchedEffect(session, token) { runAction { refresh() } }

    val activeTab = selected
    if (activeTab != null) {
        BrowserTabDesktop(session, activeTab, store) { selected = null }
        return
    }

    val url = address.trim().toHttpUrlOrNull()
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.chat_dock_browser_tabs)) },
        text = {
            Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                if (error) TextButton(enabled = !busy, onClick = { scope.launch { runAction { refresh() } } }) { Text(stringResource(R.string.shell_retry)) }

                tabs.forEach { tab ->
                    Row(Modifier.fillMaxWidth()) {
                        TextButton(onClick = { scope.launch { runAction { request("POST", tab.id, focus = true); selected = tab.id } } },
                            enabled = !busy, modifier = Modifier.weight(1f)) { Text(tab.title.ifBlank { tab.url ?: tab.id }) }
                        TextButton(onClick = { scope.launch { runAction { request("DELETE", tab.id); refresh() } } },
                            enabled = !busy) { Icon(painterResource(R.drawable.dock_lucide_x),stringResource(R.string.chat_dock_close_tab)) }
                    }
                }
                OutlinedTextField(value = address, onValueChange = { address = it }, singleLine = true,
                    label = { Text(stringResource(R.string.chat_dock_web_address)) })
                TextButton(enabled = !busy && url != null, onClick = {
                    val href = path.newBuilder().encodedPath("/").addPathSegment("teams").addPathSegment(session.teamId)
                        .addPathSegment("browser").addQueryParameter("url", requireNotNull(url).toString()).build()
                    scope.launch {
                        runAction {
                            request("POST", body = JsonValue.Obj(mapOf("href" to JsonValue.Str(href.encodedPath + "?" + href.encodedQuery))))
                            address = ""
                            refresh()
                        }
                    }
                }) { Icon(painterResource(R.drawable.dock_lucide_plus),stringResource(R.string.chat_dock_open_tab)) }
            }
        },
        confirmButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.shell_close)) } },
    )
}
