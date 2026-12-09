package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.model.DiffLine
import ai.nuphos.android.model.ToolCard
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp

/**
 * What a Bot changed about itself: name and face as before → after, the instructions behind a
 * toggle as a line diff, with a −/+ gutter so the change is not told by color alone.
 */
@Composable
fun SettingsChangeCardView(card: ToolCard.SettingsChange) {
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceContainerLow,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.12f)),
        modifier = Modifier.widthIn(max = 520.dp).fillMaxWidth().testTag("settings-change-card")) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(stringResource(R.string.settings_changed), style = IosText.body, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.primary)
            card.changes.forEach { change ->
                when (change.field) {
                    "instructions" -> InstructionsChange(change)
                    else -> FromTo(
                        label = stringResource(if (change.field == "name") R.string.settings_changed_name else R.string.settings_changed_avatar),
                        from = if (change.field == "avatar") faceLabel(change.from) else change.from.ifEmpty { stringResource(R.string.settings_changed_empty) },
                        to = if (change.field == "avatar") faceLabel(change.to) else change.to.ifEmpty { stringResource(R.string.settings_changed_empty) },
                    )
                }
            }
        }
    }
}

/** A catalog face by its name; any other value is a photo someone uploaded. */
@Composable
private fun faceLabel(value: String) =
    if (value.isEmpty()) stringResource(R.string.settings_changed_empty)
    else BotAvatars.named(value)?.let(BotAvatars::label) ?: stringResource(R.string.settings_changed_custom)

@Composable
private fun FromTo(label: String, from: String, to: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, style = IosText.footnote, color = LocalMuted.current, modifier = Modifier.widthIn(min = 72.dp))
        Column {
            Text(from, style = IosText.footnote, color = LocalMuted.current, textDecoration = TextDecoration.LineThrough)
            Text("→ $to", style = IosText.footnote)
        }
    }
}

@Composable
private fun InstructionsChange(change: ToolCard.SettingsChange.Change) {
    var open by remember { mutableStateOf(false) }
    Column {
        Text(stringResource(R.string.settings_changed_instructions), style = IosText.footnote, color = LocalMuted.current)
        TextButton(onClick = { open = !open }, modifier = Modifier.testTag("settings-change-toggle")) {
            Text(stringResource(if (open) R.string.settings_changed_hide else R.string.settings_changed_show))
        }
        if (open) {
            val removed = stringResource(R.string.settings_changed_removed)
            val added = stringResource(R.string.settings_changed_added)
            Column(Modifier.horizontalScroll(rememberScrollState()).testTag("settings-change-diff")) {
                remember(change) { DiffLine.between(change.from, change.to) }.forEach { line ->
                    val (gutter, spoken, tint) = when (line.kind) {
                        DiffLine.Kind.Removed -> Triple("−", removed, MaterialTheme.colorScheme.error)
                        DiffLine.Kind.Added -> Triple("+", added, MaterialTheme.colorScheme.primary)
                        DiffLine.Kind.Same -> Triple(" ", "", LocalMuted.current)
                    }
                    Row(Modifier.semantics(mergeDescendants = true) { if (spoken.isNotEmpty()) contentDescription = "$spoken: ${line.text}" }) {
                        Text(gutter, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = tint)
                        Text(" " + line.text, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall, color = tint)
                    }
                }
            }
        }
    }
}
