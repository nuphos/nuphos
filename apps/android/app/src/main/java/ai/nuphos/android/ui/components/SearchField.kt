package ai.nuphos.android.ui.components

import androidx.compose.ui.res.painterResource
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R

@Composable
fun SearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    onCancel: () -> Unit,
) {
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val ink = MaterialTheme.colorScheme.onSurface
        val muted = ai.nuphos.android.ui.theme.LocalMuted.current
        // SwiftUI's search bar: a filled capsule with the glass, the text and a clear glyph.
        BasicTextField(
            value = value,
            onValueChange = onValueChange,
            modifier = Modifier.weight(1f).focusRequester(focus),
            textStyle = ai.nuphos.android.ui.theme.IosText.body.copy(color = ink),
            cursorBrush = SolidColor(ink),
            singleLine = true,
            decorationBox = { field ->
                Row(
                    Modifier.clip(CircleShape).background(ink.copy(alpha = 0.06f)).heightIn(min = 44.dp).padding(start = 14.dp, end = 2.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(painterResource(R.drawable.members_search), contentDescription = null, tint = muted, modifier = Modifier.size(18.dp))
                    Box(Modifier.weight(1f)) {
                        if (value.isEmpty()) Text(placeholder, style = ai.nuphos.android.ui.theme.IosText.body, color = muted, maxLines = 1)
                        field()
                    }
                    if (value.isNotEmpty()) {
                        NuphosTapIcon(onClick = { onValueChange("") }) {
                            Icon(painterResource(R.drawable.dock_lucide_x), contentDescription = stringResource(R.string.shell_clear), tint = muted, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            },
        )
        NuphosTextButton(onClick = onCancel) { Text(stringResource(R.string.cancel)) }
    }
}
