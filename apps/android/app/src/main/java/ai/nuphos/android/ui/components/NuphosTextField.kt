package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosTextField] is built from, taken from the fields on iOS's login screen. */
object NuphosTextFieldDefaults {
    /** The field's height at least. */
    val MinHeight: Dp = 52.dp
    val HorizontalPadding: Dp = 16.dp
    /** The space between the label and the field, and between the field and its supporting text. */
    val LabelSpacing: Dp = 8.dp
    val IconSpacing: Dp = 12.dp
    /** The field's corner radius, a little rounder than a button's. */
    val Shape = RoundedCornerShape(12.dp)
    /**
     * The width of the ring around the field. It marks the focused field (iOS has none; Android needs one to
     * show where typing goes) and a field in error, whose ring is always shown.
     */
    val BorderWidth: Dp = 1.5.dp

    /** The label above the field: subheadline, medium weight. */
    val LabelStyle: TextStyle = IosText.subheadline.copy(fontWeight = FontWeight.Medium)
    val TextStyle: TextStyle = IosText.body
    val SupportingTextStyle: TextStyle = IosText.footnote

    /** The field's fill: the surface a field sits on, sunken once it is disabled. */
    @Composable
    fun containerColor(enabled: Boolean): Color =
        if (enabled) NuphosTheme.colors.sheet else NuphosTheme.colors.sunken

    /** The text's color. */
    @Composable
    fun textColor(enabled: Boolean): Color =
        if (enabled) NuphosTheme.colors.textPrimary else NuphosTheme.colors.textTertiary

    /** The ring's color, or null when the field has none: a field in error shows its ring all the time. */
    @Composable
    fun borderColor(focused: Boolean, isError: Boolean): Color? = when {
        isError -> NuphosTheme.colors.danger
        focused -> NuphosTheme.colors.actionPrimary
        else -> null
    }

    /** The supporting text's color. */
    @Composable
    fun supportingColor(isError: Boolean): Color =
        if (isError) NuphosTheme.colors.danger else NuphosTheme.colors.textTertiary
}

/**
 * A single-line (or [singleLine] = false, multi-line) text field on the surface color, as the fields
 * on iOS's login screen: an optional [label] above, the field with its [placeholder], and optional
 * [supportingText] below, which turns red with [isError]. [leadingIcon] and [trailingIcon] get the muted
 * text color ([NuphosTheme.colors]'s `textTertiary`) to tint with, whatever the field's own text color.
 *
 * The field fills the width it is offered, so give it a `Modifier.width` to make it narrower. A field in
 * error tells a screen reader its [supportingText], or "Invalid input" when it has none.
 *
 * Label and supporting text are part of the field for a screen reader. Built on Compose foundation's
 * `BasicTextField` and [NuphosTheme] only.
 */
@Composable
fun NuphosTextField(
    value: String,
    onValueChange: (String) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    readOnly: Boolean = false,
    label: String? = null,
    placeholder: String? = null,
    supportingText: String? = null,
    isError: Boolean = false,
    singleLine: Boolean = true,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default,
    visualTransformation: VisualTransformation = VisualTransformation.None,
    leadingIcon: (@Composable (tint: Color) -> Unit)? = null,
    trailingIcon: (@Composable (tint: Color) -> Unit)? = null,
    interactionSource: MutableInteractionSource? = null,
) {
    val source = interactionSource ?: remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    val invalidInput = stringResource(R.string.nuphos_field_invalid_input)
    val textColor = NuphosTextFieldDefaults.textColor(enabled)
    val borderColor = NuphosTextFieldDefaults.borderColor(focused, isError)
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.semantics { if (isError) error(supportingText ?: invalidInput) },
        enabled = enabled,
        readOnly = readOnly,
        textStyle = NuphosTextFieldDefaults.TextStyle.copy(color = textColor),
        cursorBrush = SolidColor(NuphosTheme.colors.actionPrimary),
        keyboardOptions = keyboardOptions,
        keyboardActions = keyboardActions,
        singleLine = singleLine,
        visualTransformation = visualTransformation,
        interactionSource = source,
        decorationBox = { innerTextField ->
            // The label and supporting text are drawn inside the decoration so they merge into the field's
            // semantics, as they do in Material: a screen reader reads them with it, and a tap on the
            // label focuses it.
            Column(verticalArrangement = Arrangement.spacedBy(NuphosTextFieldDefaults.LabelSpacing)) {
                if (label != null) {
                    BasicText(
                        text = label,
                        style = NuphosTextFieldDefaults.LabelStyle.copy(color = NuphosTheme.colors.textPrimary),
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(NuphosTextFieldDefaults.Shape)
                        .background(NuphosTextFieldDefaults.containerColor(enabled))
                        .then(
                            if (borderColor != null) {
                                Modifier.border(NuphosTextFieldDefaults.BorderWidth, borderColor, NuphosTextFieldDefaults.Shape)
                            } else {
                                Modifier
                            },
                        )
                        .defaultMinSize(minHeight = NuphosTextFieldDefaults.MinHeight)
                        .padding(horizontal = NuphosTextFieldDefaults.HorizontalPadding),
                    horizontalArrangement = Arrangement.spacedBy(NuphosTextFieldDefaults.IconSpacing),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    leadingIcon?.invoke(NuphosTheme.colors.textTertiary)
                    Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (value.isEmpty() && placeholder != null) {
                            BasicText(
                                text = placeholder,
                                style = NuphosTextFieldDefaults.TextStyle.copy(color = NuphosTheme.colors.textTertiary),
                            )
                        }
                        innerTextField()
                    }
                    trailingIcon?.invoke(NuphosTheme.colors.textTertiary)
                }
                if (supportingText != null) {
                    BasicText(
                        text = supportingText,
                        style = NuphosTextFieldDefaults.SupportingTextStyle.copy(color = NuphosTextFieldDefaults.supportingColor(isError)),
                    )
                }
            }
        },
    )
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2, widthDp = 360)
@Composable
private fun NuphosTextFieldPreview() {
    NuphosTheme(darkTheme = false) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            var email by remember { mutableStateOf("") }
            NuphosTextField(email, { email = it }, label = "Email address", placeholder = "you@example.com")
            NuphosTextField("name@example.com", {}, label = "Email address")
            NuphosTextField("name@example", {}, label = "Email address", isError = true, supportingText = "Enter a full email address")
            NuphosTextField("Locked", {}, label = "Workspace", enabled = false)
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312, widthDp = 360)
@Composable
private fun NuphosTextFieldDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            NuphosTextField("", {}, label = "Email address", placeholder = "you@example.com")
            NuphosTextField("name@example", {}, label = "Email address", isError = true, supportingText = "Enter a full email address")
        }
    }
}
