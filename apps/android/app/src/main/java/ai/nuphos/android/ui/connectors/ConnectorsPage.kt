package ai.nuphos.android.ui.connectors

import ai.nuphos.android.ui.components.NuphosChip
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.ui.components.NuphosPullBox
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.NuphosFilledButton
import ai.nuphos.android.ui.components.NuphosFormField
import ai.nuphos.android.ui.components.nuphosSheetContentPadding
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.ui.components.NuphosListRow
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.nuphos.android.model.*
import ai.nuphos.android.model.ConnectorDirectory.Status
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PersonalSignIn
import ai.nuphos.android.session.rememberPersonalSignInBrowser
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.profile.PushedPage
import kotlinx.coroutines.launch
import ai.nuphos.android.R
import androidx.annotation.StringRes
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource

/**
 * Which page the Connectors catalog has open over it (#6415): the connected list behind the
 * header's [ConnectedEntry], and one service's accounts. The host shares it with its header.
 */
@Stable
class ConnectorsNavigation {
    var connected by mutableStateOf(false)
    /** A [ConnectorDirectory.Row.key]. */
    var detail by mutableStateOf<String?>(null)
}

@Composable
fun rememberConnectorsNavigation() = remember { ConnectorsNavigation() }

/** The header's "N connected" pill: the member's own accounts and the team's connections, once both are known. */
@Composable
fun ConnectedEntry(navigation: ConnectorsNavigation) {
    val store = LocalConnectorsStore.current ?: return
    val team = store.team ?: return
    val inventory = store.loadedInventory
    val rows = ConnectorDirectory.rows(store.personalCredentials, team.id, inventory, team.isAdministrator, store.personalAvailable)
    val count = ConnectorDirectory.connectedCount(rows, inventory, store.personalCredentials, store.personalAvailable) ?: return
    Surface(onClick = { navigation.connected = true }, shape = CircleShape, color = MaterialTheme.colorScheme.surfaceVariant,
        modifier = Modifier.padding(end = 4.dp).testTag("connectors-connected-entry")) {
        Text(pluralStringResource(R.plurals.connectors_connected_count, count, count), Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
            fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * The catalog, with the connected list and a service's accounts pushed over it. [frame] wraps the
 * catalog alone (a host's header, say), so those pushed pages land beside it in the caller's layout
 * and cover the framed catalog whole, as the Account sheet stacks its pages.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectorsPage(
    navigation: ConnectorsNavigation = rememberConnectorsNavigation(),
    frame: @Composable (catalog: @Composable () -> Unit) -> Unit = { it() },
) {
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    val store = checkNotNull(LocalConnectorsStore.current) { "ConnectorsStore not provided" }
    val context = LocalContext.current
    val browserFailed = stringResource(R.string.connectors_browser_failed)
    val logoLoader = rememberConnectorImageLoader()
    val scope = rememberCoroutineScope()
    var query by remember { mutableStateOf("") }
    var category by remember { mutableStateOf<String?>(null) }
    var form by remember { mutableStateOf<ConnectorProvider?>(null) }
    // A personal sign-in's failure; a team connector's stays in the store's actionError.
    var personalError by remember { mutableStateOf<String?>(null) }
    var disconnecting by remember { mutableStateOf<PersonalCredential?>(null) }
    val openBrowser = rememberPersonalSignInBrowser(store)
    LaunchedEffect(store.team?.id) {
        form = null; query = ""; category = null; personalError = null; disconnecting = null
        navigation.connected = false; navigation.detail = null
        store.refreshPersonal()
    }
    BackHandler(store.pending != null) { scope.launch { store.cancel() } }
    fun add(provider: ConnectorProvider) {
        if (!store.canAdd || !provider.canAdd) return
        if (provider.fields.isNotEmpty()) form = provider else scope.launch {
            val url = store.start(provider)
            if (url != null) {
                try { CustomTabsIntent.Builder().setShareState(CustomTabsIntent.SHARE_STATE_OFF).build().launchUrl(context, Uri.parse(url)) }
                catch (_: Exception) { store.cancel(browserFailed) }
            }
        }
    }
    /** Signs in to the member's own [provider], as Desktop's My connections: any member may. */
    fun connectPersonal(provider: String) {
        val teamId = store.team?.id ?: return
        if (store.connectingPersonal != null || store.disconnectingPersonal != null) return
        personalError = null
        scope.launch {
            when (val result = store.connectPersonal(provider, teamId, openBrowser)) {
                PersonalSignIn.Saved -> store.refreshPersonal()
                is PersonalSignIn.Failed -> personalError = result.message
                PersonalSignIn.Cancelled -> Unit
            }
        }
    }
    val team = store.team
    val inventory = store.loadedInventory
    val rows = if (team == null) emptyList() else ConnectorDirectory.rows(store.personalCredentials, team.id, inventory,
        team.isAdministrator, store.personalAvailable)
    val twins = ConnectorDirectory.twins(rows)
    val categories = ConnectorDirectory.categories(rows)
    // A chip whose last row went away (its last binding removed) would leave an empty list.
    LaunchedEffect(categories) { category = ConnectorDirectory.kept(category, categories) }
    val personalIdle = store.connectingPersonal == null && store.disconnectingPersonal == null
    /** Tapping a row: one with accounts or bindings opens them, any other connects. */
    fun open(row: ConnectorDirectory.Row) = when {
        row.status == Status.Connected || row.status == Status.Reconnect -> navigation.detail = row.key
        row is ConnectorDirectory.Personal -> connectPersonal(row.provider)
        row is ConnectorDirectory.Shared && row.status == Status.Connect -> add(row.connector)
        else -> Unit
    }
    /** [nameOwner]: the catalog, where a service listed twice says whose each row is; the connected page's sections already do. */
    @Composable fun DirectoryRows(scopeRows: List<ConnectorDirectory.Row>, nameOwner: Boolean = false) {
        scopeRows.forEachIndexed { index, row ->
            val needsGoogleClient = row is ConnectorDirectory.Personal && row.accounts.isEmpty() && PersonalConnectors.isGoogle(row.provider) && store.googleClientMissing
            DirectoryRowView(row, logoLoader, connectorRowShape(index, scopeRows.size), last = index == scopeRows.lastIndex,
                connecting = row is ConnectorDirectory.Personal && store.connectingPersonal == row.provider,
                enabled = when (row) {
                    is ConnectorDirectory.Personal -> personalIdle && !needsGoogleClient
                    is ConnectorDirectory.Shared -> row.status == Status.Connected || store.canAdd
                },
                needsGoogleClient = needsGoogleClient,
                owner = if (nameOwner && row.provider in twins) stringResource(if (row is ConnectorDirectory.Personal) R.string.connectors_personal_title else R.string.connectors_shared_title) else null,
                onOpen = { open(row) },
                onPill = { connectPersonal(row.provider) })
        }
    }
    // As iOS's `.refreshable`: the spinner shows only for a pull, never for the quiet load as the page opens.
    var pulled by remember(store) { mutableStateOf(false) }
    frame { NuphosPullBox(isRefreshing = pulled,
        onRefresh = { if (store.team != null && !store.busy && !pulled) scope.launch {
            pulled = true
            try { kotlinx.coroutines.coroutineScope { launch { store.refreshPersonal() }; store.refresh() } } finally { pulled = false }
        } },
        modifier = Modifier.fillMaxSize()) {
        val shown = ConnectorDirectory.filter(rows, category, query)
        LazyColumn(modifier = Modifier.fillMaxSize().testTag("connector-catalog-list"),
            contentPadding = nuphosSheetContentPadding(horizontal = 16.dp, vertical = 12.dp)) {
            item(key = "status") {
                if (team == null) Text(stringResource(R.string.connectors_select_team))
                StatusBlock(store, personalError, onCancel = { scope.launch { store.cancel() } })
                if (store.phase == ConnectorsStore.Phase.Failed) LoadFailed(store) { scope.launch { store.refresh() } }
            }
            if (team != null) {
                item(key = "search") {
                    NuphosFormField(query, { query = it }, modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp).testTag("connector-search"),
                        placeholder = { Text(stringResource(R.string.connectors_search)) }, singleLine = true,
                        leadingIcon = { Icon(Icons.Outlined.Search, null) },
                        trailingIcon = { if (query.isNotEmpty()) NuphosTapIcon(onClick = { query = "" }) { Icon(Icons.Outlined.Close, stringResource(R.string.connectors_clear_search)) } })
                }
                item(key = "chips") {
                    LazyRow(Modifier.fillMaxWidth().testTag("connector-category-chips"), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        item { CategoryChip(stringResource(R.string.connectors_category_all), category == null, "connector-chip-all") { category = null } }
                        items(categories, key = { it }) { option ->
                            CategoryChip(stringResource(connectorCategoryLabel(option)), category == option, "connector-chip-$option") { category = option }
                        }
                    }
                }
                if (shown.isEmpty() && inventory != null) item(key = "none") {
                    Text(stringResource(R.string.connectors_none_found), Modifier.fillMaxWidth().padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                ConnectorCatalog.categoryOrder.forEach { option ->
                    val entries = shown.filter { it.category == option }
                    if (entries.isNotEmpty()) {
                        // A chip already names its category.
                        item(key = "category:$option") { if (category == null) ConnectorCategoryTitle(option) else Spacer(Modifier.height(12.dp)) }
                        item(key = "rows:$option") { Column { DirectoryRows(entries, nameOwner = true) } }
                    }
                }
                // Until the team's list is in, its rows would all read as unbound; Failed shows its retry above.
                if (inventory == null && store.phase != ConnectorsStore.Phase.Failed) item(key = "team-loading") {
                    Box(Modifier.fillMaxWidth().height(120.dp).testTag("connector-team-loading"), contentAlignment = Alignment.Center) { NuphosSpinner() }
                }
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
    } }
    if (navigation.connected && team != null) {
        val count = ConnectorDirectory.connectedCount(rows, inventory, store.personalCredentials, store.personalAvailable)
        PushedPage(if (count == null) stringResource(R.string.connectors_status_connected) else pluralStringResource(R.plurals.connectors_connected_count, count, count), { navigation.connected = false },
            titleTag = "connectors-connected-title") {
            LazyColumn(Modifier.fillMaxSize().testTag("connector-connected-list"), contentPadding = nuphosSheetContentPadding(horizontal = 16.dp, vertical = 8.dp)) {
                item(key = "status") { StatusBlock(store, personalError, onCancel = { scope.launch { store.cancel() } }) }
                if (store.personalAvailable) {
                    val own = rows.filterIsInstance<ConnectorDirectory.Personal>()
                    val connected = own.filter { it.accounts.isNotEmpty() }.sortedBy { if (it.status == Status.Reconnect) 0 else 1 }
                    val available = own.filter { it.accounts.isEmpty() }
                    item(key = "personal:title") {
                        PageSectionTitle(stringResource(R.string.connectors_personal_title))
                        Text(stringResource(R.string.connectors_personal_intro), Modifier.padding(start = 4.dp, end = 4.dp, bottom = 4.dp),
                            fontSize = 13.sp, lineHeight = 18.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (connected.isNotEmpty()) item(key = "personal:connected") {
                        ConnectorSectionTitle(stringResource(R.string.connectors_status_connected))
                        DirectoryRows(connected)
                    }
                    if (available.isNotEmpty()) item(key = "personal:available") {
                        ConnectorSectionTitle(stringResource(R.string.connectors_available_title))
                        DirectoryRows(available)
                    }
                }
                item(key = "shared:title") {
                    PageSectionTitle(stringResource(R.string.connectors_shared_title))
                    if (store.phase == ConnectorsStore.Phase.Failed) LoadFailed(store) { scope.launch { store.refresh() } }
                }
                if (inventory == null && store.phase != ConnectorsStore.Phase.Failed) item {
                    Box(Modifier.fillMaxWidth().height(120.dp), contentAlignment = Alignment.Center) { NuphosSpinner() }
                }
                if (store.phase == ConnectorsStore.Phase.Loaded && store.inventory.rows.isEmpty()) item {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 32.dp),
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
                        Icon(Icons.Outlined.Link, null, Modifier.size(40.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(stringResource(R.string.connectors_empty_title), style = MaterialTheme.typography.titleLarge)
                        Text(stringResource(if (team.isAdministrator) R.string.connectors_empty_body_admin else R.string.connectors_empty_body_member),
                            color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                sharedBindings(inventory?.rows.orEmpty(), logoLoader) { clipboard.setText(androidx.compose.ui.text.AnnotatedString(it)) }
                // A member cannot add a team connector; say who can rather than leave the section without a way forward.
                if (inventory?.rows.orEmpty().isNotEmpty() && !team.isAdministrator) item {
                    Text(stringResource(R.string.connectors_empty_body_member), Modifier.padding(start = 4.dp, end = 4.dp, top = 12.dp),
                        fontSize = 13.sp, lineHeight = 18.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
        }
    }
    val detail = rows.firstOrNull { it.key == navigation.detail }
    // A service whose last account was disconnected has nothing left to manage; its catalog row offers Connect.
    LaunchedEffect(navigation.detail, detail?.status) {
        if (navigation.detail != null && (detail == null || detail.status == Status.Connect || detail.status == Status.AdminOnly)) navigation.detail = null
    }
    if (detail != null && detail.status != Status.Connect && detail.status != Status.AdminOnly) {
        PushedPage(detail.title, { navigation.detail = null }, titleTag = "connector-detail-title") {
            LazyColumn(Modifier.fillMaxSize().testTag("connector-detail-list"), contentPadding = nuphosSheetContentPadding(vertical = 8.dp)) {
                item(key = "status") { Box(Modifier.padding(horizontal = 16.dp)) { StatusBlock(store, personalError, onCancel = { scope.launch { store.cancel() } }) } }
                item(key = "header") {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                        ConnectorTile(detail.provider, logoLoader, 56.dp)
                        Column(Modifier.weight(1f)) {
                            Text(detail.title, style = MaterialTheme.typography.titleLarge)
                            if (detail is ConnectorDirectory.Personal) Text(stringResource(detail.entry.summary), fontSize = 13.sp, lineHeight = 18.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                when (detail) {
                    is ConnectorDirectory.Personal -> {
                        items(detail.accounts, key = { it.id }) { account ->
                            Column {
                                HorizontalDivider()
                                NuphosListRow(headlineContent = { Text(account.login, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                                    supportingContent = if (account.workspaceName != null || account.reconnectRequired) ({
                                        Column {
                                            account.workspaceName?.let { Text(it, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                                            if (account.reconnectRequired) Text(stringResource(R.string.connectors_personal_reconnect_required), color = MaterialTheme.colorScheme.error)
                                        }
                                    }) else null,
                                    leadingContent = { Icon(Icons.Outlined.AccountCircle, null) },
                                    modifier = Modifier.testTag("personal-account-${account.id}"))
                                if (account.reconnectRequired) NuphosListRow(
                                    headlineContent = { Text(stringResource(R.string.connectors_personal_reconnect), color = MaterialTheme.colorScheme.primary) },
                                    leadingContent = { Icon(Icons.Outlined.Refresh, null, tint = MaterialTheme.colorScheme.primary) },
                                    modifier = Modifier.clickableItem(personalIdle) { connectPersonal(detail.provider) }.testTag("personal-reconnect-${account.id}"))
                                NuphosListRow(
                                    headlineContent = { Text(stringResource(R.string.connectors_personal_disconnect), color = MaterialTheme.colorScheme.error) },
                                    leadingContent = { Icon(Icons.Outlined.LinkOff, null, tint = MaterialTheme.colorScheme.error) },
                                    modifier = Modifier.clickableItem(personalIdle) { disconnecting = account }.testTag("personal-disconnect-${account.id}"))
                            }
                        }
                        if (detail.provider in PersonalConnectors.multiAccount) item(key = "another") {
                            HorizontalDivider()
                            if (store.connectingPersonal == detail.provider) NuphosLoading(Modifier.fillMaxWidth())
                            NuphosListRow(headlineContent = { Text(stringResource(R.string.connectors_personal_connect_another), color = MaterialTheme.colorScheme.primary) },
                                leadingContent = { Icon(Icons.Default.Add, null, tint = MaterialTheme.colorScheme.primary) },
                                modifier = Modifier.clickableItem(personalIdle) { connectPersonal(detail.provider) }.testTag("personal-connect-another-${detail.provider}"))
                        }
                    }
                    is ConnectorDirectory.Shared -> {
                        items(detail.bindings, key = { it.key }) { binding ->
                            val copyId = stringResource(R.string.connectors_copy_id)
                            Column {
                                HorizontalDivider()
                                NuphosListRow(headlineContent = { Text(binding.label) },
                                    supportingContent = binding.detail?.let { { Text(it, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) } },
                                    modifier = Modifier.pointerInput(binding.key) { detectTapGestures(onLongPress = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(binding.bindingId)) }) }
                                        .semantics { customActions = listOf(CustomAccessibilityAction(copyId) { clipboard.setText(androidx.compose.ui.text.AnnotatedString(binding.bindingId)); true }) })
                            }
                        }
                        val administrator = team?.isAdministrator == true
                        // An administrator has nothing to add to a provider the app cannot connect.
                        if (!administrator || detail.connector.canAdd) item(key = "add") {
                            HorizontalDivider()
                            if (administrator) NuphosListRow(
                                headlineContent = { Text(stringResource(R.string.connectors_add), color = MaterialTheme.colorScheme.primary) },
                                leadingContent = { Icon(Icons.Default.Add, null, tint = MaterialTheme.colorScheme.primary) },
                                modifier = Modifier.clickableItem(store.canAdd) { add(detail.connector) }.testTag("connector-add-${detail.provider}"))
                            else Text(stringResource(R.string.connectors_empty_body_member), Modifier.padding(16.dp),
                                fontSize = 13.sp, lineHeight = 18.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
        }
    }
    disconnecting?.let { account ->
        val name = PersonalConnectors.named(account.provider)?.title ?: account.provider
        NuphosAlertDialog(onDismissRequest = { disconnecting = null },
            title = { Text(stringResource(R.string.connectors_personal_disconnect_title, name)) },
            text = { Text(stringResource(PersonalConnectors.disconnectDescription(account.provider), account.login)) },
            confirmButton = {
                NuphosDialogButton(onClick = { disconnecting = null; personalError = null; scope.launch { store.disconnectPersonal(account) } },
                    destructive = true,
                    modifier = Modifier.testTag("personal-disconnect-confirm")) { Text(stringResource(R.string.connectors_personal_disconnect)) }
            },
            dismissButton = { NuphosDialogButton(onClick = { disconnecting = null }) { Text(stringResource(R.string.cancel)) } })
    }
    form?.let { provider -> ConnectorFormSheet(provider, store,
        onDismiss = { if (!store.busy) { store.closeForm(); form = null } }) }
}

private fun Modifier.clickableItem(enabled: Boolean, onClick: () -> Unit) = clickable(enabled = enabled, onClick = onClick)

/** The notice, a failed action and a pending authorization, above whichever page is showing. */
@Composable
private fun StatusBlock(store: ConnectorsStore, personalError: String?, onCancel: () -> Unit) {
    Column {
        store.notice?.let { Text(it, Modifier.padding(vertical = 8.dp)) }
        (personalError ?: store.actionError)?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(vertical = 8.dp)) }
        store.pending?.let { pending ->
            Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                Column(Modifier.padding(16.dp)) {
                    Text(stringResource(R.string.connectors_waiting_authorization, ConnectorCatalog.named(pending.provider)?.title ?: pending.provider))
                    Text(stringResource(R.string.connectors_browser_return_note), style = MaterialTheme.typography.bodySmall)
                    NuphosTextButton(onClick = onCancel, enabled = !store.busy) { Text(stringResource(R.string.connectors_cancel_authorization)) }
                }
            }
        }
        if (store.busy) NuphosLoading(Modifier.fillMaxWidth())
    }
}

@Composable
private fun LoadFailed(store: ConnectorsStore, onRetry: () -> Unit) {
    Text(store.loadError ?: stringResource(R.string.connectors_load_failed), color = MaterialTheme.colorScheme.error)
    NuphosTextButton(onClick = onRetry) { Text(stringResource(R.string.connectors_retry)) }
}

/** The team's connections under Shared with the team, grouped by category; a long press copies one's ID. */
private fun LazyListScope.sharedBindings(bindings: List<ConnectorBinding>, logoLoader: coil3.ImageLoader, copy: (String) -> Unit) {
    val providerOrder = ConnectorCatalog.all.mapIndexed { index, provider -> provider.key to index }.toMap()
    val groups = bindings.sortedBy { providerOrder[it.provider] ?: Int.MAX_VALUE }
        .groupBy { ConnectorCatalog.named(it.provider)?.category ?: "Other" }
    ConnectorCatalog.categoryOrder.forEach { category ->
        val rows = groups[category].orEmpty()
        if (rows.isNotEmpty()) {
            item(key = "category:$category") { ConnectorCategoryTitle(category) }
            itemsIndexed(rows, key = { _, row -> row.key }) { index, row ->
                val copyId = stringResource(R.string.connectors_copy_id)
                Surface(color = MaterialTheme.colorScheme.surface, shape = connectorRowShape(index, rows.size),
                    modifier = Modifier.fillMaxWidth().pointerInput(row.key) { detectTapGestures(onLongPress = { copy(row.bindingId) }) }
                        .semantics { customActions = listOf(CustomAccessibilityAction(copyId) { copy(row.bindingId); true }) }) {
                    Column {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).heightIn(min = 36.dp),
                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            ConnectorTile(row.provider, logoLoader)
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(row.label, fontSize = 15.sp, lineHeight = 20.sp)
                                Text(row.detail ?: ConnectorCatalog.named(row.provider)?.title ?: row.provider,
                                    fontSize = 12.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                            }
                        }
                        if (index < rows.lastIndex) HorizontalDivider(Modifier.padding(start = 68.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
                    }
                }
            }
        }
    }
}

/** A service's logo on a rounded square, as the catalog's rows and a service's page show it. */
@Composable
private fun ConnectorTile(provider: String, loader: coil3.ImageLoader, size: Dp = 40.dp) {
    Surface(shape = RoundedCornerShape(size * 0.28f), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.size(size)) {
        Box(contentAlignment = Alignment.Center) { ConnectorLogo(provider, loader, size * 0.55f) }
    }
}

@Composable
private fun CategoryChip(label: String, selected: Boolean, tag: String, onClick: () -> Unit) {
    NuphosChip(selected = selected, onClick = onClick, label = { Text(label) }, modifier = Modifier.testTag(tag))
}

/**
 * One catalog row (#6415): logo, name, up to two lines of grey text, and a single status pill. The
 * member's own service reads its summary until it has several accounts; a team one names its
 * connection, or says an administrator connects it.
 */
@Composable
private fun DirectoryRowView(row: ConnectorDirectory.Row, logoLoader: coil3.ImageLoader, shape: Shape, last: Boolean, connecting: Boolean,
                             enabled: Boolean, needsGoogleClient: Boolean, owner: String?, onOpen: () -> Unit, onPill: () -> Unit) {
    val tag = if (row is ConnectorDirectory.Personal) "personal-${row.provider}" else "team-${row.provider}"
    val detail = when (row) {
        is ConnectorDirectory.Personal -> when {
            row.accounts.size > 1 -> pluralStringResource(R.plurals.connectors_accounts_count, row.accounts.size, row.accounts.size)
            // Only when no account applies yet, as Desktop: one already connected keeps working.
            needsGoogleClient -> stringResource(R.string.connectors_personal_google_client)
            else -> stringResource(row.entry.summary)
        }
        is ConnectorDirectory.Shared -> when {
            row.bindings.size > 1 -> pluralStringResource(R.plurals.connectors_accounts_count, row.bindings.size, row.bindings.size)
            row.bindings.size == 1 -> row.bindings.single().label
            row.status == Status.AdminOnly -> stringResource(R.string.connectors_empty_body_member)
            else -> null
        }
    }
    val subtitle = listOfNotNull(owner, detail).joinToString(" · ").ifEmpty { null }
    val tappable = row.status != Status.AdminOnly && (enabled || row.status == Status.Connected)
    Surface(onClick = onOpen, enabled = tappable, color = MaterialTheme.colorScheme.surface, shape = shape,
        modifier = Modifier.fillMaxWidth().testTag(tag)) {
        Column {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 12.dp, top = 12.dp, bottom = 12.dp).heightIn(min = 40.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ConnectorTile(row.provider, logoLoader)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(row.title, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    subtitle?.let { Text(it, fontSize = 12.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                }
                when {
                    connecting -> NuphosSpinner(Modifier.padding(horizontal = 12.dp).size(20.dp))
                    // Connect and Connected do what tapping the row does, so only Reconnect is a button of its own.
                    row.status != Status.AdminOnly -> StatusPill(row.status, enabled || row.status == Status.Connected, "$tag-status",
                        if (row.status == Status.Reconnect) onPill else null, stringResource(R.string.connectors_reconnect_named, row.title))
                }
            }
            if (!last) HorizontalDivider(Modifier.padding(start = 68.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
        }
    }
}

/**
 * Connect is solid, Connected is faint, and Reconnect takes the accent, as #6415 describes. Without
 * [onClick] the pill is only a label the row reads out; with it, TalkBack names it [description].
 */
@Composable
private fun StatusPill(status: Status, enabled: Boolean, tag: String, onClick: (() -> Unit)?, description: String) {
    val colors = MaterialTheme.colorScheme
    val (container, content, label) = when (status) {
        Status.Reconnect -> Triple(colors.primary, colors.onPrimary, R.string.connectors_personal_reconnect)
        Status.Connected -> Triple(colors.surfaceVariant.copy(alpha = 0.6f), colors.onSurfaceVariant, R.string.connectors_status_connected)
        else -> Triple(colors.inverseSurface, colors.inverseOnSurface, R.string.connectors_connect)
    }
    val color = if (enabled) container else colors.onSurface.copy(alpha = 0.12f)
    val contentColor = if (enabled) content else colors.onSurface.copy(alpha = 0.38f)
    // The tag sits on the text, which a label-only pill merges into its row.
    val text: @Composable () -> Unit = {
        Box(Modifier.padding(horizontal = 14.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
            Text(stringResource(label), Modifier.testTag(tag), fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1)
        }
    }
    if (onClick == null) Surface(shape = CircleShape, color = color, contentColor = contentColor, modifier = Modifier.heightIn(min = 32.dp), content = text)
    else Surface(onClick = onClick, enabled = enabled, shape = CircleShape, color = color, contentColor = contentColor,
        modifier = Modifier.heightIn(min = 32.dp).semantics { contentDescription = description }, content = text)
}

/** A large heading for My connections and Shared with the team on the connected page. */
@Composable
private fun PageSectionTitle(text: String) {
    Text(text, Modifier.padding(start = 4.dp, end = 4.dp, top = 20.dp, bottom = 4.dp).semantics { heading() },
        style = MaterialTheme.typography.headlineSmall)
}

@Composable
private fun ConnectorSectionTitle(text: String) {
    Text(text, Modifier.padding(start = 4.dp, end = 4.dp, top = 16.dp, bottom = 8.dp).semantics { heading() },
        style = MaterialTheme.typography.titleMedium)
}

private fun connectorRowShape(index: Int, size: Int) = RoundedCornerShape(
    topStart = if (index == 0) 20.dp else 0.dp, topEnd = if (index == 0) 20.dp else 0.dp,
    bottomStart = if (index == size - 1) 20.dp else 0.dp, bottomEnd = if (index == size - 1) 20.dp else 0.dp)

@Composable
private fun errorText(error: ConnectorError, field: ConnectorField) = when (error) {
    ConnectorError.Required -> stringResource(R.string.connectors_error_required, stringResource(field.title))
    ConnectorError.TooLong -> stringResource(R.string.connectors_error_too_long, field.max)
    ConnectorError.Invalid -> stringResource(R.string.connectors_error_invalid, stringResource(field.title))
    ConnectorError.NeedApiToken -> stringResource(R.string.connectors_error_need_api_token)
    ConnectorError.NeedTokenOrLogin -> stringResource(R.string.connectors_error_need_token_or_login)
}
@Composable
private fun ConnectorCategoryTitle(category: String) {
    Text(stringResource(connectorCategoryLabel(category)), Modifier.padding(start = 12.dp, top = 20.dp, bottom = 8.dp),
        fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

@StringRes
internal fun connectorCategoryLabel(category: String): Int = when (category) {
    "Infrastructure" -> R.string.connectors_category_infrastructure
    "Observability" -> R.string.connectors_category_observability
    "Databases" -> R.string.connectors_category_databases
    "Networking" -> R.string.connectors_category_networking
    "Compliance" -> R.string.connectors_category_compliance
    "Source control" -> R.string.connectors_category_source_control
    "Project management" -> R.string.connectors_category_project_management
    "Document" -> R.string.connectors_category_document
    "Design" -> R.string.connectors_category_design
    "Email" -> R.string.connectors_category_email
    "Messaging" -> R.string.connectors_category_messaging
    else -> R.string.connectors_category_other
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConnectorFormSheet(provider: ConnectorProvider, store: ConnectorsStore, onDismiss: () -> Unit) {
    // Secrets are ephemeral and are discarded when this form leaves composition.
    var values by remember(provider.key) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var submitted by remember { mutableStateOf(false) }
    val validation = provider.validate(values)
    val scope = rememberCoroutineScope()
    ai.nuphos.android.ui.components.NuphosModalBottomSheet(dragHandle = null, onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.background,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().heightIn(max = 720.dp).fillMaxHeight().testTag("connector-form-panel")) {
            ai.nuphos.android.ui.components.NuphosSheetTopBar(modifier = Modifier.fillMaxSize(), header = {
            NuphosSheetHeader(
                title = provider.title,
                leading = { NuphosSheetTextAction(stringResource(R.string.cancel), ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), enabled = !store.busy) },
            )
            }) {
            LazyColumn(modifier = Modifier.fillMaxSize().testTag("connector-form-list"),
                contentPadding = ai.nuphos.android.ui.components.nuphosSheetContentPadding(horizontal = 16.dp, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(provider.fields, key = { it.key }) { field ->
                    val error = if (submitted) validation.errors[field.key] else null
                    if (field.kind == ConnectorFieldKind.Region) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf("us", "uk").forEach { region ->
                                NuphosChip(selected = values[field.key].orEmpty().ifEmpty { "us" } == region,
                                    onClick = { values = values + (field.key to region) }, label = { Text(region.uppercase()) }, enabled = !store.busy)
                            }
                        }
                    } else NuphosFormField(
                        value = values[field.key].orEmpty(), onValueChange = { values = values + (field.key to it) },
                        label = { Text(if (field.required) stringResource(field.title) else stringResource(R.string.connectors_field_optional, stringResource(field.title))) }, singleLine = true,
                        visualTransformation = if (field.kind == ConnectorFieldKind.Secret) PasswordVisualTransformation() else VisualTransformation.None,
                        keyboardOptions = KeyboardOptions(keyboardType = when (field.kind) {
                            ConnectorFieldKind.Secret -> KeyboardType.Password
                            ConnectorFieldKind.Url -> KeyboardType.Uri
                            ConnectorFieldKind.Email -> KeyboardType.Email
                            else -> KeyboardType.Text
                        }), enabled = !store.busy, isError = error != null, supportingText = error?.let { { Text(errorText(it, field)) } },
                        modifier = Modifier.fillMaxWidth().testTag("connector-field-${field.key}"))
                }
                provider.note?.let { note -> item { Text(stringResource(note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) } }
                store.actionError?.let { error -> item { Text(error, color = MaterialTheme.colorScheme.error) } }
                item {
                    NuphosFilledButton(modifier = Modifier.fillMaxWidth().testTag("connector-save"), onClick = {
                        submitted = true
                        if (validation.valid) scope.launch { if (store.bind(provider, values)) { values = emptyMap(); onDismiss() } }
                    }, enabled = store.canAdd) { Text(stringResource(if (store.busy) R.string.connectors_connecting else R.string.connectors_connect)) }
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
            }
        }
    }
}
