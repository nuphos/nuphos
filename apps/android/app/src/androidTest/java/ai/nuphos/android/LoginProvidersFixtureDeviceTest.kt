package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.NuphosWeb
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.login.LoginScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import java.io.IOException
import org.junit.Assume.assumeTrue

/** Synthetic provider discovery only; never opens a browser or a provider sign-in. */
class LoginProvidersFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private lateinit var auth: AuthSession
    private lateinit var store: TokenStore
    private var loads = 0


    @Before fun isolated() {
        val app = inst.targetContext.applicationContext as NuphosApplication
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("providers_fixture_$name", mode)
        }
        store = TokenStore(context)
        inst.runOnMainSync { auth = AuthSession(app, store); auth.signOut() }
    }
    @After fun cleanup() { inst.runOnMainSync { auth.signOut() }; store.clear() }

    private fun render(load: () -> NuphosWeb.SocialOptions) {
        compose.setContent {
            NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("darkTheme") == "true") {
                CompositionLocalProvider(LocalAuthSession provides auth) {
                    LoginScreen(loadProviders = { loads++; load() })
                }
            }
        }
        compose.waitUntil { loads > 0 }
        compose.waitForIdle()
    }

    @Test fun offeredProvidersAreSeparateButtonsInIosOrder() {
        render { NuphosWeb.options("google,apple,oidc", "Acme SSO") }
        // Unclipped positions: on a small screen Google sits below the fold, where its clipped bounds are empty.
        val apple = compose.onNodeWithText("Continue with Apple").assertIsEnabled().fetchSemanticsNode().positionInRoot
        val google = compose.onNodeWithText("Continue with Google").assertIsEnabled().fetchSemanticsNode().positionInRoot
        assertTrue(apple.y < google.y)
        // A self-hosted server names its OIDC sign-in, which follows Apple and Google.
        val sso = compose.onNodeWithText("Continue with Acme SSO").assertIsEnabled().fetchSemanticsNode().positionInRoot
        assertTrue(google.y < sso.y)
        compose.onNodeWithText("or").assertExists()
        compose.onNodeWithText("Retry sign-in options").assertDoesNotExist()
        compose.onNodeWithText("Continue with Google or Apple").assertDoesNotExist()
        compose.onNodeWithText("Email code / create account / reset password").assertDoesNotExist()
        compose.onNodeWithText("Continue").assertExists()
        compose.onNodeWithText("Use a password").assertExists()
        compose.waitForIdle()
        val theme = if (InstrumentationRegistry.getArguments().getString("darkTheme") == "true") "dark" else "light"
        java.io.File(inst.targetContext.getExternalFilesDir(null), "login-providers-$theme.png").outputStream().use {
            inst.uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    /** The Apple label is a string resource like the other login strings, so it follows the in-app language, live. */
    @Test fun appleLabelFollowsTheAppLanguage() {
        val labels = listOf(
            "en" to "Continue with Apple", "zh-TW" to "透過 Apple 繼續", "zh-CN" to "使用 Apple 继续", "ja" to "Apple で続ける",
            "ko" to "Apple로 계속하기", "es" to "Continuar con Apple", "fr" to "Continuer avec Apple",
            "in" to "Lanjutkan dengan Apple", "th" to "ดำเนินการต่อด้วย Apple",
        )
        val tag = androidx.compose.runtime.mutableStateOf(labels.first().first)
        compose.setContent {
            val base = androidx.compose.ui.platform.LocalContext.current
            val current = androidx.compose.ui.platform.LocalConfiguration.current
            val localized = androidx.compose.runtime.remember(tag.value) {
                val config = android.content.res.Configuration(current)
                config.setLocales(android.os.LocaleList.forLanguageTags(tag.value))
                base.createConfigurationContext(config)
            }
            CompositionLocalProvider(androidx.compose.ui.platform.LocalContext provides localized, LocalAuthSession provides auth) {
                NuphosTheme(darkTheme = true) { LoginScreen(loadProviders = { loads++; NuphosWeb.options("google,apple", "") }) }
            }
        }
        compose.waitUntil { loads > 0 }
        for ((code, label) in labels) {
            tag.value = code
            compose.waitForIdle()
            compose.onNodeWithText(label).assertExists("Apple label for $code")
        }
    }

    /** iOS `DesignPrimaryButtonStyle`: 48 for the primary and SSO buttons, 44 for Apple and Google. */
    @Test fun buttonHeightsMatchIos() {
        render { NuphosWeb.options("google,apple,oidc", "Acme SSO") }
        val density = inst.targetContext.resources.displayMetrics.density
        fun heightDp(text: String) = compose.onNodeWithText(text).fetchSemanticsNode().size.height / density
        assertEquals(48f, heightDp("Continue"), 0.5f)
        assertEquals(44f, heightDp("Continue with Apple"), 0.5f)
        assertEquals(44f, heightDp("Continue with Google"), 0.5f)
        assertEquals(48f, heightDp("Continue with Acme SSO"), 0.5f)
    }

    /** iOS toolbar: 44 point circular glass buttons, 16 from the edges; the gear is the settings button. */
    @Test fun toolbarSettingsButtonIsA44PointCircleAtTheTrailingEdge() {
        render { NuphosWeb.options("google", null) }
        val density = inst.targetContext.resources.displayMetrics.density
        val node = compose.onNodeWithContentDescription("Server settings").assertExists().fetchSemanticsNode()
        assertEquals(44f, node.size.width / density, 0.5f)
        assertEquals(44f, node.size.height / density, 0.5f)
        val rootWidth = compose.onRoot().fetchSemanticsNode().size.width
        assertEquals(16f, (rootWidth - node.positionInRoot.x - node.size.width) / density, 0.5f)
    }

    @Test fun unavailableSocialSignInShowsNoProviderButtonsOrRetry() {
        render { NuphosWeb.SocialOptions(emptyList()) }
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
        compose.onNodeWithText("Continue with Apple").assertDoesNotExist()
        compose.onNodeWithText("Retry sign-in options").assertDoesNotExist()
        compose.onNodeWithText("Continue").assertExists()
    }

    @Test fun optionsLoadShowsProgressUntilTheyArrive() {
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides auth) {
                    LoginScreen(loadProviders = { gate.await(); NuphosWeb.options("google", null) })
                }
            }
        }
        compose.onNode(androidx.compose.ui.test.SemanticsMatcher.keyIsDefined(androidx.compose.ui.semantics.SemanticsProperties.ProgressBarRangeInfo)).assertExists()
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
        gate.complete(Unit)
        compose.waitUntil { compose.onAllNodesWithText("Continue with Google").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun failedDiscoveryKeepsEmailAndOffersRetry() {
        var fail = true
        render { if (fail) throw IOException("synthetic") else NuphosWeb.options(null, null) }
        compose.onNodeWithText("Retry sign-in options").assertIsEnabled()
        compose.onNodeWithText("Continue with Google").assertDoesNotExist()
        compose.onNodeWithText("Email address").performTextInput("fixture@example.com")
        compose.onNodeWithText("Continue").assertIsEnabled()
        fail = false
        compose.onNodeWithText("Retry sign-in options").performScrollTo().performClick()
        compose.waitUntil { compose.onAllNodesWithText("Continue with Google").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Continue with Apple").assertDoesNotExist()
        assertEquals(2, loads)
    }
}
