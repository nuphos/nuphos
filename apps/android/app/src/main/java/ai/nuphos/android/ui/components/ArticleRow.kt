package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** One article in a card of them: title, summary and date, with a dot spoken as [unreadLabel] while it is new. */
@Composable
internal fun ArticleRow(
    title: AnnotatedString,
    summary: AnnotatedString,
    date: String,
    unreadLabel: String?,
    first: Boolean,
    last: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = NuphosTheme.colors
    val type = NuphosTheme.type
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val top = if (first) 26.dp else 0.dp
    val bottom = if (last) 26.dp else 0.dp
    // Two lines each, and more once the system text is large enough that two hold only a few words.
    val lines = if (LocalDensity.current.fontScale >= 1.5f) 6 else 2
    Row(
        modifier.fillMaxWidth()
            .clip(RoundedCornerShape(top, top, bottom, bottom))
            .background(if (pressed || focused) colors.sunken else colors.sheet)
            .clickable(source, indication = null, role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp).padding(start = 14.dp, end = 16.dp, top = 12.dp, bottom = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        // Level with the middle of the title's first line at every text size: half a capital letter above its baseline.
        val halfCapital = with(LocalDensity.current) { (type.bodyLarge.fontSize * 0.35f).roundToPx() }
        Box(Modifier.alignBy { it.measuredHeight / 2 + halfCapital }.size(UnreadDotSize)) {
            if (unreadLabel != null) UnreadDot(Modifier.semantics { contentDescription = unreadLabel }.testTag("article-unread"))
        }
        Column(Modifier.weight(1f).alignByBaseline()) {
            BasicText(title, style = type.bodyLarge.copy(fontWeight = FontWeight.SemiBold, color = colors.textPrimary),
                maxLines = lines, overflow = TextOverflow.Ellipsis)
            if (summary.isNotBlank()) BasicText(summary, Modifier.padding(top = 3.dp),
                style = type.bodyMedium.copy(color = colors.textSecondary), maxLines = lines, overflow = TextOverflow.Ellipsis)
            BasicText(date, Modifier.padding(top = 5.dp), style = type.bodySmall.copy(color = colors.textTertiary))
        }
    }
}
