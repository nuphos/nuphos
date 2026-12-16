package ai.nuphos.android

import ai.nuphos.android.ui.theme.Fold
import ai.nuphos.android.ui.theme.chevronSpec
import ai.nuphos.android.ui.theme.foldSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * With "Remove animations" on, Android gives the composition a duration scale of 0, as this rule does.
 * Folds, an answered card and the chevron then change at once with no reader of the setting in the app.
 */
@RunWith(AndroidJUnit4::class)
class FoldMotionAnimationsOffDeviceTest {
    @get:Rule val compose = createComposeRule(object : MotionDurationScale { override val scaleFactor = 0f })
    private var open by mutableStateOf(false)
    private var turn = 0f

    private fun shown(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun height(tag: String): Dp = compose.onNodeWithTag(tag).getBoundsInRoot().let { it.bottom - it.top }

    private fun frames(limit: Int, until: () -> Boolean) {
        repeat(limit) { if (until()) return; compose.mainClock.advanceTimeByFrame() }
        if (!until()) fail("Not there after $limit frames")
    }

    @Test fun aFoldOpensAndClosesAtOnce() {
        compose.setContent {
            Fold(open, Modifier.testTag("fold")) { Box(Modifier.fillMaxWidth().height(200.dp)) }
        }
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { open = true }
        frames(limit = 3) { shown("fold") && height("fold") > 199.dp }
        compose.runOnUiThread { open = false }
        frames(limit = 3) { !shown("fold") }
    }

    @Test fun anAnsweredCardFoldsAtOnce() {
        compose.setContent {
            Column(Modifier.testTag("card").fillMaxWidth().foldSize(true)) {
                Box(Modifier.fillMaxWidth().height(48.dp))
                if (!open) Box(Modifier.fillMaxWidth().height(100.dp).testTag("actions"))
            }
        }
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { open = true }
        frames(limit = 3) { !shown("actions") && height("card") < 49.dp }
    }

    @Test fun aChevronTurnsAtOnce() {
        compose.setContent {
            val angle by animateFloatAsState(if (open) 90f else 0f, chevronSpec(), label = "chevron")
            turn = angle
        }
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { open = true }
        frames(limit = 3) { turn == 90f }
        assertEquals(90f, turn, 0f)
    }
}
