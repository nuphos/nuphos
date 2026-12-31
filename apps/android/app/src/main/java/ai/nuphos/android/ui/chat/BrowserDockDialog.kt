package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.SidebarFavorites
import ai.nuphos.android.data.SidebarFavoritesApi
import ai.nuphos.android.model.ConnectorCatalog
import ai.nuphos.android.model.ConnectorInventory
import ai.nuphos.android.ui.connectors.connectorCategoryLabel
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
private data class BrowserDock(
    val tabs: List<BrowserDockTab> = emptyList(),
    val dock: BrowserDock? = null,
    val recent: List<DockRecent> = emptyList(),
)

@Serializable
private data class DockRecent(val href: String, val title: String = "", val url: String? = null)

@Serializable
private data class OpenedDockTab(val id: String)

private enum class DockWorkspaceItem(val page: String, val title: Int, val icon: Int) {
    Browser("browser", R.string.chat_dock_browser, R.drawable.dock_lucide_globe),
    Files("files", R.string.chat_dock_files, R.drawable.dock_lucide_folder),
    LocalTerminal("terminal", R.string.chat_dock_local_terminal, R.drawable.dock_lucide_terminal),
    RuntimeTerminal("terminal", R.string.chat_dock_runtime_terminal, R.drawable.dock_lucide_server),
    Architecture("architecture", R.string.chat_dock_architecture, R.drawable.dock_lucide_network),
    Designs("designs", R.string.chat_dock_designs, R.drawable.dock_lucide_palette),
    Dashboards("dashboards", R.string.chat_dock_dashboards, R.drawable.dock_lucide_chart),
    Monitoring("monitoring", R.string.chat_dock_monitoring, R.drawable.dock_lucide_activity),
    Desktop("desktop", R.string.chat_menu_desktop, R.drawable.dock_lucide_monitor),
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserDockDialog(
    session: ChatSession,
    store: AgentStore,
    onOpenDesktop: () -> Unit,
    onOpenConversation: (String) -> Unit,
    onOpenConnectors: () -> Unit,
    onClose: () -> Unit,
) {
    val auth = LocalAuthSession.current
    val token = auth.token ?: return
    if (!auth.aiAllowed || store.selectedTeam?.id != session.teamId) return

    val scope = rememberCoroutineScope()
    var tabs by remember(session, token) { mutableStateOf<List<BrowserDockTab>>(emptyList()) }
    var favorites by remember(session, token) { mutableStateOf<List<SidebarFavorites.Entry>>(emptyList()) }
    var sources by remember(session, token) { mutableStateOf(ConnectorInventory()) }
    var recent by remember(session, token) { mutableStateOf<List<DockRecent>>(emptyList()) }
    var openedOnMac by remember(session, token) { mutableStateOf<String?>(null) }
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
        val dock = response.dock ?: response
        tabs = dock.tabs.filter { it.kind == "team.browser" }
        recent = dock.recent
    }
    suspend fun runAction(action: suspend () -> Unit) {
        busy = true
        error = false
        openedOnMac = null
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
    LaunchedEffect(session, token) {
        try {
            favorites = SidebarFavoritesApi.read(token, session.teamId).entries
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Favorites are supplemental. The Dock still opens when they cannot be fetched.
        }
    }
    LaunchedEffect(session, token) {
        try {
            sources = ConnectorInventory.decode(ConnectorApi(token).request("GET", session.teamId, "connectors", null, emptyMap()))
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The tab strip and workspace work without the connector inventory.
        }
    }

    val activeTab = selected
    if (activeTab != null) {
        BrowserTabDesktop(session, activeTab, store) {
            selected = null
            scope.launch { runAction { refresh() } }
        }
        return
    }

    val focusManager = LocalFocusManager.current
    val addressFocus = remember { FocusRequester() }
    val query = address.trim()
    val searchAction = remember(query) { dockSearchAction(query) }
    val searchTerms = remember(query) { dockSearchTerms(query) }
    val workspaceLabel = stringResource(R.string.chat_dock_workspace)
    val workspace = DockWorkspaceItem.entries.filter { it != DockWorkspaceItem.Desktop || session.canOpenDesktop }

    fun teamPath(page: String, segment: String? = null, url: HttpUrl? = null): String {
        val target = path.newBuilder().encodedPath("/").addPathSegment("teams")
            .addPathSegment(session.teamId).addPathSegment(page).apply {
                if (segment != null) addPathSegment(segment)
                if (url != null) addQueryParameter("url", url.toString())
            }.build()
        return target.encodedPath + (target.encodedQuery?.let { "?$it" } ?: "")
    }

    fun openAddress(destination: HttpUrl) {
        if (busy) return
        focusManager.clearFocus()
        scope.launch {
            runAction {
                val body = JsonValue.obj("href" to JsonValue.Str(teamPath("browser", url = destination)))
                val tab = Http.json.decodeFromString<OpenedDockTab>(request("POST", body = body)).id
                address = ""
                selected = tab
            }
        }
    }

    fun openOnMac(title: String, field: String, value: String) {
        if (busy) return
        focusManager.clearFocus()
        scope.launch {
            runAction {
                val response = request("POST", body = JsonValue.obj(field to JsonValue.Str(value)))
                val tab = Http.json.decodeFromString<OpenedDockTab>(response).id
                request("POST", tab, focus = true)
                openedOnMac = title
                refresh()
            }
        }
    }

    fun openConnectors() {
        onClose()
        onOpenConnectors()
    }

    fun openDestination(title: String, href: String?, url: String? = null, key: String? = null) {
        val target = href?.takeIf { it.startsWith("/teams/") }?.let(path::resolve)
        val parts = target?.pathSegments
        if (href != null && (parts == null || parts.size < 3 || parts[1] != session.teamId)) return
        val page = parts?.get(2) ?: key?.takeIf { it.startsWith("team.") }?.removePrefix("team.")
        val address = if (page == "browser") target?.queryParameter("url") else null
        val web = (url ?: address)?.toHttpUrlOrNull()
        if (web != null) {
            openAddress(web)
            return
        }
        when {
            page == "desktop" && session.canOpenDesktop -> { onClose(); onOpenDesktop() }
            page == "agent" && parts?.getOrNull(3)?.isNotBlank() == true -> {
                onClose()
                onOpenConversation(target.toString())
            }
            page == "integrations" -> openConnectors()
            page == "browser" && address == null -> addressFocus.requestFocus()
            href != null -> openOnMac(title, "href", href)
            key != null -> openOnMac(title, "page", key)
        }
    }

    @Composable
    fun RecentRow(entry: DockRecent) {
        val title = entry.title.ifBlank { entry.url ?: entry.href }
        val page = path.resolve(entry.href)?.pathSegments?.getOrNull(2)
        val icon = DockWorkspaceItem.entries.firstOrNull { it.page == page }?.icon
            ?: if (entry.url != null) R.drawable.dock_lucide_globe else R.drawable.dock_lucide_monitor
        DockDestinationRow(title, entry.url, icon, !busy) { openDestination(title, entry.href, entry.url) }
    }

    @Composable
    fun WorkspaceRow(item: DockWorkspaceItem, title: String, detail: String? = null) {
        DockDestinationRow(title, detail, item.icon, !busy) {
            when (item) {
                DockWorkspaceItem.Browser -> addressFocus.requestFocus()
                DockWorkspaceItem.Desktop -> { onClose(); onOpenDesktop() }
                DockWorkspaceItem.RuntimeTerminal -> openOnMac(title, "href", teamPath(item.page, "runtime"))
                else -> openOnMac(title, "page", "team.${item.page}")
            }
        }
    }

    val light = MaterialTheme.colorScheme.background.luminance() > 0.5f
    val card = if (light) Color.White else MaterialTheme.colorScheme.surfaceContainerHigh
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = if (light) Color(0xFFF2F0ED) else MaterialTheme.colorScheme.surfaceContainer,
        dragHandle = null,
    ) {
        Column(
            Modifier.fillMaxWidth().fillMaxHeight(0.94f).verticalScroll(rememberScrollState())
                .padding(start = 16.dp, end = 16.dp, bottom = 12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            NuphosSheetHeader(
                title = stringResource(R.string.chat_dock_browser_tabs),
                modifier = Modifier.outsetHorizontally(16.dp),
                actions = { ai.nuphos.android.ui.components.NuphosSheetTextAction(stringResource(R.string.done), ai.nuphos.android.ui.components.rememberAnimatedDismiss(onClose), Modifier.testTag("dock-done"), emphasized = true) },
            )
            if (busy) NuphosLoading(Modifier.fillMaxWidth())
            if (error) {
                NuphosTextButton(enabled = !busy, onClick = { scope.launch { runAction { refresh() } } }) {
                    Text(stringResource(R.string.shell_retry))
                }
            }
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                tabs.forEach { tab ->
                    Surface(shape = RoundedCornerShape(percent = 50), color = card) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Row(
                                Modifier.widthIn(max = 180.dp).clickable(enabled = !busy) {
                                    // Watching a tab should not bring its Dock to the foreground on the Mac.
                                    selected = tab.id
                                }.padding(start = 12.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(painterResource(R.drawable.dock_lucide_globe), null, Modifier.size(16.dp))
                                Text(
                                    tab.title.ifBlank { stringResource(R.string.chat_dock_untitled_tab) },
                                    style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                )
                            }
                            NuphosTapIcon(enabled = !busy, modifier = Modifier.size(28.dp), onClick = { scope.launch { runAction { request("DELETE", tab.id); refresh() } } }) {
                                Icon(painterResource(R.drawable.dock_lucide_x), stringResource(R.string.chat_dock_close_tab), Modifier.size(12.dp))
                            }
                        }
                    }
                }
                Surface(shape = RoundedCornerShape(percent = 50), color = card) {
                    NuphosTapIcon(onClick = { addressFocus.requestFocus() }, modifier = Modifier.size(40.dp)) {
                        Icon(painterResource(R.drawable.dock_lucide_plus), stringResource(R.string.chat_dock_new_tab), Modifier.size(16.dp))
                    }
                }
            }
            androidx.compose.foundation.text.BasicTextField(
                value = address,
                onValueChange = { address = it },
                modifier = Modifier.fillMaxWidth().focusRequester(addressFocus).testTag("dock-web-address"),
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Text, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { searchAction?.let { openAddress(it.url) } }),
                decorationBox = { content ->
                    Box(Modifier.fillMaxWidth().background(card, RoundedCornerShape(percent = 50)).padding(horizontal = 16.dp, vertical = 14.dp)) {
                        if (address.isEmpty()) Text(stringResource(R.string.chat_dock_search_destinations), color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = if (light) 0.62f else 0.78f), style = MaterialTheme.typography.bodyMedium)
                        content()
                    }
                },
            )
            openedOnMac?.let { title ->
                Text(stringResource(R.string.chat_dock_opened_on_mac, title), style = MaterialTheme.typography.bodyMedium)
            }
            if (searchAction != null) {
                Surface(shape = RoundedCornerShape(16.dp), color = card) {
                    Column {
                        val actionLabel = if (searchAction.isAddress) {
                            stringResource(R.string.chat_dock_open_address, searchAction.url.toString())
                        } else {
                            stringResource(R.string.chat_dock_search_for, query)
                        }
                        DockDestinationRow(actionLabel, null, R.drawable.dock_lucide_globe, !busy) {
                            openAddress(searchAction.url)
                        }
                        recent.filter { matchesDockSearch(searchTerms, "${it.title} ${it.url.orEmpty()}") }
                            .forEach { RecentRow(it) }
                        workspace.forEach { item ->
                            val title = stringResource(item.title)
                            if (matchesDockSearch(searchTerms, title)) WorkspaceRow(item, title, workspaceLabel)
                        }
                    }
                }
            } else {
                if (recent.isNotEmpty()) {
                    DockSection(stringResource(R.string.chat_dock_recent), card) {
                        recent.take(6).forEach { RecentRow(it) }
                    }
                }
                if (favorites.isNotEmpty()) {
                    DockSection(stringResource(R.string.chat_dock_favorites), card) {
                        favorites.forEach { entry ->
                            val href = entry.href ?: entry.sessionId?.let { teamPath("agent", it) }
                            val page = href?.let(path::resolve)?.pathSegments?.getOrNull(2) ?: entry.key?.removePrefix("team.")
                            val icon = DockWorkspaceItem.entries.firstOrNull { it.page == page }?.icon
                                ?: R.drawable.dock_lucide_star
                            DockDestinationRow(entry.label, null, icon, !busy) {
                                openDestination(entry.label, href, key = entry.key)
                            }
                        }
                    }
                }
                DockSection(workspaceLabel, card) {
                    workspace.forEach { item -> WorkspaceRow(item, stringResource(item.title)) }
                }
                val bindingsByProvider = sources.rows.groupBy { it.provider }
                ConnectorCatalog.categoryOrder.forEach { category ->
                    val providers = ConnectorCatalog.all.filter { it.category == category && it.key in bindingsByProvider }
                    if (providers.isNotEmpty()) {
                        DockSection(stringResource(connectorCategoryLabel(category)), card) {
                            providers.forEach { provider ->
                                bindingsByProvider.getValue(provider.key).forEach { binding ->
                                    DockDestinationRow(binding.label, provider.title, R.drawable.dock_lucide_link, !busy, ::openConnectors)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun DockSection(title: String, card: Color, content: @Composable ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, Modifier.padding(start = 12.dp), style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Surface(shape = RoundedCornerShape(16.dp), color = card) {
            Column(content = content)
        }
    }
}

@Composable
private fun DockDestinationRow(title: String, detail: String?, icon: Int, enabled: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(painterResource(icon), null, Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (detail != null) {
                Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
