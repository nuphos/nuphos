package ai.nuphos.android.ui.theme

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.node.DelegatableNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.invalidateDraw
import kotlinx.coroutines.launch

/**
 * The press feedback [NuphosTheme] gives every `clickable` that doesn't pick its own: the row
 * darkens a little while it is held, as an iOS list row highlights, instead of Material's ripple.
 * [color] is the ink laid over it, at [PressedAlpha] when fully pressed.
 */
class NuphosPressIndication(private val color: Color) : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = PressNode(interactionSource, color)

    override fun equals(other: Any?): Boolean = other is NuphosPressIndication && other.color == color

    override fun hashCode(): Int = color.hashCode()

    companion object {
        /** How strong the highlight is while held. */
        const val PressedAlpha = 0.08f
        /** How long the highlight takes to fade out once released; it shows at once when pressed. */
        const val FadeOutMillis = 150
    }
}

private class PressNode(private val source: InteractionSource, private val color: Color) : Modifier.Node(), DrawModifierNode {
    private val alpha = Animatable(0f)

    override fun onAttach() {
        coroutineScope.launch {
            var pressed = 0
            source.interactions.collect { interaction ->
                when (interaction) {
                    is PressInteraction.Press -> pressed++
                    is PressInteraction.Release, is PressInteraction.Cancel -> pressed = (pressed - 1).coerceAtLeast(0)
                }
                launch {
                    if (pressed > 0) alpha.snapTo(NuphosPressIndication.PressedAlpha)
                    else alpha.animateTo(0f, tween(NuphosPressIndication.FadeOutMillis))
                }
            }
        }
        coroutineScope.launch {
            androidx.compose.runtime.snapshotFlow { alpha.value }.collect { invalidateDraw() }
        }
    }

    override fun ContentDrawScope.draw() {
        drawContent()
        if (alpha.value > 0f) drawRect(color.copy(alpha = alpha.value))
    }
}
