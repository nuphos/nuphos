package ai.nuphos.android.ui.theme

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.SpringSpec
import androidx.compose.animation.core.spring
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
}
