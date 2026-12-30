package ai.nuphos.android

import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.profile.TwoFactorSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import android.app.Application
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Turning two-factor off closes the code dialog, and the page must still read the new status. */
@RunWith(AndroidJUnit4::class)
class TwoFactorTurnOffDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext.applicationContext as Application
    @Volatile private var enabled = true
    private val backend = FakeBackend { method, target ->
        when ("$method $target") {
            "GET auth/mfa" -> {
                // A real read takes longer than the frame that removes the dialog.
                if (!enabled) Thread.sleep(500)
                200 to """{"enabled":$enabled,"recoveryCodesRemaining":8,"passkeys":[]}"""
            }
            "POST auth/mfa/disable" -> { enabled = false; 200 to "{}" }
            else -> 404 to "{}"
        }
    }
    private val context = object : ContextWrapper(app) {
        override fun getApplicationContext(): Context = this
        override fun getSharedPreferences(name: String, mode: Int) =
            super.getSharedPreferences("two_factor_fixture_$name", mode)
    }
    private var auth: AuthSession? = null

    @After fun after() {
        backend.close()
        inst.runOnMainSync { auth?.signOut() }
    }

    @Test fun turningItOffShowsItOff() {
        inst.runOnMainSync {
            auth = AuthSession(app, TokenStore(context)).also {
                it.signOut()
                it.adoptSynthetic(backend.token, NuphosUser("fixture", name = "Synthetic"))
            }
        }
        compose.setContent {
            NuphosTheme { CompositionLocalProvider(LocalAuthSession provides checkNotNull(auth)) { TwoFactorSheet {} } }
        }
        val turnOff = app.getString(R.string.profile_two_factor_turn_off)
        compose.waitUntil(8_000) { compose.onAllNodesWithText(turnOff).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(turnOff).performScrollTo().performClick()
        // The sixth digit submits by itself.
        compose.onNode(hasSetTextAction()).performTextInput("123456")
        compose.waitUntil(8_000) {
            compose.onAllNodesWithText(app.getString(R.string.profile_two_factor_turn_on)).fetchSemanticsNodes().isNotEmpty()
        }
    }
}
