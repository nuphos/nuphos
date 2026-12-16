package ai.nuphos.android

import ai.nuphos.android.ui.theme.NuphosMotion
import ai.nuphos.android.ui.theme.chevronSpec
import ai.nuphos.android.ui.theme.menuMotionScheme
import androidx.compose.animation.core.AnimationVector1D
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.TweenSpec
import androidx.compose.animation.core.VectorConverter
import androidx.compose.material3.MotionScheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class NuphosMotionTest {
    private fun millis(spec: FiniteAnimationSpec<Float>) = (spec as TweenSpec<Float>).durationMillis

    private fun MotionScheme.all(): List<FiniteAnimationSpec<Float>> = listOf(
        defaultSpatialSpec<Float>(), fastSpatialSpec<Float>(), slowSpatialSpec<Float>(),
        defaultEffectsSpec<Float>(), fastEffectsSpec<Float>(), slowEffectsSpec<Float>(),
    )

    /** How long [spec] takes to carry a value [distance] pixels to rest, as the animation itself works it out. */
    private fun restMillis(spec: FiniteAnimationSpec<Float>, distance: Float): Long =
        spec.vectorize(Float.VectorConverter)
            .getDurationNanos(AnimationVector1D(0f), AnimationVector1D(distance), AnimationVector1D(0f)) / 1_000_000

    @Test fun aFoldSettlesOnASpringWithNoBounceInAboutTwoTenthsOfASecond() {
        val spring = NuphosMotion.settle(NuphosMotion.CONTENT, 1f)
        assertEquals(Spring.DampingRatioNoBouncy, spring.dampingRatio)
        val millis = restMillis(spring, 100f)
        assertTrue("A 100 px fold rests after $millis ms", millis in 180..220)
    }

    @Test fun aLongMessageSettlesInAboutThreeTenths() {
        val millis = restMillis(NuphosMotion.settle(NuphosMotion.BUBBLE_SETTLE, 1f), 100f)
        assertTrue("A 100 px message rests after $millis ms", millis in 270..330)
    }

    @Test fun theStiffnessFollowsTheSettleTime() {
        assertEquals(987f, NuphosMotion.settle<Float>(NuphosMotion.CONTENT).stiffness, 1f)
        assertEquals(439f, NuphosMotion.settle(NuphosMotion.BUBBLE_SETTLE, 1f).stiffness, 1f)
    }

    @Test fun theCurvesAreTheEaseOutAndEaseIn() {
        assertEquals(CubicBezierEasing(0f, 0f, 0.2f, 1f), NuphosMotion.easeOut)
        assertEquals(CubicBezierEasing(0.4f, 0f, 1f, 1f), NuphosMotion.easeIn)
    }

    @Test fun aMenuTakes150MsEasingOutAsItOpensAndInAsItCloses() {
        menuMotionScheme(expanded = true).all().forEach {
            assertEquals(150, millis(it))
            assertSame(NuphosMotion.easeOut, (it as TweenSpec<Float>).easing)
        }
        menuMotionScheme(expanded = false).all().forEach {
            assertEquals(150, millis(it))
            assertSame(NuphosMotion.easeIn, (it as TweenSpec<Float>).easing)
        }
    }

    @Test fun aChevronTurnsOver200MsEasingOut() {
        val turn = chevronSpec<Float>()
        assertEquals(200, millis(turn))
        assertSame(NuphosMotion.easeOut, (turn as TweenSpec<Float>).easing)
    }
}
