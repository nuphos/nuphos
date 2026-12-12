package ai.nuphos.android.ui.theme

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.VisibilityThreshold
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.IntSize
import kotlin.math.PI

/**
 * Shared motion: springs without bounce, named by the time they take to settle. Compose scales them by the
 * system animator scale, so "Remove animations" makes them instant.
 */
object NuphosMotion {
    /** Content arriving, or a part growing inside its row. */
    const val CONTENT = 200
    /** A surface changing size. */
    const val RESIZE = 260
    /** A surface growing out of the control that opened it. */
    const val GROW = 380

    fun <T> settle(millis: Int): SpringSpec<T> = spring(Spring.DampingRatioNoBouncy, stiffness(millis))

    /** The stiffness whose undamped period is [millis]: without bounce, the spring is within 1% of rest by then. */
    internal fun stiffness(millis: Int): Float = (2 * PI * 1000 / millis).let { it * it }.toFloat()

    /** A fold, an agent's message or an answered card settles in about this long. */
    const val FOLD_SETTLE = CONTENT
    /** A long message opening with "Show more" settles a little slower. */
    const val BUBBLE_SETTLE = 300
    /** A disclosure chevron's quarter turn. */
    const val CHEVRON = 200
    /** A menu opening or closing. */
    const val MENU = 150
    /** A fold with more rows than this opens and closes at once: growing a long list reads as lag. */
    const val LONG_FOLD_ROWS = 20
    /** Quick off the mark and settling at the end, for what arrives. */
    val easeOut: Easing = CubicBezierEasing(0f, 0f, 0.2f, 1f)
    /** Slow to leave and then gone, for what goes. */
    val easeIn: Easing = CubicBezierEasing(0.4f, 0f, 1f, 1f)
}

/**
 * The stiffness of a spring with no bounce that ends [settleMillis] after it starts, within 0.1 % of its travel.
 * Such a spring is that close once its natural frequency times the time reaches about 9.23.
 */
internal fun settleStiffness(settleMillis: Int): Float {
    val frequency = SETTLED_FREQUENCY_TIME / (settleMillis / 1000f)
    return frequency * frequency
}

private const val SETTLED_FREQUENCY_TIME = 9.233f

/** A spring with no bounce that settles in about [settleMillis]. */
fun <T> settleSpring(settleMillis: Int = NuphosMotion.FOLD_SETTLE, visibilityThreshold: T? = null): SpringSpec<T> =
    spring(Spring.DampingRatioNoBouncy, settleStiffness(settleMillis), visibilityThreshold)

/** A chevron's turn: [NuphosMotion.CHEVRON] ms on the ease-out. */
fun <T> chevronSpec(): FiniteAnimationSpec<T> = tween(NuphosMotion.CHEVRON, easing = NuphosMotion.easeOut)

/**
 * Grows and shrinks with the content on the settle spring, only while [enabled]. A row that fills the width takes
 * it before this, so a new width (a turned phone) lands at once and only the height moves.
 */
fun Modifier.foldSize(enabled: Boolean, settleMillis: Int = NuphosMotion.FOLD_SETTLE): Modifier =
    if (enabled) animateContentSize(settleSpring(settleMillis, IntSize.VisibilityThreshold)) else this

/**
 * A fold's content. It grows down from the header above it and fades in on the settle spring, so the header
 * stays put, and closes the same way back. An [instant] fold opens and closes at once.
 */
@Composable
fun Fold(open: Boolean, modifier: Modifier = Modifier, instant: Boolean = false, content: @Composable () -> Unit) {
    val size = settleSpring(visibilityThreshold = IntSize.VisibilityThreshold)
    AnimatedVisibility(
        visible = open,
        modifier = modifier,
        enter = if (instant) EnterTransition.None else expandVertically(size, expandFrom = Alignment.Top) + fadeIn(settleSpring()),
        exit = if (instant) ExitTransition.None else shrinkVertically(size, shrinkTowards = Alignment.Top) + fadeOut(settleSpring()),
        label = "fold",
    ) { content() }
}

/**
 * Times a Material menu's own fade and scale from its anchor: [NuphosMotion.MENU] ms, easing out as it opens
 * and in as it closes. The menu takes its timing from the motion scheme, so the scheme around it follows suit.
 */
@Composable
fun MenuMotion(expanded: Boolean, content: @Composable () -> Unit) {
    val scheme = remember(expanded) { menuMotionScheme(expanded) }
    MaterialTheme(MaterialTheme.colorScheme, scheme, MaterialTheme.shapes, MaterialTheme.typography, content)
}

/** Every spec of the scheme is the menu's timing for that direction. */
internal fun menuMotionScheme(expanded: Boolean): MotionScheme =
    TimedMotionScheme(NuphosMotion.MENU, if (expanded) NuphosMotion.easeOut else NuphosMotion.easeIn)

private class TimedMotionScheme(private val millis: Int, private val easing: Easing) : MotionScheme {
    private fun <T> timed(): FiniteAnimationSpec<T> = tween(millis, easing = easing)
    override fun <T> defaultSpatialSpec(): FiniteAnimationSpec<T> = timed()
    override fun <T> fastSpatialSpec(): FiniteAnimationSpec<T> = timed()
    override fun <T> slowSpatialSpec(): FiniteAnimationSpec<T> = timed()
    override fun <T> defaultEffectsSpec(): FiniteAnimationSpec<T> = timed()
    override fun <T> fastEffectsSpec(): FiniteAnimationSpec<T> = timed()
    override fun <T> slowEffectsSpec(): FiniteAnimationSpec<T> = timed()
}
