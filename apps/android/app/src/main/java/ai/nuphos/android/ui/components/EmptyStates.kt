package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosRadius
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** iOS `.title3` semibold (20) and `.callout` (16), the two lines of an empty page. */
private val EmptyTitle = TextStyle(fontSize = 20.sp, lineHeight = 25.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
private val EmptyMessage = TextStyle(fontSize = 16.sp, lineHeight = 21.sp, textAlign = TextAlign.Center)

/**
 * iOS `PageEmptyState` (Theme.swift): the tab's icon at 32dp in the muted colour, a title3 title in
 * the heading colour and a callout message in the body colour, 16dp apart, at most 400dp wide.
 */
@Composable
fun PageEmptyState(
    @DrawableRes icon: Int,
    title: String,
    message: String,
    modifier: Modifier = Modifier,
    tag: String = "page.empty",
    actions: (@Composable () -> Unit)? = null,
) {
    EmptyColumn(modifier.testTag(tag)) {
        Icon(painterResource(icon), null, Modifier.size(32.dp), tint = LocalMuted.current)
        EmptyLines(title, message)
        actions?.invoke()
    }
}

/**
 * iOS `SetupEmptyState` (Theme.swift): the Nuphos mark at 40dp, a title, a message and a filled action
 * (`DesignPrimaryButtonStyle`: 48dp tall, 16dp sides, radius 10, callout medium on the heading fill) 4dp lower.
 */
@Composable
fun SetupEmptyState(title: String, message: String, action: String, onAction: () -> Unit, modifier: Modifier = Modifier,
    tag: String = "setup.empty") {
    EmptyColumn(modifier.testTag(tag)) {
        Image(painterResource(R.drawable.nuphos_icon), null, Modifier.size(40.dp))
        EmptyLines(title, message)
        Button(onClick = onAction, modifier = Modifier.padding(top = 4.dp).heightIn(min = 48.dp).testTag("$tag.action"),
            shape = NuphosRadius.button, contentPadding = PaddingValues(horizontal = 16.dp),
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.primary,
                contentColor = LocalChatCanvas.current)) {
            Text(action, fontSize = 16.sp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
private fun EmptyColumn(modifier: Modifier, content: @Composable () -> Unit) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 400.dp).padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(16.dp)) { content() }
    }
}

@Composable
private fun EmptyLines(title: String, message: String) {
    Text(title, style = EmptyTitle, color = MaterialTheme.colorScheme.primary)
    Text(message, style = EmptyMessage, color = MaterialTheme.colorScheme.secondary)
}

/** Something that could not be read, and what to do about it: one muted line over its [actions]. */
@Composable
internal fun PageLoadFailure(message: String, modifier: Modifier = Modifier, tag: String = "page.failed", actions: @Composable RowScope.() -> Unit = {}) {
    Column(modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(14.dp, Alignment.CenterVertically)) {
        Text(message, Modifier.testTag(tag), style = IosText.subheadline, color = NuphosTheme.colors.textTertiary, textAlign = TextAlign.Center)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), content = actions)
    }
}
