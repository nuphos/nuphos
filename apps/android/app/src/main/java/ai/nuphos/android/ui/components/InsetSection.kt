package ai.nuphos.android.ui.components

import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.layout.Box
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** SwiftUI's inset-grouped `List` and `Form`, as the Account pages on iOS use them; points as dp. */
internal object InsetSectionDefaults {
    val Margin = 16.dp
    val Inset = 20.dp
    val RowMinHeight = 51.5.dp
    val SectionSpacing = 25.dp
    val CardShape = RoundedCornerShape(26.dp)
}

/** A `Section`: an optional header, the rows on one card, and an optional footer under it. */
@Composable
internal fun InsetSection(
    header: String? = null,
    footer: String? = null,
    footerTag: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column {
        if (header != null) Text(
            header,
            Modifier.padding(start = InsetSectionDefaults.Inset, end = InsetSectionDefaults.Inset, bottom = 8.dp).semantics { heading() },
            style = IosText.headline,
            color = LocalMuted.current,
        )
        Surface(shape = InsetSectionDefaults.CardShape, color = MaterialTheme.colorScheme.surface) {
            Column(Modifier.fillMaxWidth(), content = content)
        }
        if (footer != null) Text(
            footer,
            Modifier.padding(start = InsetSectionDefaults.Inset, end = InsetSectionDefaults.Inset, top = 10.dp)
                .then(if (footerTag != null) Modifier.testTag(footerTag) else Modifier),
            style = IosText.footnote,
            color = LocalMuted.current,
        )
    }
}

@Composable
internal fun InsetDivider() =
    HorizontalDivider(Modifier.padding(horizontal = InsetSectionDefaults.Inset), thickness = 0.5.dp, color = IosColor.separator)

/** A row of a section: at least a list row tall, its content in a line. */
@Composable
internal fun InsetRow(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier.fillMaxWidth().heightIn(min = InsetSectionDefaults.RowMinHeight)
            .padding(horizontal = InsetSectionDefaults.Inset, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        content = content,
    )
}

/** `LabeledContent`: the name at the start, its value muted at the end. */
@Composable
internal fun InsetValueRow(label: String, value: String) {
    InsetRow(Modifier.semantics(mergeDescendants = true) {}) {
        Text(label, Modifier.weight(1f), style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
        Text(value, style = IosText.body, color = LocalMuted.current)
    }
}

/** A whole-row button, as a `Button` row in an iOS List. */
@Composable
internal fun InsetActionRow(
    label: String,
    color: Color,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    inset: Dp = InsetSectionDefaults.Inset,
    onClick: () -> Unit,
) {
    Text(
        label,
        modifier.fillMaxWidth().heightIn(min = InsetSectionDefaults.RowMinHeight)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .wrapContentHeight().padding(horizontal = inset).alpha(if (enabled) 1f else 0.4f),
        style = IosText.body,
        color = color,
    )
}

/** A `TextField` row of a `Form`: no box of its own, the placeholder names it. */
@Composable
internal fun InsetTextFieldRow(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
) {
    BasicTextField(
        value, onValueChange,
        modifier.fillMaxWidth().semantics { contentDescription = placeholder },
        enabled = enabled,
        singleLine = true,
        keyboardOptions = keyboardOptions,
        textStyle = IosText.body.copy(color = MaterialTheme.colorScheme.onSurface),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
        decorationBox = { field ->
            Box(
                Modifier.fillMaxWidth().heightIn(min = InsetSectionDefaults.RowMinHeight)
                    .padding(horizontal = InsetSectionDefaults.Inset),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (value.isEmpty()) Text(placeholder, style = IosText.body, color = LocalMuted.current)
                field()
            }
        },
    )
}
