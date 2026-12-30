package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp

private val FieldShape = RoundedCornerShape(12.dp)

/**
 * A field in iOS's manner, taking the same slots as Material's `OutlinedTextField`: the label above,
 * a filled box with no outline unless it has focus or an error, and the help text below. The fill is a
 * wash of the ink, so it shows on a sheet, a dialog and the canvas alike.
 */
@Composable
internal fun NuphosFormField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    readOnly: Boolean = false,
    label: (@Composable () -> Unit)? = null,
    placeholder: (@Composable () -> Unit)? = null,
    leadingIcon: (@Composable () -> Unit)? = null,
    trailingIcon: (@Composable () -> Unit)? = null,
    supportingText: (@Composable () -> Unit)? = null,
    isError: Boolean = false,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    singleLine: Boolean = false,
    maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    minLines: Int = 1,
    textStyle: androidx.compose.ui.text.TextStyle = IosText.body,
    /** What a screen reader says is wrong while [isError]; "Invalid input" when null. */
    errorMessage: String? = null,
) {
    val spokenError = errorMessage ?: stringResource(R.string.nuphos_field_invalid_input)
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    val ink = MaterialTheme.colorScheme.onSurface
    val muted = LocalMuted.current
    val ring = if (isError) IosColor.destructive else if (focused) ink.copy(alpha = 0.5f) else null
    BasicTextField(
        value, onValueChange,
        modifier.semantics { if (isError) error(spokenError) },
        enabled = enabled,
        readOnly = readOnly,
        textStyle = textStyle.copy(color = if (enabled) ink else muted),
        cursorBrush = SolidColor(ink),
        visualTransformation = visualTransformation,
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        singleLine = singleLine,
        maxLines = maxLines,
        minLines = minLines,
        interactionSource = source,
        decorationBox = { field ->
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (label != null) Styled(IosText.subheadline, ink, label)
                Row(
                    Modifier.clip(FieldShape).background(ink.copy(alpha = 0.06f))
                        .then(if (ring != null) Modifier.border(1.5.dp, ring, FieldShape) else Modifier)
                        .defaultMinSize(minWidth = 240.dp, minHeight = 52.dp)
                        .padding(start = if (leadingIcon == null) 16.dp else 12.dp, end = if (trailingIcon == null) 16.dp else 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (leadingIcon != null) CompositionLocalProvider(LocalContentColor provides muted, content = leadingIcon)
                    Box(Modifier.weight(1f).padding(vertical = 14.dp)) {
                        if (value.isEmpty() && placeholder != null) Styled(textStyle, muted, placeholder)
                        field()
                    }
                    trailingIcon?.invoke()
                }
                if (supportingText != null) Styled(IosText.footnote, if (isError) IosColor.destructive else muted, supportingText)
            }
        },
    )
}

@Composable
private fun Styled(style: androidx.compose.ui.text.TextStyle, color: androidx.compose.ui.graphics.Color, content: @Composable () -> Unit) =
    CompositionLocalProvider(LocalContentColor provides color, LocalTextStyle provides style, content = content)

/** SwiftUI's `.bordered` button: a grey capsule with no outline. */
@Composable
internal fun NuphosTonalButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    shape: androidx.compose.ui.graphics.Shape = androidx.compose.foundation.shape.CircleShape,
    colors: androidx.compose.material3.ButtonColors? = null,
    contentPadding: androidx.compose.foundation.layout.PaddingValues = ButtonDefaults.ContentPadding,
    content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit,
) {
    val ink = MaterialTheme.colorScheme.onSurface
    NuphosFilledButton(
        onClick, modifier, enabled, shape,
        colors = colors ?: ButtonDefaults.buttonColors(
            containerColor = ink.copy(alpha = 0.08f), contentColor = ink,
            disabledContainerColor = ink.copy(alpha = 0.05f), disabledContentColor = ink.copy(alpha = 0.38f),
        ),
        contentPadding = contentPadding,
        content = content,
    )
}
