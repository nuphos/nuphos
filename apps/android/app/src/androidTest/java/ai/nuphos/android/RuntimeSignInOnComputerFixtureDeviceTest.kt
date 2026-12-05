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
 * A signed-out runtime on a computer the viewer manages signs in from the phone, Box or not,
 * as on Desktop and iOS (#5852). A teammate's computer the viewer only uses still asks its owner.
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
                path.endsWith("/login") && starts.get() == 0 -> 404 to """{"error":{"code":"runtime_login_not_found","message":"none"}}"""
                path.endsWith("/login") -> 200 to login
                path.endsWith("/agent-runtimes") -> 200 to """{"runtimes":[
                    {"id":"own-runtime","provider":"antigravity","label":"Antigravity in Synthetic Mac","status":"active","kind":"local",
                     "local":{"deviceId":"own-mac","deviceLabel":"Synthetic Mac","online":true,"signedIn":false}},
                    {"id":"teammate-runtime","provider":"claude-code","label":"Claude Code in Teammate Mac","status":"active","kind":"local",
                     "local":{"deviceId":"teammate-mac","deviceLabel":"Teammate Mac","online":true,"signedIn":false}}]}"""
                path.endsWith("/agent-runtimes/quota") -> 200 to quotas
                // Neither computer is a Box: one the viewer owns, one a teammate lets them use.
                path.endsWith("/agent/devices") -> 200 to """{"devices":[
                    {"deviceId":"own-mac","label":"Synthetic Mac","online":true,"access":"owner"},
                    {"deviceId":"teammate-mac","label":"Teammate Mac","online":true,"access":"use"}]}"""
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

    private fun showRuntimes(id: String) {
        compose.setContent {
            NuphosTheme(darkTheme = dark.value) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) { RuntimesPage() }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-row-$id").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun openRuntime(id: String) {
        showRuntimes(id)
        shot("runtimes-list")
        compose.onNodeWithTag("runtime-row-$id").performScrollTo().performClick()
    }

    private val signInRequired = """{"quotas":[
        {"runtimeId":"own-runtime","available":false,"reason":"Sign in required"},
        {"runtimeId":"teammate-runtime","available":false,"reason":"Sign in required"}]}"""

    /** As on iOS (#5881): the row says "Signed out", and under it "Sign in required" when the quota says so. */
    @Test fun aSignedOutRowSaysSignedOutAndSignInRequired() {
        quotas = signInRequired
        showRuntimes("teammate-runtime")
        for (theme in listOf("light", "dark")) {
            dark.value = theme == "dark"
            for (id in listOf("own-runtime", "teammate-runtime")) {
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

    /** The runtime picker's rows say the same two lines. */
    @Test fun aSignedOutChoiceSaysSignedOutAndSignInRequired() {
        val runtimes = listOf(
            ai.nuphos.android.data.AgentRuntime("own-runtime", "antigravity", "Antigravity in Synthetic Mac", "active", "local",
                signedIn = false, local = ai.nuphos.android.data.RuntimeHost("own-mac", "Synthetic Mac", true)),
            ai.nuphos.android.data.AgentRuntime("teammate-runtime", "claude-code", "Claude Code in Synthetic Mac", "active", "local",
                signedIn = false, local = ai.nuphos.android.data.RuntimeHost("own-mac", "Synthetic Mac", true)))
        val required = runtimes.associate { it.id to ai.nuphos.android.data.RuntimeQuota(it.id, false, "Sign in required") }
        compose.setContent {
            NuphosTheme(darkTheme = dark.value) {
                ai.nuphos.android.ui.agent.RuntimeChoiceList(runtimes, null, required, enabled = true) {}
            }
        }
        for (theme in listOf("light", "dark")) {
            dark.value = theme == "dark"
            for (runtime in runtimes) {
                val row = compose.onNodeWithContentDescription("Use ${runtime.label}")
                row.assert(hasText("Signed out"))
                row.assert(hasText("Sign in required"))
            }
            shot("signed-out-choices-$theme")
        }
    }

    /** A runtime that is not active says "Disabled" in the runtime picker, as on iOS. */
    @Test fun aDisabledChoiceSaysDisabled() {
        val runtime = ai.nuphos.android.data.AgentRuntime("disabled-runtime", "codex", "Codex in Synthetic Mac", "disabled", "local",
            local = ai.nuphos.android.data.RuntimeHost("own-mac", "Synthetic Mac", true))
        compose.setContent {
            NuphosTheme(darkTheme = dark.value) {
                ai.nuphos.android.ui.agent.RuntimeChoiceList(listOf(runtime), null, emptyMap(), enabled = true) {}
            }
        }
        for (theme in listOf("light", "dark")) {
            dark.value = theme == "dark"
            compose.onNodeWithContentDescription("Use ${runtime.label}").assert(hasText("Disabled"))
            shot("disabled-choice-$theme")
        }
    }

    @Test fun aSignedOutRuntimeOnYourComputerSignsInFromThePhone() {
        openRuntime("own-runtime")
        val start = compose.activity.getString(R.string.agent_start_provider_sign_in)
        try {
            compose.waitUntil(10_000) { compose.onAllNodesWithText(start).fetchSemanticsNodes().isNotEmpty() }
        } catch (e: androidx.compose.ui.test.ComposeTimeoutException) {
            shot("own-computer-no-sign-in")
            fail("A runtime on a computer you manage, not a Box, only says to sign it in on that computer")
        }
        shot("own-computer-sign-in")
        compose.onNodeWithText(start).performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic method").fetchSemanticsNodes().isNotEmpty() }
        shot("own-computer-sign-in-started")
        assertEquals(1, starts.get())
    }

    @Test fun aTeammatesComputerStillAsksItsOwner() {
        openRuntime("teammate-runtime")
        val owner = compose.activity.getString(R.string.agent_ask_owner_sign_in)
        compose.waitUntil(10_000) { compose.onAllNodesWithText(owner).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(compose.activity.getString(R.string.agent_start_provider_sign_in)).assertDoesNotExist()
        shot("teammate-computer-asks-owner")
        assertEquals(0, starts.get())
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
