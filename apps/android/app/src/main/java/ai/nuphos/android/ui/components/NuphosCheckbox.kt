package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** The numbers [NuphosCheckbox] is drawn from: iOS's 20pt `checkmark.circle.fill` and `circle` (`CredentialPickerSheet`). */
object NuphosCheckboxDefaults {
    val Size: Dp = 22.dp
    /** The width of the empty circle's ring. */
    val RingWidth: Dp = 1.5.dp
    /** The width of the check's stroke. */
    val CheckWidth: Dp = 2.dp
    const val DisabledAlpha = 0.5f
}

/**
 * A multiple-choice mark drawn like iOS's picker rows: a filled ink circle with a check when
 * [checked], an empty muted ring when not. With [onCheckedChange] null it only shows the state, for a
 * row that toggles as a whole.
 */
@Composable
fun NuphosCheckbox(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val toggle = if (onCheckedChange != null) {
        Modifier.toggleable(value = checked, enabled = enabled, role = Role.Checkbox, indication = null,
            interactionSource = null, onValueChange = onCheckedChange)
    } else Modifier
    CheckCircle(checked, enabled, modifier.then(toggle))
}

/**
 * A single-choice mark, drawn the same way as [NuphosCheckbox], as iOS marks the chosen option with
 * a check rather than a radio dot. With [onClick] null the row around it does the choosing.
 */
@Composable
fun NuphosRadioButton(
    selected: Boolean,
    onClick: (() -> Unit)?,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val select = if (onClick != null) {
        Modifier.selectable(selected = selected, enabled = enabled, role = Role.RadioButton, indication = null,
            interactionSource = null, onClick = onClick)
    } else Modifier
    CheckCircle(selected, enabled, modifier.then(select))
}

@Composable
private fun CheckCircle(on: Boolean, enabled: Boolean, modifier: Modifier) {
    val fill = NuphosTheme.colors.actionPrimary
    val mark = NuphosTheme.colors.textInverse
    val ring = NuphosTheme.colors.textTertiary
    Canvas(modifier.alpha(if (enabled) 1f else NuphosCheckboxDefaults.DisabledAlpha).size(NuphosCheckboxDefaults.Size)) {
        if (on) {
            drawCircle(fill)
            drawCheck(mark)
        } else {
            val width = NuphosCheckboxDefaults.RingWidth.toPx()
            drawCircle(ring, radius = (size.minDimension - width) / 2, style = Stroke(width))
        }
    }
}

private fun DrawScope.drawCheck(color: Color) {
    val s = size.minDimension
    val path = Path().apply {
        moveTo(s * 0.29f, s * 0.52f)
        lineTo(s * 0.44f, s * 0.66f)
        lineTo(s * 0.72f, s * 0.36f)
    }
    drawPath(path, color, style = Stroke(NuphosCheckboxDefaults.CheckWidth.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
}

@Preview(showBackground = true, backgroundColor = 0xFFF5F4F2)
@Composable
private fun NuphosCheckboxPreview() {
    NuphosTheme(darkTheme = false) {
        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosCheckbox(checked = true, onCheckedChange = {})
            NuphosCheckbox(checked = false, onCheckedChange = {})
            NuphosRadioButton(selected = true, onClick = {}, enabled = false)
        }
    }
}

@Preview(showBackground = true, backgroundColor = 0xFF141312)
@Composable
private fun NuphosCheckboxDarkPreview() {
    NuphosTheme(darkTheme = true) {
        Row(Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosCheckbox(checked = true, onCheckedChange = {})
            NuphosCheckbox(checked = false, onCheckedChange = {})
        }
    }
}
