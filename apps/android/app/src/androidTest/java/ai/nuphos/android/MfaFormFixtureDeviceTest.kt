package ai.nuphos.android

import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalDensity
import ai.nuphos.android.ui.MfaCodeForm
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import kotlin.math.abs

/** The shared two-factor form as iOS `MfaCodeEntry`: centred digits, 52 pt field, capsule button, plain links. */
class MfaFormFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private var density = 1f

    private fun render(passkey: Boolean = true) {
        compose.setContent {
            density = LocalDensity.current.density
            NuphosTheme {
                MfaCodeForm("Sign in", onSubmit = {}, modifier = Modifier.padding(24.dp),
                    passkey = if (passkey) ({}) else null)
            }
        }
        compose.waitForIdle()
    }

    /** Horizontal centre of the ink in the field, as a fraction of its width. */
    private fun inkCentre(): Float {
        val img = compose.onNodeWithTag("mfa.code").captureToImage()
        val w = img.width; val h = img.height
        val px = IntArray(w * h); img.readPixels(px)
        val bg = px[h / 2 * w + 2]
        var lo = w; var hi = -1
        for (y in 0 until h) for (x in 0 until w) {
            val c = px[y * w + x]
            if (abs(((c shr 16) and 255) - ((bg shr 16) and 255)) > 40) { lo = minOf(lo, x); hi = maxOf(hi, x) }
        }
        assertTrue("no ink found", hi >= 0)
        return (lo + hi) / 2f / w
    }

    @Test fun placeholderAndTypedDigitsAreCentred() {
        render()
        assertEquals(0.5f, inkCentre(), 0.03f)
        compose.onNodeWithTag("mfa.code").performTextInput("123")
        compose.waitForIdle()
        assertEquals(0.5f, inkCentre(), 0.03f)
    }

    @Test fun fieldButtonAndLinksMatchIosMetrics() {
        render()
        fun h(n: SemanticsNodeInteraction) = n.fetchSemanticsNode().size.height / density
        assertTrue("field >= 52dp", h(compose.onNodeWithTag("mfa.code")) >= 51.5f)
        val form = compose.onNodeWithTag("mfa.code").fetchSemanticsNode().boundsInRoot
        val button = compose.onNode(hasText("Sign in")).fetchSemanticsNode()
        assertEquals(form.width, button.boundsInRoot.width, 2f)
        assertTrue("button >= 50dp", h(compose.onNode(hasClickAction() and hasText("Sign in"))) >= 49.5f)
        for (t in listOf(R.string.shell_use_passkey, R.string.shell_use_recovery_code)) {
            val label = InstrumentationRegistry.getInstrumentation().targetContext.getString(t)
            val link = compose.onNode(hasText(label))
            assertTrue("link >= 44dp", h(link) >= 43.5f)
            assertEquals(form.left, link.fetchSemanticsNode().boundsInRoot.left, 2f)
        }
    }
}
