package ai.nuphos.android.ui.connectors

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.nuphos.android.model.*
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PersonalSignIn
import ai.nuphos.android.session.rememberPersonalSignInBrowser
import ai.nuphos.android.ui.LocalConnectorsStore
import kotlinx.coroutines.launch
import ai.nuphos.android.R
import androidx.annotation.StringRes
import androidx.compose.ui.res.stringResource

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectorsPage() {
    val clipboard = androidx.compose.ui.platform.LocalClipboardManager.current
    val store = checkNotNull(LocalConnectorsStore.current) { "ConnectorsStore not provided" }
    val context = LocalContext.current
    val browserFailed = stringResource(R.string.connectors_browser_failed)
    val logoLoader = rememberConnectorImageLoader()
    val scope = rememberCoroutineScope()
    var catalog by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var form by remember { mutableStateOf<ConnectorProvider?>(null) }
    // A personal sign-in's failure; a team connector's stays in the store's actionError.
    var personalError by remember { mutableStateOf<String?>(null) }
    var disconnecting by remember { mutableStateOf<PersonalCredential?>(null) }
    val openBrowser = rememberPersonalSignInBrowser(store)
    LaunchedEffect(store.team?.id) { catalog = false; form = null; query = ""; personalError = null; disconnecting = null; store.refreshPersonal() }
    BackHandler(store.pending != null) { scope.launch { store.cancel() } }
    fun openCatalog() { if (store.canAdd) { query = ""; catalog = true } }
    fun add(provider: ConnectorProvider) {
        if (!store.canAdd || !provider.canAdd) return
        catalog = false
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
    PullToRefreshBox(isRefreshing = store.phase == ConnectorsStore.Phase.Loading && store.inventory.rows.isNotEmpty(),
        onRefresh = { if (store.team != null && !store.busy) scope.launch { launch { store.refreshPersonal() }; store.refresh() } },
        modifier = Modifier.fillMaxSize()) {
        LazyColumn(modifier = Modifier.fillMaxSize().testTag("connector-inventory-list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp)) {
            item {
                if (store.team == null) Text(stringResource(R.string.connectors_select_team))
                store.notice?.let { Text(it, Modifier.padding(vertical = 8.dp)) }
                (personalError ?: store.actionError)?.let { Text(it, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(vertical = 8.dp)) }
                store.pending?.let { pending ->
                    Surface(shape = MaterialTheme.shapes.large, color = MaterialTheme.colorScheme.surface) {
                        Column(Modifier.padding(16.dp)) {
                            Text(stringResource(R.string.connectors_waiting_authorization, ConnectorCatalog.named(pending.provider)?.title ?: pending.provider))
                            Text(stringResource(R.string.connectors_browser_return_note), style = MaterialTheme.typography.bodySmall)
                            TextButton(onClick = { scope.launch { store.cancel() } }, enabled = !store.busy) { Text(stringResource(R.string.connectors_cancel_authorization)) }
                        }
                    }
                }
                if (store.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
            val team = store.team
            if (team != null && store.personalAvailable) {
                item(key = "personal:title") {
                    ConnectorSectionTitle(stringResource(R.string.connectors_personal_title))
                    Text(stringResource(R.string.connectors_personal_intro), Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp),
                        fontSize = 13.sp, lineHeight = 18.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                itemsIndexed(PersonalConnectors.all, key = { _, entry -> "personal:${entry.provider}" }) { index, entry ->
                    PersonalConnectorRow(entry, PersonalConnectors.accounts(store.personalCredentials, entry.provider, team.id),
                        needsGoogleClient = PersonalConnectors.isGoogle(entry.provider) && store.googleClientMissing,
                        connecting = store.connectingPersonal == entry.provider,
                        enabled = store.connectingPersonal == null && store.disconnectingPersonal == null,
                        shape = connectorRowShape(index, PersonalConnectors.all.size), last = index == PersonalConnectors.all.lastIndex,
                        logoLoader = logoLoader, onConnect = { connectPersonal(entry.provider) }, onDisconnect = { disconnecting = it })
                }
            }
            if (team != null) item(key = "shared:title") {
                ConnectorSectionTitle(stringResource(R.string.connectors_shared_title))
                if (store.phase == ConnectorsStore.Phase.Failed) {
                    Text(store.loadError ?: stringResource(R.string.connectors_load_failed), color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = { scope.launch { store.refresh() } }) { Text(stringResource(R.string.connectors_retry)) }
                }
            }
            if (store.phase == ConnectorsStore.Phase.Loading && store.inventory.rows.isEmpty()) item {
                Box(Modifier.fillMaxWidth().height(if (store.personalAvailable) 120.dp else 320.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            }
            if (store.phase == ConnectorsStore.Phase.Loaded && store.inventory.rows.isEmpty()) item {
                Column(Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = if (store.personalAvailable) 32.dp else 72.dp),
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(16.dp)) {
                    Icon(Icons.Outlined.Link, null, Modifier.size(40.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(stringResource(R.string.connectors_empty_title), style = MaterialTheme.typography.titleLarge)
                    Text(stringResource(if (store.team?.isAdministrator == true) R.string.connectors_empty_body_admin
                        else R.string.connectors_empty_body_member), color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (store.team?.isAdministrator == true) Button(onClick = ::openCatalog, enabled = store.canAdd, modifier = Modifier.testTag("connector-catalog")) {
                        Icon(Icons.Default.Add, null); Spacer(Modifier.width(8.dp)); Text(stringResource(R.string.connectors_add))
                    }
                }
            }
            val providerOrder = ConnectorCatalog.all.mapIndexed { index, provider -> provider.key to index }.toMap()
            val groups = store.inventory.rows.sortedBy { providerOrder[it.provider] ?: Int.MAX_VALUE }
                .groupBy { ConnectorCatalog.named(it.provider)?.category ?: "Other" }
            ConnectorCatalog.categoryOrder.forEach { category ->
                val rows = groups[category].orEmpty()
                if (rows.isNotEmpty()) {
                    item(key = "category:$category") { ConnectorCategoryTitle(category) }
                    itemsIndexed(rows, key = { _, row -> row.key }) { index, row ->
                        val copyId = stringResource(R.string.connectors_copy_id)
                        Surface(color = MaterialTheme.colorScheme.surface, shape = connectorRowShape(index, rows.size),
                            modifier = Modifier.fillMaxWidth().pointerInput(row.key) { detectTapGestures(onLongPress = { clipboard.setText(androidx.compose.ui.text.AnnotatedString(row.bindingId)) }) }
                                .semantics { customActions = listOf(CustomAccessibilityAction(copyId) { clipboard.setText(androidx.compose.ui.text.AnnotatedString(row.bindingId)); true }) }) {
                            Column {
                                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).heightIn(min = 36.dp),
                                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                    ConnectorLogo(row.provider, logoLoader)
                                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                        Text(row.label, fontSize = 15.sp, lineHeight = 20.sp)
                                        Text(row.detail ?: ConnectorCatalog.named(row.provider)?.title ?: row.provider,
                                            fontSize = 12.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                                    }
                                }
                                if (index < rows.lastIndex) HorizontalDivider(Modifier.padding(start = 48.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
                            }
                        }
                    }
                }
            }
            if (store.inventory.rows.isNotEmpty() && store.team?.isAdministrator == true) item {
                Spacer(Modifier.height(20.dp))
                Surface(onClick = ::openCatalog, enabled = store.canAdd, color = MaterialTheme.colorScheme.surface,
                    shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth().testTag("connector-catalog")) {
                    Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Icon(Icons.Default.Add, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
                        Text(stringResource(R.string.connectors_add), fontSize = 15.sp, color = MaterialTheme.colorScheme.primary)
                    }
                }
            }
            // A member cannot add a team connector; say who can rather than leave the section without a way forward.
            if (store.inventory.rows.isNotEmpty() && store.team?.isAdministrator != true) item {
                Text(stringResource(R.string.connectors_empty_body_member), Modifier.padding(start = 12.dp, end = 12.dp, top = 12.dp),
                    fontSize = 13.sp, lineHeight = 18.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            item { Spacer(Modifier.height(24.dp)) }
        }
    }
    disconnecting?.let { account ->
        val name = PersonalConnectors.named(account.provider)?.title ?: account.provider
        AlertDialog(onDismissRequest = { disconnecting = null },
            title = { Text(stringResource(R.string.connectors_personal_disconnect_title, name)) },
            text = { Text(stringResource(PersonalConnectors.disconnectDescription(account.provider), account.login)) },
            confirmButton = {
                TextButton(onClick = { disconnecting = null; personalError = null; scope.launch { store.disconnectPersonal(account) } },
                    colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    modifier = Modifier.testTag("personal-disconnect-confirm")) { Text(stringResource(R.string.connectors_personal_disconnect)) }
            },
            dismissButton = { TextButton(onClick = { disconnecting = null }) { Text(stringResource(R.string.cancel)) } })
    }
    if (catalog) {
        ModalBottomSheet(onDismissRequest = { catalog = false }, containerColor = MaterialTheme.colorScheme.background,
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.fillMaxWidth().heightIn(max = 720.dp).fillMaxHeight().testTag("connector-catalog-panel")) {
                Box(Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                    Text(stringResource(R.string.connectors_add), Modifier.align(Alignment.Center).padding(horizontal = 72.dp), style = MaterialTheme.typography.titleMedium)
                    TextButton(onClick = { catalog = false }, modifier = Modifier.align(Alignment.CenterEnd)) { Text(stringResource(R.string.done)) }
                }
                OutlinedTextField(query, { query = it }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("connector-search"),
                    placeholder = { Text(stringResource(R.string.connectors_search)) }, singleLine = true,
                    leadingIcon = { Icon(Icons.Outlined.Search, null) },
                    trailingIcon = { if (query.isNotEmpty()) IconButton(onClick = { query = "" }) { Icon(Icons.Outlined.Close, stringResource(R.string.connectors_clear_search)) } })
                val needle = query.trim()
                val providers = ConnectorCatalog.all.filter { it.canAdd && (needle.isEmpty() || it.title.contains(needle, ignoreCase = true) || it.key.contains(needle, ignoreCase = true)) }
                LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("connector-catalog-list"), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp)) {
                    if (providers.isEmpty()) item { Text(stringResource(R.string.connectors_none_found), Modifier.fillMaxWidth().padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    ConnectorCatalog.categoryOrder.forEach { category ->
                        val entries = providers.filter { it.category == category }
                        if (entries.isNotEmpty()) {
                            item(key = "catalog:$category") { ConnectorCategoryTitle(category) }
                            itemsIndexed(entries, key = { _, provider -> provider.key }) { index, provider ->
                                Surface(onClick = { add(provider) }, enabled = store.canAdd, color = MaterialTheme.colorScheme.surface,
                                    shape = connectorRowShape(index, entries.size), modifier = Modifier.fillMaxWidth().testTag("connector-add-${provider.key}")) {
                                    Column {
                                        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp).heightIn(min = 28.dp),
                                            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                            ConnectorLogo(provider.key, logoLoader)
                                            Text(provider.title, Modifier.weight(1f), fontSize = 15.sp)
                                            Icon(if (provider.oauth || provider.key == "github") Icons.Outlined.NorthEast else Icons.Outlined.ChevronRight,
                                                stringResource(if (provider.oauth || provider.key == "github") R.string.connectors_opens_browser else R.string.connectors_opens_form),
                                                modifier = Modifier.size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                        if (index < entries.lastIndex) HorizontalDivider(Modifier.padding(start = 48.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    form?.let { provider -> ConnectorFormSheet(provider, store,
        onDismiss = { if (!store.busy) { store.closeForm(); form = null } },
        onBack = { if (!store.busy) { store.closeForm(); form = null; catalog = true } }) }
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
private fun ConnectorSectionTitle(text: String) {
    Text(text, Modifier.padding(start = 12.dp, end = 12.dp, top = 20.dp, bottom = 4.dp).semantics { heading() },
        style = MaterialTheme.typography.titleMedium)
}

/**
 * One service under My connections, as Desktop's `PersonalAccountManager`: Connect when no account
 * applies in this team, otherwise each account with its own Disconnect, Reconnect for one the
 * provider refused, and Connect another account for GitHub and Linear.
 */
@Composable
private fun PersonalConnectorRow(entry: PersonalConnectors.Entry, accounts: List<PersonalCredential>, needsGoogleClient: Boolean,
                                 connecting: Boolean, enabled: Boolean, shape: androidx.compose.ui.graphics.Shape, last: Boolean,
                                 logoLoader: coil3.ImageLoader, onConnect: () -> Unit, onDisconnect: (PersonalCredential) -> Unit) {
    val secondary = MaterialTheme.colorScheme.onSurfaceVariant
    Surface(color = MaterialTheme.colorScheme.surface, shape = shape, modifier = Modifier.fillMaxWidth().testTag("personal-${entry.provider}")) {
        Column {
            Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp).heightIn(min = 36.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ConnectorLogo(entry.provider, logoLoader)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(entry.title, fontSize = 15.sp, lineHeight = 20.sp)
                    if (accounts.isEmpty()) {
                        Text(stringResource(entry.summary), fontSize = 12.sp, lineHeight = 16.sp, color = secondary)
                        // Only when no account applies yet, as Desktop: one already connected keeps working.
                        if (needsGoogleClient) Text(stringResource(R.string.connectors_personal_google_client), fontSize = 12.sp, lineHeight = 16.sp, color = secondary)
                    }
                }
                when {
                    connecting -> CircularProgressIndicator(Modifier.padding(horizontal = 12.dp).size(20.dp), strokeWidth = 2.dp)
                    accounts.isEmpty() -> TextButton(onClick = onConnect, enabled = enabled && !needsGoogleClient,
                        modifier = Modifier.testTag("personal-connect-${entry.provider}")) { Text(stringResource(R.string.connectors_connect)) }
                }
            }
            accounts.forEach { account ->
                Row(Modifier.fillMaxWidth().padding(start = 48.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(buildString {
                        append(if (account.reconnectRequired) account.login else stringResource(R.string.connectors_personal_connected_as, account.login))
                        account.workspaceName?.let { append(" · ").append(it) }
                    }, Modifier.weight(1f), fontSize = 12.sp, lineHeight = 16.sp, color = secondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (account.reconnectRequired) Text(" · " + stringResource(R.string.connectors_personal_reconnect_required),
                        fontSize = 12.sp, lineHeight = 16.sp, color = MaterialTheme.colorScheme.error, maxLines = 1)
                }
                Row(Modifier.fillMaxWidth().padding(start = 40.dp, end = 8.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (account.reconnectRequired) TextButton(onClick = onConnect, enabled = enabled) { Text(stringResource(R.string.connectors_personal_reconnect)) }
                    TextButton(onClick = { onDisconnect(account) }, enabled = enabled,
                        modifier = Modifier.testTag("personal-disconnect-${account.id}")) { Text(stringResource(R.string.connectors_personal_disconnect)) }
                }
            }
            if (accounts.isNotEmpty() && entry.provider in PersonalConnectors.multiAccount && !connecting)
                TextButton(onClick = onConnect, enabled = enabled, modifier = Modifier.padding(start = 40.dp)) {
                    Text(stringResource(R.string.connectors_personal_connect_another))
                }
            if (accounts.isNotEmpty()) Spacer(Modifier.height(6.dp))
            if (!last) HorizontalDivider(Modifier.padding(start = 48.dp), color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f))
        }
    }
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
private fun ConnectorFormSheet(provider: ConnectorProvider, store: ConnectorsStore, onDismiss: () -> Unit, onBack: () -> Unit) {
    // Secrets are ephemeral and are discarded when this form leaves composition.
    var values by remember(provider.key) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var submitted by remember { mutableStateOf(false) }
    val validation = provider.validate(values)
    val scope = rememberCoroutineScope()
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = MaterialTheme.colorScheme.background,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
        Column(Modifier.fillMaxWidth().heightIn(max = 720.dp).fillMaxHeight().testTag("connector-form-panel")) {
            Box(Modifier.fillMaxWidth().heightIn(min = 56.dp)) {
                IconButton(onClick = onBack, enabled = !store.busy, modifier = Modifier.align(Alignment.CenterStart)) {
                    Icon(Icons.AutoMirrored.Outlined.ArrowBack, stringResource(R.string.connectors_back_to_add))
                }
                Text(provider.title, Modifier.align(Alignment.Center).padding(horizontal = 88.dp), style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = onDismiss, enabled = !store.busy, modifier = Modifier.align(Alignment.CenterEnd)) { Text(stringResource(R.string.cancel)) }
            }
            HorizontalDivider()
            LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth().testTag("connector-form-list"),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                items(provider.fields, key = { it.key }) { field ->
                    val error = if (submitted) validation.errors[field.key] else null
                    if (field.kind == ConnectorFieldKind.Region) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf("us", "uk").forEach { region ->
                                FilterChip(selected = values[field.key].orEmpty().ifEmpty { "us" } == region,
                                    onClick = { values = values + (field.key to region) }, label = { Text(region.uppercase()) }, enabled = !store.busy)
                            }
                        }
                    } else OutlinedTextField(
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
                    Button(modifier = Modifier.fillMaxWidth().testTag("connector-save"), onClick = {
                        submitted = true
                        if (validation.valid) scope.launch { if (store.bind(provider, values)) { values = emptyMap(); onDismiss() } }
                    }, enabled = store.canAdd) { Text(stringResource(if (store.busy) R.string.connectors_connecting else R.string.connectors_connect)) }
                }
                item { Spacer(Modifier.height(24.dp)) }
            }
        }
    }
}
