package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.login.LoginScreen
import ai.nuphos.android.ui.login.OnboardingWelcome
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.io.File

/** The Cloud welcome with synthetic callbacks only; never opens a browser or signs in. */
class WelcomeFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private var signIn = 0
    private var ownServer = 0
    private var back = 0

    /** The Bots slide forever, so the clock is stepped by hand rather than waiting for the art to go idle. */
    private fun step() = compose.mainClock.advanceTimeBy(500)

    private fun render(withBack: Boolean = false) {
        compose.mainClock.autoAdvance = false
        compose.setContent {
            NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("darkTheme") == "true") {
                OnboardingWelcome(onSignIn = { signIn++ }, onUseOwnServer = { ownServer++ }, onBack = if (withBack) ({ back++ }) else null)
            }
        }
        step()
    }

    @Test fun offersSignInAndOwnServerAsOnIos() {
        render()
        compose.onNodeWithText("Sign in or create an account").assertIsDisplayed().performClick()
        compose.onNodeWithText("Use your own server").assertIsDisplayed().performClick()
        assertEquals(1, signIn)
        assertEquals(1, ownServer)
        compose.onNodeWithContentDescription("Back").assertDoesNotExist()
    }

    @Test fun backAppearsOnlyWhenAddingAnAccount() {
        render(withBack = true)
        compose.onNodeWithContentDescription("Back").assertIsDisplayed().performClick()
        assertEquals(1, back)
    }

    @Test fun languageMenuListsTheNineShippedLanguages() {
        render()
        compose.onNodeWithContentDescription("Language").performClick()
        step()
        listOf("繁體中文", "简体中文", "日本語", "한국어", "ไทย", "Bahasa Indonesia", "Español", "Français").forEach {
            compose.onNodeWithText(it).assertIsDisplayed()
        }
        // "English" is both the current label and a menu row.
        assertEquals(2, compose.onAllNodesWithText("English").fetchSemanticsNodes().size)
    }

    @Test fun artIsDescribedForAccessibility() {
        render()
        compose.onNodeWithContentDescription("Illustration of Bots sitting along a long table").assertIsDisplayed()
    }

    /** Evidence for the PR: `-e shots <name>` saves the welcome to the app's files directory. */
    @Test fun savesAScreenshotWhenAsked() {
        val name = InstrumentationRegistry.getArguments().getString("shots") ?: return
        render(withBack = InstrumentationRegistry.getArguments().getString("back") == "true")
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val file = File(InstrumentationRegistry.getInstrumentation().targetContext.filesDir, "welcome-$name.png")
        file.outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue(file.length() > 0)
    }

    /** The form that follows the welcome has a Back chevron, as iOS, and no "Cancel adding account" text. */
    @Test fun formAfterTheWelcomeHasBackAndNoCancelText() {
        val inst = InstrumentationRegistry.getInstrumentation()
        val app = inst.targetContext.applicationContext as NuphosApplication
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("welcome_fixture_$name", mode)
        }
        val store = TokenStore(context)
        lateinit var auth: AuthSession
        inst.runOnMainSync { auth = AuthSession(app, store); auth.signOut() }
        compose.mainClock.autoAdvance = true
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides auth) {
                    LoginScreen(onBack = { back++ }, loadProviders = { ai.nuphos.android.data.NuphosWeb.SocialOptions(emptyList()) })
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithText("Cancel adding account").assertDoesNotExist()
        if (InstrumentationRegistry.getArguments().getString("shots") != null) {
            File(inst.targetContext.getExternalFilesDir(null), "welcome-form.png").outputStream().use {
                inst.uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        compose.onNodeWithContentDescription("Back").assertIsDisplayed().performClick()
        assertEquals(1, back)
        inst.runOnMainSync { auth.signOut() }
        store.clear()
    }
}
