package ai.nuphos.android

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.app.Application
import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.os.Bundle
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
import androidx.compose.ui.test.isEnabled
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
import okhttp3.Request
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The first Bot's Connect Gmail (#5851) against a real backend: `scripts/e2e/android-personal-stack.ts`
 * starts one, and its `personal.json` gives this test its arguments (`personalPort`,
 * `personalStagePort`, `personalToken`, `personalTeam`, `personalBot`, `personalChat`). Skipped
 * without them. `start`, the Custom Tab, the backend's callback page, the return through the
 * manifest and MainActivity, and `complete` are all real; Google's consent and code exchange can't
 * run without a Google client of our own, so the stack's stand-in stages the grant the callback
 * would have staged.
 */
@RunWith(AndroidJUnit4::class)
class OnboardingPersonalConnectLiveDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val port = args.getString("personalPort")
    private val token = args.getString("personalToken").orEmpty()
    private val plain = OkHttpClient()
    private val requests = CopyOnWriteArrayList<String>()
    private val opened = CopyOnWriteArrayList<Uri>()
    private lateinit var store: AgentStore
    private lateinit var original: OkHttpClient
    private lateinit var browser: Instrumentation.ActivityMonitor
    private var savedAccess: Any? = null
    private var savedOnRevoked: () -> Unit = {}
    private var shown: Activity? = null
    private var launch: Intent? = null
    /**
     * The real browser stops MainActivity, so the return runs onStart, then onNewIntent (which keeps
     * the return as its intent), then onResume; ActivityScenario matches its Activity by the launch
     * intent and would miss that resume. Give the launch intent back after onNewIntent took the return.
     */
    private val keepLaunch = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityPreResumed(activity: Activity) { if (activity === shown) activity.intent = launch }
        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
        override fun onActivityStarted(activity: Activity) {}
        override fun onActivityResumed(activity: Activity) {}
        override fun onActivityPaused(activity: Activity) {}
        override fun onActivityStopped(activity: Activity) {}
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        override fun onActivityDestroyed(activity: Activity) {}
    }
    private val application get() = inst.targetContext.applicationContext as Application
    /** The sign-in kept across the Activity, as Root's store keeps it in preferences. */
    private val saved = object : PersonalPendingStorage {
        @Volatile var value: PersonalPending? = null
        override fun read() = value
        override fun write(pending: PersonalPending?) { value = pending }
    }
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    private fun string(id: Int, vararg format: Any) = inst.targetContext.getString(id, *format)

    @Before fun before() {
        assumeTrue("Needs the personal stack's arguments", port != null)
        stand("reset")
        // Watches the Custom Tab's https ACTION_VIEW without stopping it: the browser really opens.
        browser = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                if (intent.action == Intent.ACTION_VIEW && intent.data?.scheme == "https") opened += intent.data!!
                return null
            }
        }
        inst.addMonitor(browser)
        application.registerActivityLifecycleCallbacks(keepLaunch)
        // Every request goes to the local backend, reached through `adb reverse`, as the stack's user.
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, original.newBuilder().addInterceptor { chain ->
            val request = chain.request()
            requests += "${request.method} ${request.url.encodedPath}"
            val url = request.url.newBuilder().scheme("http").host("127.0.0.1").port(port!!.toInt()).build()
            chain.proceed(request.newBuilder().url(url).header("Authorization", "Bearer $token").build())
        }.build())
        inst.runOnMainSync {
            savedAccess = access().value
            savedOnRevoked = AiAccess.onRevoked
            AiAccess.onRevoked = {}
        }
    }

    @After fun after() {
        if (port == null) return
        inst.removeMonitor(browser)
        application.unregisterActivityLifecycleCallbacks(keepLaunch)
        PersonalCredentialIntents.callback.value = null
        if (::store.isInitialized) inst.runOnMainSync {
            store.disposeForConsent()
            access().value = savedAccess
            AiAccess.onRevoked = savedOnRevoked
        }
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
        stand("reset")
    }

    /** The stack's stand-in for Google, and its view of the database. */
    private fun stand(path: String): JSONObject {
        val response = plain.newCall(Request.Builder().url("http://127.0.0.1:${args.getString("personalStagePort")}/$path").build()).execute()
        return response.use { JSONObject(it.body.string()).also { body -> assertTrue("$path: $body", it.isSuccessful) } }
    }

    private fun render(dark: Boolean = false) {
        val team = args.getString("personalTeam")!!
        val bot = args.getString("personalBot")!!
        val target = OnboardingBotChat(team, args.getString("personalChat")!!, "Alex's assistant", bot, listOf("gmail", "google-calendar", "linear"))
        // A store as Root builds one per Activity; the sign-in comes back from [saved].
        val connectors = ConnectorsStore(ConnectorApi(token), personalStorage = saved)
        compose.runOnIdle {
            // MainActivity's own AuthSession has no signed-in member and revokes AI access once it has
            // started; grant it again now that it has, as the signed-in app would have.
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, compose.activity)
            store.acceptMemberships(listOf(Team(team, "E2E")), team)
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
        compose.waitUntil(20_000) { compose.onAllNodes(hasTestTag("onboarding.connect.gmail")).fetchSemanticsNodes().isNotEmpty() }
    }

    /** Connect: the real `start`, then Google's authorize page in a real Custom Tab. */
    private fun connect(): String {
        compose.onNodeWithTag("onboarding.connect.gmail").performClick()
        compose.waitUntil(20_000) { opened.isNotEmpty() }
        val url = opened.single()
        val state = saved.value?.state
        assertNotNull(state)
        assertEquals("accounts.google.com", url.host)
        assertEquals(state, url.getQueryParameter("state"))
        assertEquals("https://e2e-backend.invalid/personal-credentials/gmail/callback", url.getQueryParameter("redirect_uri"))
        assertEquals("S256", url.getQueryParameter("code_challenge_method"))
        assertTrue(requests.contains("POST /personal-credentials/gmail/start"))
        // The browser is in front: the app is away.
        compose.waitUntil(20_000) { compose.activityRule.scenario.state != Lifecycle.State.RESUMED }
        Thread.sleep(3_000)
        shoot("browser")
        return state!!
    }

    /** The browser's redirect back to the app, through the manifest and MainActivity. */
    private fun returnToApp(data: String) {
        inst.targetContext.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(data)).setPackage(inst.targetContext.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        // MainActivity (singleTask) takes it in onNewIntent; keepLaunch restores the launch intent.
        inst.waitForIdleSync()
    }

    private fun connectStays() = compose.waitUntil(20_000) {
        compose.onAllNodes(hasTestTag("onboarding.connect.gmail") and isEnabled() and
            hasText(string(R.string.onboarding_connector_connect, "Gmail"))).fetchSemanticsNodes().isNotEmpty()
    }

    private fun nothingSaved() {
        val db = stand("saved")
        assertFalse(db.toString(), db.optJSONArray("personalCredentialIds")?.toString().orEmpty().contains("gmail"))
        assertEquals(db.toString(), 0, db.getJSONArray("grants").length())
        assertFalse(requests.any { it.endsWith("/complete") })
    }

    private fun connectGmail(dark: Boolean) {
        render(dark)
        val state = connect()
        // Stand-in for Google's consent and code exchange.
        val code = stand("stage?state=${Uri.encode(state)}").getString("code")
        returnToApp("nuphos://personal-credential?provider=gmail&state=${Uri.encode(state)}&code=${Uri.encode(code)}")
        compose.waitUntil(30_000) { compose.onAllNodes(hasText(string(R.string.onboarding_connector_try, "Gmail"))).fetchSemanticsNodes().isNotEmpty() }
        assertTrue(requests.contains("POST /personal-credentials/gmail/complete"))
        val db = stand("saved")
        assertEquals(db.toString(), "[\"gmail\"]", db.getJSONArray("personalCredentialIds").toString())
        val grant = db.getJSONArray("grants").getJSONObject(0)
        assertEquals("gmail", grant.getString("provider"))
        assertEquals("alex@example.com", grant.getString("login"))
        assertEquals(args.getString("personalTeam"), grant.getString("teamId"))
        assertEquals(null, saved.value)
        capture("onboarding-personal-live-${if (dark) "dark" else "light"}.png")
    }

    @Test fun connectGmailOnTheRealBackendTurnsIntoTryLight() = connectGmail(dark = false)

    @Test fun connectGmailOnTheRealBackendTurnsIntoTryDark() = connectGmail(dark = true)

    @Test fun aRefusedConsentComesBackFromTheCallbackAndLeavesConnect() {
        render()
        val state = connect()
        // The backend's own callback page for Google's refusal, and the deep link it opens.
        val page = plain.newCall(Request.Builder()
            .url("http://127.0.0.1:$port/personal-credentials/gmail/callback?state=${Uri.encode(state)}&error=access_denied").build())
            .execute().use { it.body.string() }
        val link = Regex("""<a class="btn" href="([^"]+)">""").find(page)!!.groupValues[1].replace("&amp;", "&")
        assertEquals("nuphos://personal-credential?provider=gmail&error=access_denied", link)
        returnToApp(link)
        compose.waitUntil(20_000) { compose.onAllNodes(hasText(string(R.string.onboarding_connector_failed))).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(1, compose.onAllNodes(hasText(string(R.string.storetext_connectors_auth_canceled))).fetchSemanticsNodes().size)
        capture("onboarding-personal-live-refused.png")
        nothingSaved()
    }

    @Test fun closingTheBrowserLeavesConnect() {
        render()
        connect()
        // Closed with Back, as a member would; Google's page may have its own history to go back through.
        repeat(4) {
            if (compose.activityRule.scenario.state == Lifecycle.State.RESUMED) return@repeat
            inst.uiAutomation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
            Thread.sleep(1_500)
        }
        connectStays()
        // Cancelled quietly, as iOS: no failure dialog.
        assertEquals(0, compose.onAllNodes(hasText(string(R.string.onboarding_connector_failed))).fetchSemanticsNodes().size)
        assertEquals(null, saved.value)
        nothingSaved()
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        java.io.File(compose.activity.getExternalFilesDir(null), name).outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun shoot(name: String) {
        java.io.File(inst.targetContext.getExternalFilesDir(null), "onboarding-personal-live-$name.png").outputStream().use {
            inst.uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }
}
