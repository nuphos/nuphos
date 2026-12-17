package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.down
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.up
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.background
import androidx.compose.ui.Modifier
import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class NuphosComponentsDeviceTest {
    @get:Rule
    val rule = createComposeRule()

    @Test
    fun buttonClicksWhenEnabledAndIsAtLeastAsTallAsTheTouchTarget() {
        var clicks = 0
        rule.setContent { NuphosTheme { NuphosButton(text = "Continue", onClick = { clicks++ }) } }
        rule.onNodeWithText("Continue").assertHasClickAction().assertHeightIsAtLeast(48.dp).performClick()
        assertEquals(1, clicks)
    }

    @Test
    fun disabledButtonDoesNotClick() {
        var clicks = 0
        rule.setContent { NuphosTheme { NuphosButton(text = "Continue", onClick = { clicks++ }, enabled = false) } }
        rule.onNodeWithText("Continue").assertIsNotEnabled().performClick()
        assertEquals(0, clicks)
    }

    @Test
    fun iconButtonIsFoundByItsDescriptionAndClicks() {
        var clicks = 0
        rule.setContent {
            NuphosTheme { NuphosIconButton(onClick = { clicks++ }, contentDescription = "Back") { tint -> PreviewDot(tint) } }
        }
        rule.onNodeWithContentDescription("Back").assertHasClickAction().assertHeightIsAtLeast(48.dp).performClick()
        assertEquals(1, clicks)
    }

    @Test
    fun disabledIconButtonDoesNotClick() {
        var clicks = 0
        rule.setContent {
            NuphosTheme {
                NuphosIconButton(onClick = { clicks++ }, contentDescription = "Back", enabled = false) { tint -> PreviewDot(tint) }
            }
        }
        rule.onNodeWithContentDescription("Back").assertIsNotEnabled().performClick()
        assertEquals(0, clicks)
    }

    @Test
    fun textFieldTakesInputAndShowsItsLabelPlaceholderAndSupportingText() {
        var text by mutableStateOf("")
        rule.setContent {
            NuphosTheme {
                NuphosTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = "Email address",
                    placeholder = "you@example.com",
                    supportingText = "We send a code",
                )
            }
        }
        rule.onNode(hasSetTextAction()).assertTextContains("Email address", substring = true)
        rule.onNode(hasSetTextAction()).assertTextContains("you@example.com", substring = true)
        rule.onNode(hasSetTextAction()).performTextInput("a@b.co")
        assertEquals("a@b.co", text)
        rule.onNode(hasSetTextAction()).assertTextContains("We send a code", substring = true)
    }

    @Test
    fun disabledTextFieldIsNotEnabled() {
        rule.setContent { NuphosTheme { NuphosTextField(value = "x", onValueChange = {}, label = "Name", enabled = false) } }
        rule.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.EditableText)).assertIsNotEnabled()
    }

    @Test
    fun textFieldInErrorReportsTheErrorToAccessibility() {
        rule.setContent {
            NuphosTheme { NuphosTextField(value = "x", onValueChange = {}, label = "Name", isError = true, supportingText = "Required") }
        }
        rule.onNode(hasSetTextAction()).assert(SemanticsMatcher.keyIsDefined(SemanticsProperties.Error))
    }

    /** Renders the three components in both themes, the button held down in the second pass, and saves the pictures. */
    @Test
    fun galleryRendersInBothThemes() {
        val dir = InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null)!!
        var dark by mutableStateOf(false)
        rule.setContent { NuphosTheme(darkTheme = dark) { Gallery(dark) } }
        for (name in listOf("light", "dark")) {
            dark = name == "dark"
            rule.waitForIdle()
            rule.onRoot().captureToImage().save(File(dir, "layer2-$name.png"))
            rule.onNodeWithText("Continue").performTouchInput { down(center) }
            rule.onRoot().captureToImage().save(File(dir, "layer2-$name-pressed.png"))
            rule.onNodeWithText("Continue").performTouchInput { up() }
        }
    }

    private fun androidx.compose.ui.graphics.ImageBitmap.save(file: File) {
        file.outputStream().use { asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

@androidx.compose.runtime.Composable
private fun Gallery(dark: Boolean) {
    Column(
        Modifier.width(360.dp).background(if (dark) androidx.compose.ui.graphics.Color(0xFF141312) else androidx.compose.ui.graphics.Color(0xFFF5F4F2)).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        NuphosButton(text = "Continue", onClick = {}, modifier = Modifier.width(320.dp))
        NuphosButton(text = "Not yet", onClick = {}, enabled = false, modifier = Modifier.width(320.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosIconButton(onClick = {}, contentDescription = "Back") { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Back", enabled = false) { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Add", style = NuphosIconButtonStyle.Filled) { tint -> PreviewDot(tint, 20.dp) }
            NuphosIconButton(onClick = {}, contentDescription = "Add", style = NuphosIconButtonStyle.Filled, enabled = false) { tint -> PreviewDot(tint, 20.dp) }
        }
        NuphosTextField("", {}, label = "Email address", placeholder = "you@example.com")
        NuphosTextField("matthew@example.com", {}, label = "Email address", supportingText = "We send a code")
        NuphosTextField("matthew@example", {}, label = "Email address", isError = true, supportingText = "Enter a full email address")
        NuphosTextField("Locked", {}, label = "Workspace", enabled = false)
    }
}
