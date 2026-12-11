package ai.nuphos.android

import ai.nuphos.android.ui.theme.Fold
import ai.nuphos.android.ui.theme.foldSize
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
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
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A fold grows down from its header and settles in about 0.2 s, an answered card drops its actions at once and
 * folds up, a row that never asked keeps still, and long folds skip the motion.
 */
@RunWith(AndroidJUnit4::class)
class FoldMotionDeviceTest {
    @get:Rule val compose = createComposeRule()
    private var open by mutableStateOf(false)
    private var asking by mutableStateOf(true)

    private fun render(instant: Boolean = false) {
        compose.setContent {
            Column {
                Box(Modifier.fillMaxWidth().height(48.dp).testTag("header"))
                Fold(open, Modifier.testTag("fold"), instant = instant) {
                    Box(Modifier.fillMaxWidth().height(200.dp).testTag("body"))
                }
            }
        }
        compose.mainClock.autoAdvance = false
    }

    private fun renderCard(animated: Boolean = true) {
        compose.setContent {
            Column(Modifier.testTag("card").fillMaxWidth().foldSize(animated)) {
                Box(Modifier.fillMaxWidth().height(48.dp))
                if (asking) Box(Modifier.fillMaxWidth().height(100.dp).testTag("actions"))
            }
        }
        compose.mainClock.autoAdvance = false
    }

    private fun shown(tag: String = "fold") = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    private fun height(tag: String = "fold"): Dp = compose.onNodeWithTag(tag).getBoundsInRoot().let { it.bottom - it.top }
    private fun top(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().positionInRoot.y

    private fun set(value: Boolean) = compose.runOnUiThread { open = value }

    private fun frames(limit: Int = 10, until: () -> Boolean) {
        repeat(limit) { if (until()) return; compose.mainClock.advanceTimeByFrame() }
        if (!until()) fail("Not there after $limit frames")
    }

    @Test fun aFoldGrowsDownFromItsHeaderAndSettlesInAboutTwoTenths() {
        render()
        set(true)
        frames { shown() }
        compose.mainClock.advanceTimeBy(50)
        val midway = height()
        assertTrue("Part open midway, was $midway", midway > 1.dp && midway < 199.dp)
        assertEquals("The content hangs from the header, not slid up", top("fold"), top("body"), 1f)
        compose.mainClock.advanceTimeBy(250)
        assertEquals(200f, height().value, 1f)

        set(false)
        compose.mainClock.advanceTimeByFrame()
        compose.mainClock.advanceTimeBy(30)
        assertTrue("Still closing", shown() && height() < 199.dp)
        compose.mainClock.advanceTimeBy(250)
        compose.onNodeWithTag("fold").assertDoesNotExist()
    }

    @Test fun aLongFoldOpensAndClosesAtOnce() {
        render(instant = true)
        atOnce()
    }

    private fun atOnce() {
        set(true)
        frames { shown() }
        assertEquals("Whole on its first frame", 200f, height().value, 1f)
        set(false)
        frames(limit = 3) { !shown() }
    }

    @Test fun anAnsweredCardDropsItsActionsAtOnceThenFoldsUpToItsLine() {
        renderCard()
        assertEquals(148f, height("card").value, 1f)
        compose.runOnUiThread { asking = false }
        frames(limit = 2) { !shown("actions") }
        assertTrue("Still about its old height, was ${height("card")}", height("card") > 120.dp)

        compose.mainClock.advanceTimeBy(40)
        val folding = height("card")
        assertTrue("Part folded, was $folding", folding > 49.dp && folding < 147.dp)
        compose.mainClock.advanceTimeBy(250)
        assertEquals(48f, height("card").value, 1f)
    }

    @Test fun aRowThatNeverAskedChangesSizeAtOnce() {
        renderCard(animated = false)
        compose.runOnUiThread { asking = false }
        frames(limit = 2) { !shown("actions") && height("card") < 49.dp }
    }
}
