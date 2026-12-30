package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.progressSemantics
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.unit.dp

private const val SPOKES = 8

/** iOS's `ProgressView()` (muted by default, or the caller's colour); the size is the caller's, 20dp otherwise: eight spokes at 20dp, the brightest one going round. */
@Composable
internal fun NuphosSpinner(modifier: Modifier = Modifier, color: Color = Color.Unspecified) {
    val color = color.takeOrElse { NuphosTheme.colors.textTertiary }
    val turn by rememberInfiniteTransition(label = "spinner").animateFloat(0f, SPOKES.toFloat(),
        infiniteRepeatable(tween(800, easing = LinearEasing)), label = "spinner-turn")
    Canvas(modifier.progressSemantics().size(20.dp)) {
        val lead = turn.toInt() % SPOKES
        repeat(SPOKES) { spoke ->
            val behind = (lead - spoke + SPOKES) % SPOKES
            rotate(spoke * 360f / SPOKES) {
                drawLine(color.copy(alpha = color.alpha * (1f - behind * 0.1f)), Offset(center.x, size.height * 0.06f),
                    Offset(center.x, size.height * 0.3f), strokeWidth = size.width * 0.12f, cap = StrokeCap.Round)
            }
        }
    }
}
