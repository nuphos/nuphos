package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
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
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeHost
import ai.nuphos.android.ui.onboarding.ConnectAiPage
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
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The required Connect an AI subscription step (#7651): the list, a Box that cannot take a runtime,
 * and a sign-in that is kept. Synthetic HTTP only: never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class ConnectAiFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-connect-ai"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Volatile private var boxState = "running"
    @Volatile private var failCatalog = false
    @Volatile private var catalogCalls = 0
    @Volatile private var loginState = "connected"
    @Volatile private var loginExtra = ""
    @Volatile private var signedInCodex = false
    private val created = CopyOnWriteArrayList<String>()

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("connect-ai-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val (code, body) = when {
                path.endsWith("/agent/devices/box/agents") && request.method == "POST" -> {
                    val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                    created += Regex(""""provider":"([^"]+)"""").find(sent)!!.groupValues[1]
                    val instance = Regex(""""instanceId":"([^"]+)"""").find(sent)!!.groupValues[1]
                    201 to """{"instanceId":"$instance","runtimeId":"made-${created.size}","label":"Made"}"""
                }
                path.endsWith("/made-1/login") -> (if (request.method == "POST") 202 else 200) to
                    """{"attemptId":"00000000-0000-4000-8000-000000000001","state":"$loginState","expiresAt":"2100-01-01T00:00:00Z"$loginExtra}"""
                path.endsWith("/agent-runtimes") -> if (failCatalog) 503 to "{}" else {
                    catalogCalls++
                    200 to """{"runtimes":[
                    {"id":"box-oc","provider":"opencode","label":"OpenCode","status":"active","kind":"local","signedIn":true,
                     "local":{"deviceId":"box","deviceLabel":"My computer","online":true,"signedIn":true}}${if (signedInCodex) """,
                    {"id":"box-codex","provider":"codex","label":"Codex","status":"active","kind":"local","signedIn":true,
                     "local":{"deviceId":"box","deviceLabel":"My computer","online":true,"signedIn":true}}""" else ""}]}"""
                }
                path.endsWith("/agent-runtimes/quota") -> 200 to """{"quotas":[]}"""
                path.endsWith("/agent/devices") -> 200 to """{"devices":[{"deviceId":"box","label":"My computer","online":true,"access":"owner","box":{"state":"$boxState"}}]}"""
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
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("connect_ai_fixture_$name", mode)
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

    private val box = AgentRuntime("box-oc", "opencode", "OpenCode", "active", "local", signedIn = true,
        local = RuntimeHost("box", "My computer", true, "OpenCode", box = true))
    private var connected: AgentRuntime? = null
    private var left = 0

    private fun show(dark: Boolean = false, small: Boolean = false) {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    Box(if (small) Modifier.size(320.dp, 640.dp) else Modifier) {
                        ConnectAiPage("synthetic-connect-ai", team.id, box, onLeave = { left++ }, onConnected = { connected = it })
                    }
                }
            }
        }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        inst.uiAutomation.executeShellCommand("screencap -p /sdcard/Download/ai7651-$name.png").let { fd -> android.os.ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes() } }
    }

    /** The sign-in sheet is a secure window, so the screen capture comes back empty: render its root instead. */
    private fun shotSheet(name: String) {
        compose.waitForIdle()
        val bmp = compose.onNode(isDialog()).captureToImage().asAndroidBitmap()
        val dir = inst.targetContext.getExternalFilesDir("shots")!!.also { it.mkdirs() }
        val file = java.io.File(dir, "$name.png")
        file.outputStream().use { bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        inst.uiAutomation.executeShellCommand("cp ${file.absolutePath} /sdcard/Download/ai7651-$name.png")
            .let { fd -> android.os.ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes() } }
    }

    private fun tag(t: String) = compose.onNodeWithTag(t)
    private fun waitFor(t: String, ms: Long = 20_000) = compose.waitUntil(ms) { compose.onAllNodesWithTag(t).fetchSemanticsNodes().isNotEmpty() }

    @Test fun listsOnlyTheProvidersThatSignInFromAPhoneAndMarksPreviews() {
        show()
        waitFor("onboarding.ai.provider.claude-code")
        shot("list-light")
        listOf("claude-code", "codex", "grok", "antigravity", "codebuddy").forEach {
            tag("onboarding.ai.provider.$it").performScrollTo().assertExists()
        }
        // Opencode, and the providers hidden until their sign-in works on a phone, are not listed.
        listOf("opencode", "dsh", "hermes", "pi", "cursor", "minimax", "copilot", "omp").forEach {
            compose.onAllNodesWithTag("onboarding.ai.provider.$it").assertCountEquals(0)
        }
        compose.onAllNodesWithText("CodeBuddy \u00b7 Preview", substring = true).assertCountEquals(1)
        // No subscription: explains, links to no provider, and can go back without choosing anything.
        tag("onboarding.ai.none").performScrollTo().performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.onboarding_ai_nosub_title)).assertExists()
        listOf("chatgpt.com", "claude.ai").forEach { compose.onAllNodesWithText(it, substring = true).assertCountEquals(0) }
        shot("nosub-light")
        compose.onNodeWithText(compose.activity.getString(R.string.onboarding_ai_nosub_back)).performScrollTo().performClick()
        waitFor("onboarding.ai.provider.claude-code")
        assertNull(connected)
    }

    /** The free OpenCode on the claimed Box is a way on for someone without a subscription (#8508). */
    private fun freeModel(dark: Boolean) {
        show(dark, small = true)
        waitFor("onboarding.ai.provider.claude-code")
        tag("onboarding.ai.none").performScrollTo().performClick()
        waitFor("onboarding.ai.nosub")
        // Whole and in view on a 320 by 640 dp screen, before any scrolling.
        val free = tag("onboarding.ai.nosub.free").assertExists("Someone without a subscription has no way on").assertIsDisplayed().fetchSemanticsNode()
        assertEquals("The free model button is cut off", free.size.height.toFloat(), free.boundsInRoot.height, 1f)
        shot("nosub-free-${if (dark) "dark" else "light"}")
        assertNull(connected)
        tag("onboarding.ai.nosub.free").performClick()
        compose.runOnIdle { assertEquals(box, connected) }
        assertTrue("The free model added a runtime: $created", created.isEmpty())
        assertEquals(0, left)
    }

    @Test fun lightNoSubscriptionStartsWithTheFreeModel() = freeModel(false)
    @Test fun darkNoSubscriptionStartsWithTheFreeModel() = freeModel(true)

    @Test fun aBoxThatCannotTakeARuntimeSaysWhyAndCanRetryOrLeave() {
        boxState = "paused"
        show(dark = true)
        waitFor("onboarding.ai.problem", 40_000)
        compose.onNodeWithText(compose.activity.getString(R.string.onboarding_ai_error_not_ready)).assertExists()
        shot("problem-dark")
        tag("onboarding.ai.provider.claude-code").assertIsNotEnabled()
        boxState = "running"
        tag("onboarding.ai.retry").performClick()
        compose.waitUntil(20_000) { compose.onAllNodesWithTag("onboarding.ai.problem").fetchSemanticsNodes().isEmpty() }
        tag("onboarding.ai.provider.claude-code").assertIsEnabled()
    }

    @Test fun aBackendThatKeepsFailingSaysSoAndLeaveIsOffered() {
        failCatalog = true
        show()
        waitFor("onboarding.ai.problem", 40_000)
        compose.onNodeWithText(compose.activity.getString(R.string.onboarding_ai_error_unreachable)).assertExists()
        shot("unreachable-light")
        tag("onboarding.ai.leave").performClick()
        assertEquals(1, left)
    }

    private fun screens(dark: Boolean) {
        val mode = if (dark) "dark" else "light"
        loginState = "awaiting_authorization"
        loginExtra = ""","verificationUri":"https://example.com/device","userCode":"ABCD-EFGH""""
        show(dark)
        waitFor("onboarding.ai.provider.codex")
        shot("list-$mode")
        tag("onboarding.ai.provider.codex").performScrollTo().performClick()
        waitFor("onboarding.ai.guide")
        shot("guide-$mode")
        tag("onboarding.ai.guide.ready").performScrollTo().performClick()
        compose.waitUntil(30_000) { created.isNotEmpty() }
        waitFor("runtime-sign-in-start", 30_000)
        Thread.sleep(1500)
        shotSheet("signin-$mode")
        tag("runtime-sign-in-start").performClick()
        Thread.sleep(4000)
        shotSheet("signin-after-$mode")
    }

    @Test fun lightGuideAndSignInScreens() = screens(false)
    @Test fun darkGuideAndSignInScreens() = screens(true)

    private fun connectedScreen(dark: Boolean) {
        signedInCodex = true
        show(dark)
        waitFor("onboarding.ai.connected")
        shot("connected-${if (dark) "dark" else "light"}")
        tag("onboarding.ai.continue").performClick()
        assertEquals("box-codex", connected?.id)
    }

    @Test fun lightAlreadyConnectedReturn() = connectedScreen(false)
    @Test fun darkAlreadyConnectedReturn() = connectedScreen(true)
}
