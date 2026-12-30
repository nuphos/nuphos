package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The height of [NuphosTitleCapsule] at the default font size; larger text grows it. */
val NuphosTitleCapsuleHeight: Dp = 44.dp

/** iOS `caption2`: 11. The second line of a [NuphosTitleCapsule]. */
val NuphosTitleCapsuleSubtitle = TextStyle(fontSize = 11.sp, lineHeight = 13.sp)

/**
 * A chat's face and name on a capsule (ChannelView.swift `header`), shared by a Bot's, a group's and a Task's bar.
 * [leading] is the 32dp face and [subtitle] the optional second line. The face and name are one button;
 * [trailing] adds a second tap zone on the same capsule, as a Bot's inbox count does.
 */
@Composable
fun NuphosTitleCapsule(
    title: String,
    leading: @Composable () -> Unit,
    enabled: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    buttonModifier: Modifier = Modifier,
    onClickLabel: String? = null,
    end: Dp = 16.dp,
    subtitle: (@Composable () -> Unit)? = null,
    trailing: @Composable RowScope.() -> Unit = {},
) {
    Surface(modifier = modifier, shape = CircleShape, color = MaterialTheme.colorScheme.surface,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.primary.copy(alpha = 0.08f))) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // The name gives way to [trailing], which is measured first: a long name or a large font can't push it off.
            Row(Modifier.weight(1f, fill = false).heightIn(min = NuphosTitleCapsuleHeight)
                .clickable(enabled = enabled, onClickLabel = onClickLabel, role = Role.Button, onClick = onClick)
                .then(buttonModifier).padding(start = 6.dp, end = end),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                leading()
                Column {
                    Text(title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = IosText.footnote,
                        fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
                    subtitle?.invoke()
                }
            }
            trailing()
        }
    }
}
