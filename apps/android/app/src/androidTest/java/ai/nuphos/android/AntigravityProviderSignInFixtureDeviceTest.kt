package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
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
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Signing in to an Antigravity runtime on a computer offers a Gemini API key or a Google Cloud
 * project as well as a Google account (#7485). The computer's runtime sends the choices as `choose`
 * and `input` steps; this checks that the phone shows them, hides both secrets, sends back exactly
 * what was chosen or typed, and says why a sign-in failed. Synthetic HTTP only: never touches a
 * live API.
 */
@RunWith(AndroidJUnit4::class)
class AntigravityProviderSignInFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-antigravity-provider"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    /** The step the runtime shows now, and the ones it answers with to each answer, in order. */
    @Volatile private var current = choose("How do you want to sign in?",
        "google" to "Google account", "gemini" to "Gemini API key", "google-cloud" to "Google Cloud")
    private val answers = CopyOnWriteArrayList<String>()
    private val replies = CopyOnWriteArrayList<String>()

    private fun login(state: String, extra: String = "") =
        """{"attemptId":"00000000-0000-4000-8000-000000000001","state":"$state","expiresAt":"2100-01-01T00:00:00Z"$extra}"""
    private fun choose(message: String, vararg options: Pair<String, String>) = login("awaiting_authorization",
        ""","step":{"kind":"choose","message":"$message","options":[${options.joinToString(",") { """{"value":"${it.first}","label":"${it.second}"}""" }}]}""")
    private fun input(message: String, placeholder: String? = null, secret: Boolean = false) = login("awaiting_authorization",
        ""","step":{"kind":"input","message":"$message"${placeholder?.let { ""","placeholder":"$it"""" } ?: ""}${if (secret) ""","secret":true""" else ""}}""")

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("antigravity-provider-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val (code, body) = when {
                path.endsWith("/own-runtime/login/code") -> {
                    val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                    answers += Regex(""""code":"((?:[^"\\]|\\.)*)"""").find(sent)!!.groupValues[1]
                    if (replies.isNotEmpty()) current = replies.removeAt(0)
                    200 to current
                }
                path.endsWith("/own-runtime/login") -> (if (request.method == "POST") 202 else 200) to current
                path.endsWith("/own-runtime/status") -> 200 to """{"online":true}"""
                path.endsWith("/agent-runtimes") -> 200 to """{"runtimes":[
                    {"id":"own-runtime","provider":"antigravity","label":"Antigravity in Synthetic Mac","status":"active","kind":"local",
                     "local":{"deviceId":"own-mac","deviceLabel":"Synthetic Mac","online":true,"signedIn":false}}]}"""
                path.endsWith("/agent-runtimes/quota") -> 200 to """{"quotas":[]}"""
                path.endsWith("/agent/devices") -> 200 to """{"devices":[{"deviceId":"own-mac","label":"Synthetic Mac","online":true,"access":"owner"}]}"""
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
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("antigravity_provider_fixture_$name", mode)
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

    private fun startSignIn() {
        compose.setContent {
            NuphosTheme(darkTheme = false) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) { RuntimesPage() }
            }
        }
        // Signed out, it is not listed: New runtime signs it in.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("new-runtime-own-mac").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("new-runtime-own-mac").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("new-runtime-provider-antigravity").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("new-runtime-provider-antigravity").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-sign-in-start").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("runtime-sign-in-start").performScrollTo().performClick()
    }

    private fun see(text: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun pick(label: String, next: String? = null) {
        next?.let { replies += it }
        compose.onNodeWithText(label).performScrollTo().performClick()
    }

    /** Types into the one field the step shows, then taps Continue. */
    private fun answer(text: String, next: String) {
        replies += next
        compose.onNode(hasSetTextAction()).performTextInput(text)
        compose.onNodeWithText(compose.activity.getString(R.string.agent_continue)).performScrollTo().performClick()
    }

    @Test fun aGeminiKeyIsChosenTypedHiddenAndSentAsTyped() {
        startSignIn()
        see("Gemini API key")
        compose.onNodeWithText("Google account").assertExists()
        compose.onNodeWithText("Google Cloud").assertExists()

        pick("Gemini API key", choose("Which endpoint serves Gemini?", "api" to "Google Gemini API", "custom" to "A gateway that serves it"))
        see("Google Gemini API")

        pick("Google Gemini API", input("Gemini API key", secret = true))
        see("Gemini API key")
        compose.onNode(hasSetTextAction()).performTextInput("gm-fictional-key-0123456789")
        compose.onAllNodes(shows("gm-fictional-key-0123456789")).assertCountEquals(0)

        replies += login("failed", ""","error":"Key rejected"""")
        compose.onNodeWithText(compose.activity.getString(R.string.agent_continue)).performScrollTo().performClick()
        see("Key rejected")
        compose.onNodeWithText(compose.activity.getString(R.string.try_again)).assertExists()

        assertEquals(listOf("gemini", "api", "gm-fictional-key-0123456789"), answers.toList())
    }

    @Test fun aGoogleCloudProjectIsTypedAndItsKeyIsHiddenAndSentAsTyped() {
        startSignIn()
        see("Google Cloud")
        pick("Google Cloud", input("Google Cloud project ID", "my-project"))
        see("Google Cloud project ID")
        answer("acme-fictional-project", input("Location", "global, us, or eu"))
        see("Location")
        answer("global", input("Service account key (JSON on one line)", secret = true))
        see("Service account key (JSON on one line)")
        val json = """{"type":"service_account","project_id":"acme-fictional-project"}"""
        compose.onNode(hasSetTextAction()).performTextInput(json)
        compose.onAllNodes(shows("service_account")).assertCountEquals(0)

        replies += login("connected")
        compose.onNodeWithText(compose.activity.getString(R.string.agent_continue)).performScrollTo().performClick()
        see(compose.activity.getString(R.string.agent_signin_ready, "Antigravity in Synthetic Mac"))

        assertEquals(listOf("google-cloud", "acme-fictional-project", "global", json.replace("\"", "\\\"")), answers.toList())
    }

    /** Into the run's additional test output, which CI uploads with the report. */
    /** What is on screen: a password field keeps the typed value in `InputText` and shows only dots. */
    private fun shows(text: String) = SemanticsMatcher("shows $text") { node ->
        node.config.getOrNull(SemanticsProperties.EditableText)?.text?.contains(text) == true ||
            node.config.getOrNull(SemanticsProperties.Text)?.any { it.text.contains(text) } == true
    }

    /** #5735: an https callback (Google shows the code) must ask for the code, not for a loopback address. */
    @Test fun anHttpsCallbackAsksForTheCodeNotAnAddress() {
        current = login("awaiting_authorization",
            ""","step":{"kind":"browser","message":"Sign in with Google","url":"https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback","paste":"address"}""")
        startSignIn()
        see(compose.activity.getString(R.string.agent_signin_paste_code))
        compose.onAllNodesWithText(compose.activity.getString(R.string.agent_signin_paste_address)).assertCountEquals(0)
    }

    /** The runtime's plain `authorize` frame: a Google URL with no step. The sheet must offer the field, not wait forever. */
    @Test fun aPlainAuthorizeUrlWithNoStepOffersTheCodeFieldInsteadOfWaiting() {
        current = login("awaiting_authorization",
            ""","authorizationUrl":"https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2Foauth2callback"""")
        startSignIn()
        see(compose.activity.getString(R.string.agent_signin_paste_code))
    }
}
