package ai.nuphos.android

import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick

/** Opens the composer's settings popover and waits until its [row] is shown. */
internal fun ComposeTestRule.openComposerSettings(row: String = "composer-setting-runtime") {
    onNodeWithTag("composer-settings").performClick()
    waitUntil(5_000) { onAllNodesWithTag(row).fetchSemanticsNodes().isNotEmpty() }
}
