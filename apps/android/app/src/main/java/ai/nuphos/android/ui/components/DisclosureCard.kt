package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp

/** A card of one row that opens a page. While [unreadLabel] is set the row has a dot, and is spoken as that label. */
@Composable
internal fun DisclosureCard(
    label: String,
    @DrawableRes icon: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    unreadLabel: String? = null,
) {
    val colors = NuphosTheme.colors
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val focused by source.collectIsFocusedAsState()
    val mirror = if (LocalLayoutDirection.current == LayoutDirection.Rtl) -1f else 1f
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp))
            .background(if (pressed || focused) colors.sunken else colors.sheet)
            .clickable(source, indication = null, role = Role.Button, onClick = onClick)
            .heightIn(min = 51.5.dp).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(painterResource(icon), null, Modifier.padding(start = 4.dp, end = 20.dp).size(16.dp),
            colorFilter = ColorFilter.tint(colors.textPrimary))
        BasicText(label,
            Modifier.weight(1f).then(if (unreadLabel == null) Modifier else Modifier.semantics { contentDescription = unreadLabel }),
            style = NuphosTheme.type.bodyLarge.copy(color = colors.textPrimary))
        if (unreadLabel != null) UnreadDot(Modifier.padding(start = 8.dp))
        Image(painterResource(R.drawable.chats_lucide_chevron_right), null,
            Modifier.padding(start = 8.dp).size(18.dp).scale(scaleX = mirror, scaleY = 1f),
            colorFilter = ColorFilter.tint(colors.textTertiary))
    }
}
