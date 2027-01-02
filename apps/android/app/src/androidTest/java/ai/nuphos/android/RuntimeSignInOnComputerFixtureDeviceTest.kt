package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.agent.RuntimesPage
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.atomic.AtomicInteger

/**
 * A signed-out runtime on a computer listed for the viewer, theirs or shared with them, signs in from
 * the phone, Box or not, as on Desktop and iOS (#5852, #7535). One on a computer not listed asks its owner.
 * A signed-in one says so, and signs in again only after asking, since that signs it out first (#7530).
 * Synthetic HTTP only: never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class RuntimeSignInOnComputerFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-runtime-sign-in"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private val starts = AtomicInteger()
    /** The backend's quota for both runtimes; empty unless a test says Claude Code there needs a sign-in. */
    @Volatile private var quotas = """{"quotas":[]}"""

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("runtime-sign-in-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val login = """{"attemptId":"00000000-0000-4000-8000-000000000001","state":"awaiting_authorization","expiresAt":"2100-01-01T00:00:00Z",
                "step":{"kind":"choose","message":"Choose a method","options":[{"value":"fixture","label":"Synthetic method"}]}}"""
            val (code, body) = when {
                path.endsWith("/own-runtime/login") && request.method == "POST" -> { starts.incrementAndGet(); 202 to login }
                path.endsWith("/own-runtime/status") -> 200 to """{"online":true}"""
                path.endsWith("/teammate-runtime/login") && request.method == "POST" -> { starts.incrementAndGet(); 202 to login }
                path.endsWith("/teammate-runtime/status") -> 200 to """{"online":true}"""
                path.endsWith("/unknown-runtime/login") && request.method == "POST" -> { starts.incrementAndGet(); 202 to login }
                path.endsWith("/unknown-runtime/status") -> 200 to """{"online":true}"""
                path.endsWith("/signed-in-runtime/login") && request.method == "POST" -> { starts.incrementAndGet(); 202 to login }
                path.endsWith("/signed-in-runtime/status") -> 200 to """{"online":true}"""
                path.endsWith("/login") && starts.get() == 0 -> 404 to """{"error":{"code":"runtime_login_not_found","message":"none"}}"""
                path.endsWith("/login") -> 200 to login
                path.endsWith("/agent-runtimes") -> 200 to """{"runtimes":[
                    {"id":"own-work-runtime","provider":"antigravity","label":"Antigravity Work in Synthetic Mac","status":"active","kind":"local",
                     "local":{"deviceId":"own-mac","deviceLabel":"Synthetic Mac","agentLabel":"Antigravity Work","online":true,"signedIn":false}},
                    {"id":"own-runtime","provider":"antigravity","label":"Antigravity in Synthetic Mac","status":"active","kind":"local",
                     "local":{"deviceId":"own-mac","deviceLabel":"Synthetic Mac","agentLabel":"Antigravity","online":true,"signedIn":false}},
                    {"id":"teammate-runtime","provider":"claude-code","label":"Claude Code in Teammate Mac","status":"active","kind":"local",
                     "local":{"deviceId":"teammate-mac","deviceLabel":"Teammate Mac","online":true,"signedIn":false}},
                    {"id":"unknown-runtime","provider":"codex","label":"Codex in Unknown Mac","status":"active","kind":"local",
                     "local":{"deviceId":"unknown-mac","deviceLabel":"Unknown Mac","online":true,"signedIn":null}},
                    {"id":"unlisted-runtime","provider":"codex","label":"Codex in Unlisted Mac","status":"active","kind":"local",
                     "local":{"deviceId":"unlisted-mac","deviceLabel":"Unlisted Mac","online":true,"signedIn":null}},
                    {"id":"signed-in-runtime","provider":"grok","label":"Grok in Synthetic Mac","status":"active","kind":"local",
                     "local":{"deviceId":"own-mac","deviceLabel":"Synthetic Mac","online":true,"signedIn":true}}]}"""
                path.endsWith("/agent-runtimes/quota") -> 200 to quotas
                // No computer is a Box: one the viewer owns, one a teammate shares with them, one whose access is not given.
                // The catalog's Unlisted Mac is not here: it is not shared with the viewer.
                path.endsWith("/agent/devices") -> 200 to """{"devices":[
                    {"deviceId":"own-mac","label":"Synthetic Mac","online":true,"access":"owner"},
                    {"deviceId":"teammate-mac","label":"Teammate Mac","online":true,"access":"use"},
                    {"deviceId":"unknown-mac","label":"Unknown Mac","online":true}]}"""
                path.endsWith("/ai-consent") -> 200 to """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> 200 to """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                else -> 200 to "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("runtime_sign_in_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.restore()
        }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync {
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private val dark = mutableStateOf(false)

    private fun showRuntimes(tag: String) {
        compose.setContent {
            NuphosTheme(darkTheme = dark.value) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) { RuntimesPage() }
            }
        }
        // The list is lazy: on a small screen a row below the fold is not composed until scrolled to.
        compose.waitUntil(10_000) {
            try {
                compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag(tag))
                true
            } catch (_: AssertionError) {
                false
            }
        }
    }

    private fun openRuntime(id: String) {
        showRuntimes("runtime-row-$id")
        shot("runtimes-list")
        compose.onNodeWithTag("runtime-row-$id").performScrollTo().performClick()
    }

    /** No list shows a runtime its computer reports signed out: New runtime signs that one in. */
    private fun openSignedOut(id: String, deviceId: String, provider: String) {
        showRuntimes("new-runtime-$deviceId")
        compose.onNodeWithTag("runtime-row-$id").assertDoesNotExist()
        shotInBothThemes("signed-out-not-listed-$deviceId")
        compose.onNodeWithTag("new-runtime-$deviceId").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("new-runtime-provider-$provider").fetchSemanticsNodes().isNotEmpty() }
        // Your Mac has two signed-out Antigravity accounts, each offered: the last is own-runtime.
        val choice = compose.onAllNodesWithTag("new-runtime-provider-$provider").onLast()
        choice.performScrollTo()
        shotInBothThemes("new-runtime-$deviceId")
        choice.performClick()
    }

    private val signInRequired = """{"quotas":[
        {"runtimeId":"signed-in-runtime","available":false,"reason":"Sign in required"},
        {"runtimeId":"unknown-runtime","available":false,"reason":"Sign in required"}]}"""

    /** As on iOS (#5881): the row says "Signed out", and under it "Sign in required" when the quota says so. */
    @Test fun aRowWhoseProviderRefusesItSaysSignedOutAndSignInRequired() {
        quotas = signInRequired
        showRuntimes("runtime-row-unknown-runtime")
        for (theme in listOf("light", "dark")) {
            dark.value = theme == "dark"
            for (id in listOf("signed-in-runtime", "unknown-runtime")) {
                compose.waitUntil(10_000) {
                    compose.onAllNodes(hasTestTag("runtime-row-$id") and hasText("Sign in required")).fetchSemanticsNodes().isNotEmpty()
                }
                val row = compose.onNodeWithTag("runtime-row-$id").performScrollTo()
                row.assert(hasText("Signed out"))
                row.assert(hasText("Sign in required"))
            }
            shot("signed-out-rows-$theme")
        }
    }

    @Test fun aSignedOutRuntimeOnYourComputerSignsInFromThePhone() {
        openSignedOut("own-runtime", "own-mac", "antigravity")
        try {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-sign-in-start").fetchSemanticsNodes().isNotEmpty() }
        } catch (e: androidx.compose.ui.test.ComposeTimeoutException) {
            shot("own-computer-no-sign-in")
            fail("A runtime on a computer you manage, not a Box, only says to sign it in on that computer")
        }
        shot("own-computer-sign-in")
        compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic method").fetchSemanticsNodes().isNotEmpty() }
        shot("own-computer-sign-in-started")
        assertEquals(1, starts.get())
    }

    /** Whoever a computer is shared with signs its runtime in (#7535). */
    @Test fun aComputerSharedWithYouSignsInFromThePhone() {
        openSignedOut("teammate-runtime", "teammate-mac", "claude-code")
        try {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-sign-in-start").fetchSemanticsNodes().isNotEmpty() }
        } catch (e: androidx.compose.ui.test.ComposeTimeoutException) {
            shot("shared-computer-no-sign-in")
            fail("A runtime on a computer shared with you does not sign in from the phone")
        }
        compose.onNodeWithText(compose.activity.getString(R.string.agent_ask_owner_sign_in)).assertDoesNotExist()
        shot("shared-computer-sign-in")
        compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic method").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, starts.get())
    }

    /** Signing in again signs the runtime out first, so a signed-in one opens on its status and asks first (#7530). */
    @Test fun aSignedInRuntimeSaysSoAndAsksBeforeSigningInAgain() {
        openRuntime("signed-in-runtime")
        val signedIn = compose.activity.getString(R.string.agent_signin_signed_in)
        compose.waitUntil(10_000) { compose.onAllNodesWithText(signedIn).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("runtime-sign-in-start").assertDoesNotExist()
        shot("signed-in-status")

        val ask = compose.activity.getString(R.string.agent_sign_in_again_title)
        compose.onNodeWithTag("runtime-sign-in-again").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText(ask).fetchSemanticsNodes().isNotEmpty() }
        shot("sign-in-again-confirmation")
        compose.onNodeWithText(compose.activity.getString(R.string.cancel)).performClick()
        compose.waitForIdle()
        compose.onNodeWithText(ask).assertDoesNotExist()
        compose.onNodeWithText(signedIn).assertExists()
        assertEquals(0, starts.get())

        compose.onNodeWithTag("runtime-sign-in-again").performScrollTo().performClick()
        compose.onNodeWithTag("runtime-sign-in-again-confirm").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic method").fetchSemanticsNodes().isNotEmpty() }
        shot("sign-in-again-started")
        assertEquals(1, starts.get())
    }

    /** An older backend names no access level: a listed computer is enough, as on Desktop and iOS. */
    @Test fun aComputerWithoutAccessSignsInFromThePhone() {
        openRuntime("unknown-runtime")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-sign-in-start").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(compose.activity.getString(R.string.agent_ask_owner_sign_in)).assertDoesNotExist()
    }

    /** A computer the device list does not have is not shared with the viewer: its owner signs it in. */
    @Test fun aComputerNotSharedWithYouAsksItsOwner() {
        openRuntime("unlisted-runtime")
        val owner = compose.activity.getString(R.string.agent_ask_owner_sign_in)
        compose.waitUntil(10_000) { compose.onAllNodesWithText(owner).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("runtime-sign-in-start").assertDoesNotExist()
        assertEquals(0, starts.get())
    }

    private fun shotInBothThemes(name: String) {
        for (theme in listOf("dark", "light")) {
            dark.value = theme == "dark"
            shot("$name-$theme")
        }
    }

    /** Into the run's additional test output, which CI uploads with the report. */
    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val output = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File)
            ?: inst.targetContext.getExternalFilesDir(null) ?: return
        output.mkdirs()
        val bitmap = inst.uiAutomation.takeScreenshot() ?: return
        File(output, "runtime-sign-in-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
