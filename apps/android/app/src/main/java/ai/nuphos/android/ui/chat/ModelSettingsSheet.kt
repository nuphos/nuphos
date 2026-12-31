package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosLoading
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosRadioButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.outsetHorizontally
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.session.ModelSettingsStore
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/** What happens to changes not applied yet, or null when there are none. The composer's Model row says the same. */
@Composable
internal fun pendingModelSettingsNotice(store: ModelSettingsStore): String? = when {
    store.pending.isEmpty() -> null
    store.error != null -> stringResource(R.string.composer_changes_not_applied)
    store.isPreview -> stringResource(R.string.composer_updating_model)
    else -> stringResource(R.string.composer_changes_after_reply)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelSettingsSheet(store: ModelSettingsStore, onDismiss: () -> Unit, embedded: Boolean = false, onBack: (() -> Unit)? = null) {
    val scope = rememberCoroutineScope()
    LaunchedEffect(store) { store.refresh() }
    EmbeddableSheet(embedded, onDismiss) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(
                stringResource(R.string.composer_model),
                onClose = if (embedded) null else onDismiss,
                closeContentDescription = stringResource(R.string.shell_close),
                leading = if (embedded && onBack != null) ({ ai.nuphos.android.ui.components.NuphosBackButton(onBack, stringResource(R.string.chat_back)) }) else null,
                actions = { if (embedded) NuphosSheetTextAction(stringResource(R.string.done), onDismiss, emphasized = true) }) }) {
Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(horizontal = 24.dp).padding(bottom = 32.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            
            if (store.loading || store.saving) NuphosLoading(Modifier.fillMaxWidth())
            if (store.pending.isNotEmpty()) {
                Text(pendingModelSettingsNotice(store).orEmpty(), style = MaterialTheme.typography.bodySmall)
                NuphosTextButton(onClick = store::cancelPending, enabled = !store.saving) { Text(stringResource(R.string.composer_cancel_pending)) }
            }
            store.error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            if (store.error != null || store.config?.options.isNullOrEmpty()) {
                NuphosTextButton(onClick = { scope.launch { store.refresh() } }, enabled = !store.loading && !store.saving) { Text(stringResource(R.string.try_again)) }
            }
            when (store.config?.status) {
                "offline" -> Text(stringResource(R.string.composer_runtime_offline))
                "unsupported" -> Text(stringResource(R.string.composer_runtime_no_model))
                "busy" -> if (store.pending.isEmpty()) Text(stringResource(R.string.composer_changes_after_reply))
            }
            store.config?.options?.forEach { option ->
                Text(option.name, style = MaterialTheme.typography.titleSmall)
                option.visibleChoices.forEach { choice ->
                    val selected = (store.pending[option.id] ?: option.currentValue) == choice.value
                    Surface(onClick = { scope.launch { store.select(option.id, choice.value) } }, enabled = store.canEdit, color = MaterialTheme.colorScheme.surface) {
                        Row(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                            NuphosRadioButton(selected = selected, onClick = null, enabled = store.canEdit)
                            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                                Text(choice.name)
                                choice.description?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                            }
                        }
                    }
                }
            }
        }
}
    }
}
