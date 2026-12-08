package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.model.EmojiCatalog
import ai.nuphos.android.model.MessageReaction
import ai.nuphos.android.model.RecentReactions
import ai.nuphos.android.model.Reactor
import ai.nuphos.android.model.Words
import android.content.Context
import android.graphics.Paint
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AddReaction
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TooltipAnchorPosition
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.edit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * A message's reactions as chips: the emoji and how many, the viewer's own marked. Tapping a chip
 * adds or takes back the viewer's; holding it says who reacted. Without [onSet] they only show, as
 * for a read-only viewer. [onAdd] puts the add button at the row's end; with no reactions yet the
 * button shows alone when [addAlone].
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ReactionChips(
    reactions: List<MessageReaction>,
    viewer: Reactor?,
    onSet: ((emoji: String, add: Boolean) -> Unit)?,
    onAdd: (() -> Unit)?,
    modifier: Modifier = Modifier,
    alignEnd: Boolean = false,
    addAlone: Boolean = false,
) {
    if (reactions.isEmpty() && (onAdd == null || !addAlone)) return
    FlowRow(modifier.testTag("reactions"), horizontalArrangement = Arrangement.spacedBy(4.dp, if (alignEnd) Alignment.End else Alignment.Start),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        reactions.forEach { group -> ReactionChip(group, viewer, onSet) }
        if (onAdd != null) AddReactionButton(onAdd, quiet = reactions.isEmpty())
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ReactionChip(group: MessageReaction, viewer: Reactor?, onSet: ((String, Boolean) -> Unit)?) {
    val mine = viewer != null && group.reactedBy(viewer)
    val label = group.label(viewer)
    val colors = MaterialTheme.colorScheme
    TooltipBox(
        positionProvider = TooltipDefaults.rememberTooltipPositionProvider(TooltipAnchorPosition.Above),
        tooltip = { PlainTooltip { Text(label) } },
        state = rememberTooltipState(),
    ) {
        Surface(
            onClick = { onSet?.invoke(group.emoji, !mine) },
            enabled = onSet != null,
            shape = CircleShape,
            color = if (mine) colors.secondaryContainer else colors.surface,
            border = BorderStroke(1.dp, if (mine) colors.primary.copy(alpha = 0.7f) else colors.outlineVariant),
            modifier = Modifier.height(28.dp).testTag("reaction-chip:${group.emoji}")
                .semantics { contentDescription = label; selected = mine; role = Role.Button },
        ) {
            Row(Modifier.padding(horizontal = 9.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(group.emoji, fontSize = 15.sp, lineHeight = 18.sp)
                Text("${group.by.size}", style = MaterialTheme.typography.labelMedium,
                    color = if (mine) colors.onSecondaryContainer else colors.onSurfaceVariant)
            }
        }
    }
}

@Composable
private fun AddReactionButton(onClick: () -> Unit, quiet: Boolean) {
    val colors = MaterialTheme.colorScheme
    val label = stringResource(R.string.reactions_add)
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = colors.surface,
        border = if (quiet) null else BorderStroke(1.dp, colors.outlineVariant),
        modifier = Modifier.size(28.dp).testTag("reaction-add").semantics { contentDescription = label },
    ) {
        Box(contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.AddReaction, contentDescription = null, modifier = Modifier.size(16.dp),
                tint = if (quiet) colors.outline else colors.onSurfaceVariant)
        }
    }
}

/**
 * Adds or takes back the viewer's reaction with [save], saying so when it could not be saved;
 * [save] has already taken the change back by then.
 */
@Composable
internal fun rememberReactionSetter(save: suspend (emoji: String, add: Boolean) -> Boolean): (String, Boolean) -> Unit {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val current by rememberUpdatedState(save)
    return remember(scope, context) {
        { emoji, add ->
            scope.launch {
                if (!current(emoji, add)) android.widget.Toast.makeText(context, Words(R.string.reactions_save_failed), android.widget.Toast.LENGTH_SHORT).show()
            }
        }
    }
}

/**
 * Picks the emoji to react with: the viewer's recent ones, then every emoji with a search, named in
 * the app's language, as on Desktop. A pick is remembered among the recent ones on this device.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReactionPicker(onPick: (String) -> Unit, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val recent = remember { RecentReactionStore.read(context) }
    var query by rememberSaveable { mutableStateOf("") }
    val asset = EmojiCatalog.asset(LocalConfiguration.current.locales[0])
    var catalog by remember(asset) { mutableStateOf(EmojiCatalogs.cached(asset)) }
    LaunchedEffect(asset) { if (catalog == null) catalog = EmojiCatalogs.load(context, asset) }
    val pick = { emoji: String ->
        RecentReactionStore.remember(context, emoji)
        onPick(emoji)
    }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.testTag("reaction-picker")) {
        Column(Modifier.fillMaxWidth().height(440.dp).padding(horizontal = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth().testTag("reaction-recent"), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                recent.forEach { emoji -> EmojiCell(emoji, null, Modifier.weight(1f, fill = false)) { pick(emoji) } }
            }
            OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth().testTag("reaction-search"), singleLine = true,
                placeholder = { Text(stringResource(R.string.reactions_search)) },
                leadingIcon = { Icon(Icons.Outlined.Search, contentDescription = null) }, shape = RoundedCornerShape(12.dp))
            val loaded = catalog
            val groups = remember(loaded, query) { loaded?.search(query).orEmpty() }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    loaded == null -> Unit
                    groups.isEmpty() -> Text(stringResource(R.string.reactions_empty), Modifier.align(Alignment.Center),
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline, textAlign = TextAlign.Center)
                    else -> LazyVerticalGrid(GridCells.Adaptive(44.dp), Modifier.fillMaxWidth().testTag("reaction-grid")) {
                        groups.forEach { group ->
                            item(key = "group:${group.name}", span = { GridItemSpan(maxLineSpan) }) {
                                Text(group.name, Modifier.padding(start = 4.dp, top = 10.dp, bottom = 4.dp),
                                    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.outline)
                            }
                            items(group.emoji, key = { it.emoji }) { emoji -> EmojiCell(emoji.emoji, emoji.label) { pick(emoji.emoji) } }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EmojiCell(emoji: String, label: String?, modifier: Modifier = Modifier, onClick: () -> Unit) {
    Surface(onClick = onClick, shape = RoundedCornerShape(8.dp), color = MaterialTheme.colorScheme.surfaceContainerLow.copy(alpha = 0f),
        modifier = modifier.size(44.dp).testTag("emoji:$emoji").semantics { contentDescription = label ?: emoji }) {
        Box(contentAlignment = Alignment.Center) { Text(emoji, fontSize = 24.sp, lineHeight = 28.sp) }
    }
}

/** The recent reactions, kept with the app's other settings on this device. */
internal object RecentReactionStore {
    private const val KEY = "reactions.recent"
    private fun prefs(context: Context) = context.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
    fun read(context: Context): List<String> = RecentReactions.read(prefs(context).getString(KEY, null))
    fun remember(context: Context, emoji: String) {
        val prefs = prefs(context)
        prefs.edit { putString(KEY, RecentReactions.remember(prefs.getString(KEY, null), emoji)) }
    }
}

/** The catalog read once per app language, without the emoji this device's font cannot draw. */
private object EmojiCatalogs {
    @Volatile private var kept: Pair<String, EmojiCatalog>? = null

    fun cached(asset: String) = kept?.takeIf { it.first == asset }?.second

    suspend fun load(context: Context, asset: String): EmojiCatalog = withContext(Dispatchers.IO) {
        cached(asset) ?: run {
            val paint = Paint()
            val text = context.assets.open(asset).bufferedReader().use { it.readText() }
            EmojiCatalog.parse(text) { paint.hasGlyph(it) }.also { kept = asset to it }
        }
    }
}
