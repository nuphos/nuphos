package ai.nuphos.android

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performSemanticsAction

/** Opens the composer's settings popover and waits until its [row] is shown. */
internal fun ComposeTestRule.openComposerSettings(row: String = "composer-setting-runtime") {
    // Not a touch: New Task focuses its field, and the rising keyboard can move the sheet after performClick has read
    // the chip's position, so the tap lands on the scrim and closes the sheet (#9223).
    onNodeWithTag("composer-settings").performSemanticsAction(SemanticsActions.OnClick)
    waitUntil(5_000) { onAllNodesWithTag(row).fetchSemanticsNodes().isNotEmpty() }
}
