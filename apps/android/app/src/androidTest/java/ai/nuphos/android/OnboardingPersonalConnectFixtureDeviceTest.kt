package ai.nuphos.android

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.OnboardingBotChat
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PersonalCredentialIntents
import ai.nuphos.android.session.PersonalCredentialReturns
import ai.nuphos.android.session.PersonalPending
import ai.nuphos.android.session.PersonalPendingStorage
import ai.nuphos.android.ui.chats.OnboardingConnectorActions
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The first Bot's Connect Gmail (#5851) end to end on a device, with the backend stubbed: the
 * member's own sign-in starts, asks for the browser, comes back through the manifest's
 * `nuphos://personal-credential` and MainActivity, is claimed, and the Bot's session is given the
 * new Personal Credential, so the button turns into Try. The browser is intercepted, so no browser
 * or Google page is involved; the test sends the return itself.
 */
@RunWith(AndroidJUnit4::class)
class OnboardingPersonalConnectFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val token = "synthetic-personal-connect"
    private val team = Team("cccccccccccccccccccccccc", "Fixture Team")
    private val botId = "fixture-bot"
    private val requests = CopyOnWriteArrayList<String>()
    private lateinit var store: AgentStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private var savedOnRevoked: () -> Unit = {}
    @Volatile private var claimed = false
    private var shown: Activity? = null
    private var launch: Intent? = null
    private lateinit var browser: Instrumentation.ActivityMonitor
    /** The sign-in kept across the Activity, as Root's store keeps it in preferences. */
    private val saved = object : PersonalPendingStorage {
        @Volatile var value: PersonalPending? = null
        override fun read() = value
        override fun write(pending: PersonalPending?) { value = pending }
    }
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun body(request: Request) = request.body?.let { Buffer().also(it::writeTo).readUtf8() }.orEmpty()

    @Before fun before() {
        // The Custom Tab's https ACTION_VIEW is answered here instead of opening a browser.
        browser = InstrumentationRegistry.getInstrumentation().addMonitor(IntentFilter(Intent.ACTION_VIEW).apply { addDataScheme("https") },
            Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null), true)
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            requests += "${request.method} $path ${body(request)}"
            val text = when {
                path == "/agent/credential-options" -> if (claimed)
                    """{"options":{"personalCredentials":[{"provider":"gmail","login":"alex@example.com"}]}}"""
                    else """{"options":{}}"""
                path == "/personal-credentials/gmail/start" ->
                    """{"authorizeUrl":"https://accounts.example.com/o/oauth2/auth?fixture=1","state":"fixture-state"}"""
                path == "/personal-credentials/gmail/complete" -> { claimed = true; """{"provider":"gmail"}""" }
                path == "/agent/conversations/$botId" && request.method == "GET" -> """{"messages":[]}"""
                path == "/agent/conversations/$botId/credentials" -> """{}"""
                else -> """{"conversations":[],"hasMore":false}"""
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(text.toResponseBody(Http.jsonMedia)).build()
        }.build())
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            savedAccess = access().value
            savedOnRevoked = AiAccess.onRevoked
            AiAccess.onRevoked = {}
        }
    }

    @After fun after() {
        // MainActivity (singleTask) keeps a return from onNewIntent as its intent, which ActivityScenario
        // no longer matches to the Activity it launched; give it back its launch intent before the rule
        // closes it. The test has seen its last return take effect, so no onNewIntent is still to come.
        InstrumentationRegistry.getInstrumentation().runOnMainSync { shown?.intent = launch }
        InstrumentationRegistry.getInstrumentation().removeMonitor(browser)
        PersonalCredentialIntents.callback.value = null
        if (::store.isInitialized) InstrumentationRegistry.getInstrumentation().runOnMainSync {
            store.disposeForConsent()
            access().value = savedAccess
            AiAccess.onRevoked = savedOnRevoked
        }
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun render(dark: Boolean = false) {
        val target = OnboardingBotChat(team.id, botId, "Alex's assistant", botId, listOf("gmail", "google-calendar", "linear"))
        // A new store per render, as Root builds one per Activity; the sign-in comes back from [saved].
        val connectors = ConnectorsStore(ConnectorApi(token), personalStorage = saved)
        compose.runOnIdle {
            // MainActivity's own AuthSession has no signed-in member and revokes AI access once it has
            // started; grant it again now that it has, as the signed-in app would have.
            AiAccess.activate(token); AiAccess.grant(token)
            // AgentStore binds the access revision it is built under, so it is built after the grant.
            if (::store.isInitialized) store.disposeForConsent()
            store = AgentStore(token, compose.activity)
            store.acceptMemberships(listOf(team), team.id)
            shown = compose.activity
            launch = Intent(compose.activity.intent)
            compose.activity.setContent {
                PersonalCredentialReturns(connectors) // as Home does
                NuphosTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                        Column {
                            Text(
                                "Hi Alex! Gmail, Google Drive and Google Calendar sign in with your own Google account. Tap Connect below.",
                                Modifier.padding(16.dp),
                            )
                            OnboardingConnectorActions(target, store, connectors, token) {}
                        }
                    }
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("onboarding.connect.gmail")).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun browserAsked() {
        compose.waitUntil(15_000) { browser.hits == 1 }
        assertTrue(requests.any { it.startsWith("POST /personal-credentials/gmail/start") })
        assertEquals("fixture-state", saved.value?.state)
    }

    private fun tryShown() {
        val tryGmail = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.onboarding_connector_try, "Gmail")
        compose.waitUntil(20_000) { compose.onAllNodes(hasText(tryGmail)).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(requests.any { it.startsWith("POST /personal-credentials/gmail/complete") &&
            it.contains("\"state\":\"fixture-state\"") && it.contains("\"code\":\"fixture-code\"") })
        val patch = requests.single { it.startsWith("PATCH /agent/conversations/$botId/credentials") }
        assertTrue(patch, patch.contains("\"personalCredentialIds\":[\"gmail\"]"))
        // Its team: the member's own sign-in needs no admin and no team connector route.
        assertFalse(requests.any { it.contains("/connectors") })
        assertEquals(null, saved.value)
    }

    /** The browser's redirect back to the app, through the manifest and MainActivity. */
    private fun returnToApp(data: String) {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        app.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(data)).setPackage(app.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    }

    private fun connectGmail(dark: Boolean) {
        render(dark)
        compose.onNodeWithTag("onboarding.connect.gmail").performClick()
        browserAsked()
        returnToApp("nuphos://personal-credential?provider=gmail&state=fixture-state&code=fixture-code")
        tryShown()
        capture("onboarding-personal-connect-${if (dark) "dark" else "light"}.png")
    }

    @Test fun connectGmailSignsInAndGivesTheBotItsCredentialLight() = connectGmail(dark = false)

    @Test fun connectGmailSignsInAndGivesTheBotItsCredentialDark() = connectGmail(dark = true)

    @Test fun anActivityRebuiltWhileTheBrowserIsUpStillTurnsIntoTry() {
        render()
        compose.onNodeWithTag("onboarding.connect.gmail").performClick()
        browserAsked()
        // The system destroyed the Activity behind the browser: its chat and store are gone.
        compose.activityRule.scenario.recreate()
        render()
        returnToApp("nuphos://personal-credential?provider=gmail&state=fixture-state&code=fixture-code")
        tryShown()
    }

    @Test fun aBrowserClosedWithoutSigningInLeavesConnect() {
        render()
        compose.onNodeWithTag("onboarding.connect.gmail").performClick()
        browserAsked()
        // Away while the browser is up, then back with no return.
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        // Compose's test dispatcher runs effects only when the test syncs; let them see the app away,
        // as they would while a real Custom Tab is up, before it comes back.
        compose.waitForIdle()
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(15_000) {
            compose.onAllNodes(hasTestTag("onboarding.connect.gmail") and androidx.compose.ui.test.isEnabled() and
                hasText(InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.onboarding_connector_connect, "Gmail")))
                .fetchSemanticsNodes().isNotEmpty()
        }
        assertFalse(requests.any { it.contains("/complete") || it.startsWith("PATCH") })
        assertEquals(null, saved.value)
        // Cancelled quietly, as iOS: no failure dialog.
        val failed = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.onboarding_connector_failed)
        assertEquals(0, compose.onAllNodes(hasText(failed)).fetchSemanticsNodes().size)
    }

    @Test fun anUnrelatedReturnIsIgnoredAndTheRealOneStillSignsIn() {
        render()
        compose.onNodeWithTag("onboarding.connect.gmail").performClick()
        browserAsked()
        returnToApp("nuphos://personal-credential?provider=gmail&state=someone-else&code=fixture-code")
        assertFalse(requests.any { it.contains("/complete") })
        assertEquals("fixture-state", saved.value?.state)
        returnToApp("nuphos://personal-credential?provider=gmail&state=fixture-state&code=fixture-code")
        tryShown()
        val failed = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.onboarding_connector_failed)
        assertEquals(0, compose.onAllNodes(hasText(failed)).fetchSemanticsNodes().size)
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        java.io.File(compose.activity.getExternalFilesDir(null), name).outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }
}
