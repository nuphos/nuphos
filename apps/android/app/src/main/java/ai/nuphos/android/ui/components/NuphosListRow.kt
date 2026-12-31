package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosListRow] is laid out from: an iOS inset-grouped list row. */
object NuphosListRowDefaults {
    /** iOS's minimum row height. */
    val MinHeight: Dp = 44.dp
    val ContentPadding = PaddingValues(horizontal = 16.dp, vertical = 11.dp)
    /** The gap between the leading icon, the text, and the trailing content. */
    val Spacing: Dp = 12.dp
    /** The gap between the headline and the supporting line. */
    val LineSpacing: Dp = 2.dp
}

/**
 * A list row drawn like an iOS list row, with the same slots as Material's `ListItem` so a screen
 * moves over by a rename: [headlineContent] in body text and the primary ink, [supportingContent]
 * under it in subheadline and the secondary ink, [leadingContent] and [trailingContent] on either
 * side, centered. The row has no fill of its own, so it takes the list's; make it tappable through
 * [modifier]. A slot that sets its own color, as a destructive row does, keeps it.
 */
@Composable
fun NuphosListRow(
    headlineContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    supportingContent: (@Composable () -> Unit)? = null,
    leadingContent: (@Composable () -> Unit)? = null,
    trailingContent: (@Composable () -> Unit)? = null,
) {
    val colors = NuphosTheme.colors
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = NuphosListRowDefaults.MinHeight)
            .padding(NuphosListRowDefaults.ContentPadding),
        horizontalArrangement = Arrangement.spacedBy(NuphosListRowDefaults.Spacing),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leadingContent != null) {
            CompositionLocalProvider(LocalContentColor provides colors.textSecondary) { leadingContent() }
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(NuphosListRowDefaults.LineSpacing)) {
            CompositionLocalProvider(LocalContentColor provides colors.textPrimary, LocalTextStyle provides IosText.body) {
                headlineContent()
            }
            if (supportingContent != null) {
                CompositionLocalProvider(LocalContentColor provides colors.textSecondary, LocalTextStyle provides IosText.subheadline) {
                    supportingContent()
                }
            }
        }
        if (trailingContent != null) {
            CompositionLocalProvider(LocalContentColor provides colors.textTertiary, LocalTextStyle provides IosText.subheadline) {
                trailingContent()
            }
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosListRowPreview() {
    NuphosTheme(darkTheme = false) {
        Column {
            NuphosListRow(headlineContent = { Text("octocat") }, supportingContent = { Text("Personal workspace") })
            NuphosListRow(headlineContent = { Text("Bot avatars") }, trailingContent = { NuphosSwitch(checked = true, onCheckedChange = {}) })
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosListRowDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Column {
            NuphosListRow(headlineContent = { Text("octocat") }, supportingContent = { Text("Personal workspace") })
            NuphosListRow(headlineContent = { Text("Bot avatars") }, trailingContent = { NuphosSwitch(checked = false, onCheckedChange = {}) })
        }
    }
}
