package ai.nuphos.android

import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeHost
import ai.nuphos.android.data.runtimeAsksForAddress
import ai.nuphos.android.ui.onboarding.OnboardingAi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The AI subscription step's pure pieces (#7651), and the Antigravity wording (#5735). */
class OnboardingAiTest {
    private fun runtime(id: String, provider: String, device: String = "box", signedIn: Boolean? = true) =
        AgentRuntime(id, provider, provider, "active", "local", signedIn = signedIn, local = RuntimeHost(device, "Box", true, provider))

    @Test fun listsOnlyTheProvidersThatSignInFromAPhone() {
        assertEquals(listOf("claude-code", "codex", "grok", "codebuddy"), OnboardingAi.providers)
        assertEquals(setOf("hermes", "pi", "cursor", "dsh", "antigravity", "minimax", "copilot", "omp"), OnboardingAi.hiddenOnMobile)
        assertFalse("opencode" in OnboardingAi.providers)
    }

    @Test fun aHiddenProviderIsNeverAConnection() {
        assertNull(OnboardingAi.connected(listOf(runtime("a", "hermes"), runtime("b", "antigravity")), "box"))
    }

    @Test fun theListMarksEveryProviderSignedInOnThisBox() {
        val rows = listOf(
            runtime("a", "opencode"),
            runtime("b", "codex", signedIn = false),
            runtime("c", "claude-code"),
            runtime("d", "grok", device = "other"),
            runtime("e", "codebuddy"),
            runtime("f", "hermes"),
        )
        assertEquals(setOf("claude-code", "codebuddy"), OnboardingAi.connectedProviders(rows, "box"))
        assertEquals(emptySet<String>(), OnboardingAi.connectedProviders(listOf(runtime("a", "opencode")), "box"))
    }

    @Test fun theFreeOpenCodeIsNotAConnection() {
        assertNull(OnboardingAi.connected(listOf(runtime("a", "opencode")), "box"))
    }

    @Test fun aSignedInRuntimeOnTheBoxIsAConnection() {
        val rows = listOf(runtime("a", "opencode"), runtime("b", "codex", signedIn = false), runtime("c", "claude-code"), runtime("d", "grok", device = "other"))
        assertEquals("c", OnboardingAi.connected(rows, "box")?.id)
    }

    @Test fun antigravityAsksForACodeWhenGoogleShowsOne() {
        val callback = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=s"
        assertFalse(runtimeAsksForAddress(callback))
    }

    @Test fun aLoopbackRedirectStillAsksForTheAddress() {
        val loopback = "https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=http%3A%2F%2F127.0.0.1%3A5000%2F&state=s"
        assertTrue(runtimeAsksForAddress(loopback))
        assertTrue(runtimeAsksForAddress(null))
    }
}
