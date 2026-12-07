package ai.nuphos.android.chats

import ai.nuphos.android.ui.chats.bubbleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

/** iOS ChannelView.swift:772-777: 18 corners, 6 on the sender's side of a run's first bubble. */
class ChannelBubbleTest {
    @Test fun aRunsFirstBubbleHasASmallCornerOnTheSendersSide() {
        assertEquals(RoundedCornerShape(6.dp, 18.dp, 18.dp, 18.dp), bubbleShape(first = true, mine = false))
        assertEquals(RoundedCornerShape(18.dp, 6.dp, 18.dp, 18.dp), bubbleShape(first = true, mine = true))
    }

    @Test fun laterBubblesAreRoundAllOver() {
        assertEquals(RoundedCornerShape(18.dp), bubbleShape(first = false, mine = false))
        assertEquals(RoundedCornerShape(18.dp), bubbleShape(first = false, mine = true))
    }
}
