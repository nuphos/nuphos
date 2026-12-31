package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.down
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.up
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import java.io.File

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
            NuphosTheme { NuphosIconButton(onClick = { clicks++ }, contentDescription = "Back") { tint -> TestIcon(tint) } }
        }
        rule.onNodeWithContentDescription("Back").assertHasClickAction().assertHeightIsAtLeast(48.dp).performClick()
        assertEquals(1, clicks)
    }

    @Test
    fun disabledIconButtonDoesNotClick() {
        var clicks = 0
        rule.setContent {
            NuphosTheme {
                NuphosIconButton(onClick = { clicks++ }, contentDescription = "Back", enabled = false) { tint -> TestIcon(tint) }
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

    @Test
    fun textFieldInErrorWithoutSupportingTextSaysInvalidInput() {
        rule.setContent { NuphosTheme { NuphosTextField(value = "x", onValueChange = {}, label = "Name", isError = true) } }
        rule.onNode(hasSetTextAction()).assert(
            SemanticsMatcher("error is the default message") { it.config.getOrNull(SemanticsProperties.Error) == "Invalid input" },
        )
    }

    /** Renders the three components in both themes, the button held down in the second pass, and saves the pictures. */
    @Test
    fun galleryRendersInBothThemes() {
        val dir = InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null)!!
        var dark by mutableStateOf(false)
        rule.setContent { NuphosTheme(darkTheme = dark) { Gallery() } }
        for (name in listOf("light", "dark")) {
            dark = name == "dark"
            rule.waitForIdle()
            rule.onRoot().captureToImage().save(File(dir, "layer2-$name.png"))
            rule.onNodeWithText("Continue").performTouchInput { down(center) }
            rule.onRoot().captureToImage().save(File(dir, "layer2-$name-pressed.png"))
            rule.onNodeWithText("Continue").performTouchInput { up() }
        }
    }

    /** Renders the top bar with a back button and a menu, with a long title, and without a back button, in both themes, and saves the pictures. */
    @Test
    fun topBarRendersInBothThemes() {
        val dir = InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null)!!
        var dark by mutableStateOf(false)
        rule.setContent {
            NuphosTheme(darkTheme = dark) {
                Column(Modifier.width(360.dp).background(NuphosTheme.colors.canvas), verticalArrangement = Arrangement.spacedBy(NuphosTheme.spacing.large)) {
                    val more: @androidx.compose.runtime.Composable androidx.compose.foundation.layout.RowScope.() -> Unit = {
                        NuphosIconButton(onClick = {}, contentDescription = "More") { tint ->
                            Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                        }
                    }
                    NuphosTopBar(title = "Plan #12", onBack = {}, backContentDescription = "Back", actions = more)
                    NuphosTopBar(title = "A very long plan title that has to be cut off before it reaches a button", onBack = {}, backContentDescription = "Back", actions = more)
                    NuphosTopBar(title = "A plan with two actions and a long title", onBack = {}, backContentDescription = "Back") {
                        more()
                        more()
                    }
                    NuphosTopBar(title = "Settings")
                }
            }
        }
        for (name in listOf("light", "dark")) {
            dark = name == "dark"
            rule.waitForIdle()
            rule.onRoot().captureToImage().save(File(dir, "layer3-topbar-$name.png"))
        }
    }

    private fun androidx.compose.ui.graphics.ImageBitmap.save(file: File) {
        file.outputStream().use { asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun topBarShowsTitleAndBackAndActionsClick() {
        var backs = 0
        var actions = 0
        rule.setContent {
            NuphosTheme {
                NuphosTopBar(title = "Plan #12", onBack = { backs++ }, backContentDescription = "Back") {
                    NuphosIconButton(onClick = { actions++ }, contentDescription = "More") { tint ->
                        Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                    }
                }
            }
        }
        rule.onNodeWithText("Plan #12").assertIsDisplayed()
        rule.onNodeWithContentDescription("Back").performClick()
        rule.onNodeWithContentDescription("More").performClick()
        assertEquals(1, backs)
        assertEquals(1, actions)
        rule.onRoot().assertHeightIsAtLeast(56.dp)
    }

    @Test
    fun topBarTitleStaysClearOfTwoActionsAndKeepsOneButtonOfRoomOtherwise() {
        rule.setContent {
            NuphosTheme {
                Column(Modifier.width(360.dp)) {
                    NuphosTopBar(title = "A very long plan title that has to be cut off before it reaches a button", onBack = {}, backContentDescription = "Back") {
                        repeat(2) {
                            NuphosIconButton(onClick = {}, contentDescription = "Action $it") { tint ->
                                Image(painterResource(R.drawable.chat_lucide_ellipsis), contentDescription = null, colorFilter = ColorFilter.tint(tint))
                            }
                        }
                    }
                }
            }
        }
        val title = rule.onNode(androidx.compose.ui.test.hasText("A very long", substring = true)).fetchSemanticsNode().boundsInRoot
        val back = rule.onNodeWithContentDescription("Back").fetchSemanticsNode().boundsInRoot
        val first = rule.onNodeWithContentDescription("Action 0").fetchSemanticsNode().boundsInRoot
        val gap = 8f * rule.density.density
        assert(title.left >= back.right + gap - 1f) { "title $title runs under back $back" }
        assert(title.right <= first.left - gap + 1f) { "title $title runs under action $first" }
        // Centred: the same room on both sides of the bar. The bar is as wide as the root, which is
        // narrower than 360dp on a small screen (the CI emulator is 320dp wide).
        val bar = rule.onRoot().fetchSemanticsNode().boundsInRoot
        assertEquals(title.left - bar.left, bar.right - title.right, 1f)
    }

    @Test
    fun topBarWithoutOnBackDrawsNoBackButton() {
        rule.setContent { NuphosTheme { NuphosTopBar(title = "Settings", backContentDescription = "Back") } }
        rule.onNodeWithContentDescription("Back").assertDoesNotExist()
    }

    @Test
    fun menuShowsItsItemsOnlyWhileExpandedAndItemsClick() {
        var expanded by mutableStateOf(false)
        var clicks = 0
        rule.setContent {
            NuphosTheme {
                Box {
                    NuphosMenu(expanded, onDismissRequest = { expanded = false }) {
                        NuphosMenuItem("Open", onClick = { clicks++; expanded = false })
                    }
                }
            }
        }
        rule.onNodeWithText("Open").assertDoesNotExist()
        rule.runOnIdle { expanded = true }
        rule.onNodeWithText("Open").assertIsDisplayed().assertHasClickAction().assertHeightIsAtLeast(44.dp).performClick()
        assertEquals(1, clicks)
        rule.waitUntil(2_000) { rule.onAllNodesWithText("Open").fetchSemanticsNodes().isEmpty() }
    }

    @Test
    fun menuItemMarksTheCurrentChoiceAsSelected() {
        rule.setContent {
            NuphosTheme {
                NuphosMenuSurface {
                    NuphosMenuItem("English", onClick = {}, selected = true)
                    NuphosMenuItem("Español", onClick = {}, selected = false)
                    NuphosMenuItem("Copy", onClick = {})
                }
            }
        }
        rule.onNodeWithText("English").assertIsSelected()
        rule.onNodeWithText("Español").assertIsNotSelected()
        // An action row is not a choice, so it carries no selected state for a screen reader to read.
        rule.onNodeWithText("Copy").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.Selected))
    }

    @Test
    fun disabledMenuItemDoesNotClick() {
        var clicks = 0
        rule.setContent {
            NuphosTheme { NuphosMenuSurface { NuphosMenuItem("Delete", onClick = { clicks++ }, destructive = true, enabled = false) } }
        }
        rule.onNodeWithText("Delete").assertIsNotEnabled().performClick()
        assertEquals(0, clicks)
    }
}

@androidx.compose.runtime.Composable
private fun TestIcon(tint: androidx.compose.ui.graphics.Color) {
    Image(painterResource(R.drawable.login_chevron_left), contentDescription = null, colorFilter = ColorFilter.tint(tint))
}

@androidx.compose.runtime.Composable
private fun Gallery() {
    Column(
        Modifier.width(360.dp).background(NuphosTheme.colors.canvas).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        NuphosButton(text = "Continue", onClick = {}, modifier = Modifier.width(320.dp))
        NuphosButton(text = "Not yet", onClick = {}, enabled = false, modifier = Modifier.width(320.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            NuphosIconButton(onClick = {}, contentDescription = "Back") { tint -> TestIcon(tint) }
            NuphosIconButton(onClick = {}, contentDescription = "Back", enabled = false) { tint -> TestIcon(tint) }
        }
        NuphosTextField("", {}, label = "Email address", placeholder = "you@example.com")
        NuphosTextField("name@example.com", {}, label = "Email address", supportingText = "We send a code")
        NuphosTextField("name@example", {}, label = "Email address", isError = true, supportingText = "Enter a full email address")
        NuphosTextField("Locked", {}, label = "Workspace", enabled = false)
    }
}
