package ai.nuphos.android.chats

import ai.nuphos.android.ui.chats.SWIPE_EDGE
import ai.nuphos.android.ui.chats.SWIPE_PULL
import ai.nuphos.android.ui.chats.swipePull
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

/** iOS TranscriptList.swift:515-534: a 60pt pull replies, past it the row resists at a quarter, and the 24pt edge is the back swipe's. */
class SwipeToReplyTest {
    @Test fun theThresholdsAreIos() {
        assertEquals(60.dp, SWIPE_PULL)
        assertEquals(24.dp, SWIPE_EDGE)
    }

    @Test fun aPullFollowsTheFingerUpToTheThresholdThenResists() {
        assertEquals(0f, swipePull(-30f, 60f), 0f)
        assertEquals(40f, swipePull(40f, 60f), 0f)
        assertEquals(60f, swipePull(60f, 60f), 0f)
        assertEquals(70f, swipePull(100f, 60f), 0f)
    }
}
