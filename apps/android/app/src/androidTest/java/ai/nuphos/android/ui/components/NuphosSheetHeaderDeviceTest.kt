package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class NuphosSheetHeaderDeviceTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun closeCircleClicksAndTitleIsShown() {
        var closes = 0
        rule.setContent { NuphosTheme { NuphosSheetHeader(title = "Account", onClose = { closes++ }, closeContentDescription = "Close account") } }
        rule.onNodeWithText("Account").assertExists()
        rule.onNodeWithContentDescription("Close account").performClick()
        assertEquals(1, closes)
    }

    @Test
    fun cancelAndSaveActionsClickAndSaveCanBeDisabled() {
        var cancels = 0
        var saves = 0
        var enabled by mutableStateOf(true)
        rule.setContent {
            NuphosTheme {
                NuphosSheetHeader(
                    title = "Edit profile",
                    leading = { NuphosSheetTextAction("Cancel", { cancels++ }) },
                    actions = { NuphosSheetTextAction("Save", { saves++ }, enabled = enabled, emphasized = true) },
                )
            }
        }
        rule.onNodeWithText("Cancel").performClick()
        rule.onNodeWithText("Save").performClick()
        assertEquals(1, cancels)
        assertEquals(1, saves)
        enabled = false
        rule.waitForIdle()
        rule.onNodeWithText("Save").assertIsNotEnabled().performClick()
        assertEquals(1, saves)
    }
}
