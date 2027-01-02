package ai.nuphos.android

import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.OnboardingEvents
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.onboarding.CloudOnboardingTour
import ai.nuphos.android.ui.onboarding.NotificationsPage
import ai.nuphos.android.ui.profile.ConsentScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** What each onboarding page records, tapped through as a person does. The backend is stubbed. */
@RunWith(AndroidJUnit4::class)
class OnboardingEventsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext
    private val team = "cccccccccccccccccccccccc"
    private lateinit var original: OkHttpClient
    private lateinit var tokens: TokenStore
    private lateinit var auth: AuthSession
    private var savedAccess: Any? = null
    private val sent = CopyOnWriteArrayList<String>()
    private val events = OnboardingEvents { event, properties ->
        sent += listOfNotNull(event.removePrefix("onboarding_"), properties["step"], properties["reason"]).joinToString(" ")
    }

    @Volatile private var teamsCode = 200
    @Volatile private var boxState = "running"
    @Volatile private var signedInCodex = true
    @Volatile private var signedOutClaude = false
    @Volatile private var attempt = 1
    @Volatile private var loginState = "awaiting_authorization"
    @Volatile private var loginReads = 0
    @Volatile private var startCode = 202
    @Volatile private var loginStep = "null"
    @Volatile private var createCode = 500
    @Volatile private var consentCode = 200
    @Volatile private var consented = false

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        inst.uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val (code, text) = when {
                path == "/teams" -> teamsCode to """{"teams":[{"id":"$team","name":"Fixture Team","isOwner":true}]}"""
                path == "/agent/devices" -> 200 to
                    """{"devices":[{"deviceId":"box-1","label":"Computer 1","online":true,"access":"owner","box":{"state":"$boxState"}}]}"""
                path == "/teams/$team/agent-runtimes" -> 200 to """{"runtimes":[
                    {"id":"opencode-1","provider":"opencode","label":"OpenCode","status":"active","kind":"local","signedIn":true,
                     "local":{"deviceId":"box-1","online":true,"signedIn":true}}${if (signedInCodex) """,
                    {"id":"codex-1","provider":"codex","label":"Codex","status":"active","kind":"local","signedIn":true,
                     "local":{"deviceId":"box-1","online":true,"signedIn":true}}""" else ""}${if (signedOutClaude) """,
                    {"id":"claude-1","provider":"claude-code","label":"Claude Code","status":"active","kind":"local","signedIn":false,
                     "local":{"deviceId":"box-1","online":true,"signedIn":false}}""" else ""}]}"""
                path.endsWith("/claude-1/status") -> 200 to """{"online":true}"""
                path.endsWith("/claude-1/login") && request.method == "DELETE" -> 204 to "{}".also { loginState = "cancelled" }
                path.endsWith("/claude-1/login/code") -> 503 to "{}"
                path.endsWith("/claude-1/login") -> {
                    if (request.method == "GET") loginReads++
                    (if (request.method == "POST") startCode else 200) to """{"attemptId":"00000000-0000-4000-8000-00000000000$attempt",
                        "state":"$loginState","expiresAt":"2100-01-01T00:00:00Z","error":"Synthetic provider error",
                        "verificationUri":"https://example.com/device","userCode":"ABCD-EFGH","step":$loginStep}"""
                }
                path == "/agent/bot-faces" -> 200 to """{"faces":["05-rembrandt"]}"""
                path == "/agent/bot-imports/preview" -> createCode to
                    """{"id":"batch","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"applied","privateChatId":"chat-1"}]}"""
                path == "/agent/conversations/bot-1/title" -> 200 to """{"title":"Ada"}"""
                path.startsWith("/agent/conversations/") -> 200 to "{}"
                path.endsWith("/ai-consent") -> {
                    if (request.method != "GET" && consentCode == 200) consented = true
                    (if (request.method == "GET") 200 else consentCode) to """{"version":"${AccountApi.AI_CONSENT_VERSION}","accepted":$consented}"""
                }
                path.endsWith("/auth/me") -> 200 to """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                else -> 404 to "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(text.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val application = app.applicationContext as NuphosApplication
        tokens = TokenStore(object : ContextWrapper(application) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("onboarding_events_$name", mode)
        })
        tokens.write("synthetic-onboarding-events")
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(application, tokens)
            auth.restore()
        }
        val deadline = System.currentTimeMillis() + 10_000
        var ready = false
        while (!ready && System.currentTimeMillis() < deadline) {
            inst.runOnMainSync { ready = auth.user != null && auth.consentVersion != null && !auth.consentBusy }
            Thread.sleep(50)
        }
        assertTrue("The synthetic sign-in did not finish", ready)
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) = compose.runOnIdle {
        compose.activity.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) { content() } } }
    }

    private fun tour(startPage: Int, resuming: Boolean = false) = show {
        CloudOnboardingTour(more = {}, onFinish = {}, startPage = startPage, token = "synthetic-onboarding-events",
            resuming = resuming, events = events)
    }

    private fun waitFor(tag: String, timeout: Long = 30_000) =
        compose.waitUntil(timeout) { compose.onAllNodes(hasTestTag(tag) and isEnabled()).fetchSemanticsNodes().isNotEmpty() }

    private fun tap(tag: String) {
        waitFor(tag)
        compose.onNodeWithTag(tag).performClick()
    }

    private fun waitForText(text: Int) =
        compose.waitUntil(30_000) { compose.onAllNodes(hasText(app.getString(text))).fetchSemanticsNodes().isNotEmpty() }

    /** Waits for [count] events without failing itself, so a missing one is reported by what was sent. */
    private fun waitForSent(count: Int) {
        val deadline = System.currentTimeMillis() + 15_000
        while (sent.size < count && System.currentTimeMillis() < deadline) {
            compose.waitForIdle()
            Thread.sleep(50)
        }
    }

    private fun assertSent(vararg expected: String) {
        waitForSent(expected.size)
        compose.waitForIdle()
        assertEquals(expected.toList(), sent.toList())
    }

    private fun back() {
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
    }

    @Test fun theTourRecordsEachPageOnceAndWhatWasTapped() {
        tour(startPage = 0)
        tap("onboarding.continue")
        waitFor("onboarding.page.1")
        back()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("onboarding.page.1")).fetchSemanticsNodes().isEmpty() }
        tap("onboarding.continue")
        tap("onboarding.next")
        waitFor("onboarding.page.2")
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("onboarding.page.1")).fetchSemanticsNodes().isEmpty() }
        waitFor("onboarding.next")
        // No tool picked: Skip.
        tap("onboarding.next")
        waitFor("onboarding.page.3")
        back()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("onboarding.page.3")).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("onboarding.tool.linear").performScrollTo().performClick()
        tap("onboarding.next")
        waitForText(R.string.onboarding_notifications_on)
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("onboarding.page.2")).fetchSemanticsNodes().isEmpty() }
        tap("onboarding.next")
        waitForText(R.string.onboarding_claim_title_offer)
        tap("onboarding.claim.skip")
        assertSent(
            "step_viewed bots", "step_completed bots",
            "step_viewed computer", "step_completed bots", "step_completed computer",
            "step_viewed tools", "step_skipped tools",
            "step_viewed notifications", "step_completed tools", "step_completed notifications",
            "step_viewed claim", "step_skipped claim",
        )
    }

    @Test fun laterIsToldApartFromContinue() {
        val taps = mutableListOf<String>()
        show { NotificationsPage(animate = false, next = { taps += "next" }, later = { taps += "later" }, allowed = { false }) }
        tap("onboarding.later")
        compose.runOnIdle { assertEquals(listOf("later"), taps) }
    }

    @Test fun aClaimGoesOnToAnAiSubscriptionAndTheFirstBot() {
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        waitForText(R.string.onboarding_claim_title_ready)
        tap("onboarding.next")
        tap("onboarding.ai.continue")
        waitForText(R.string.onboarding_claim_create)
        tap("onboarding.next")
        waitForSent(6)
        assertEquals("step_failed create_bot server_error", sent.lastOrNull())
        createCode = 200
        tap("onboarding.next")
        assertSent(
            "step_viewed claim", "step_completed claim",
            "step_viewed connect_ai", "step_completed connect_ai",
            "step_viewed create_bot", "step_failed create_bot server_error",
            "step_completed create_bot", "completed",
        )
    }

    @Test fun aResumedRunRecordsFromTheClaimOn() {
        tour(startPage = 0, resuming = true)
        // Already claimed: the computer comes up without a tap.
        waitForText(R.string.onboarding_claim_title_ready)
        assertSent("step_viewed claim")
        tap("onboarding.next")
        waitFor("onboarding.ai.continue")
        assertSent("step_viewed claim", "step_completed claim", "step_viewed connect_ai")
    }

    @Test fun leavingAfterTheFirstBotFailedSkipsTheBot() {
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        waitForText(R.string.onboarding_claim_title_ready)
        tap("onboarding.next")
        tap("onboarding.ai.continue")
        waitForText(R.string.onboarding_claim_create)
        tap("onboarding.next")
        waitForSent(6)
        tap("onboarding.claim.skip")
        assertSent(
            "step_viewed claim", "step_completed claim",
            "step_viewed connect_ai", "step_completed connect_ai",
            "step_viewed create_bot", "step_failed create_bot server_error", "step_skipped create_bot",
        )
    }

    @Test fun startingWithTheFreeModelSkipsTheAiStepOnce() {
        signedInCodex = false
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        waitForText(R.string.onboarding_claim_title_ready)
        tap("onboarding.next")
        waitFor("onboarding.ai.none")
        compose.onNodeWithTag("onboarding.ai.none").performScrollTo().performClick()
        tap("onboarding.ai.nosub.free")
        waitForText(R.string.onboarding_claim_create)
        assertSent(
            "step_viewed claim", "step_completed claim",
            "step_viewed connect_ai", "step_skipped connect_ai", "step_viewed create_bot",
        )
    }

    @Test fun aClaimTheBackendRefusesIsAFailureWithItsKind() {
        teamsCode = 503
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        assertSent("step_viewed claim", "step_failed claim server_error")
    }

    @Test fun aComputerThatDidNotStartIsNoComputer() {
        boxState = "error"
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        assertSent("step_viewed claim", "step_failed claim no_computer")
    }

    @Test fun aBoxThatCannotTakeASubscriptionFailsOnceAndLeavingSkips() {
        signedInCodex = false
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        waitForText(R.string.onboarding_claim_title_ready)
        boxState = "paused"
        tap("onboarding.next")
        compose.waitUntil(40_000) { compose.onAllNodes(hasTestTag("onboarding.ai.problem")).fetchSemanticsNodes().isNotEmpty() }
        // It keeps trying quietly: still one failure.
        Thread.sleep(7_000)
        tap("onboarding.ai.leave")
        assertSent(
            "step_viewed claim", "step_completed claim",
            "step_viewed connect_ai", "step_failed connect_ai no_computer", "step_skipped connect_ai",
        )
    }

    /** From the claim to the first tap on Claude's Sign in. */
    private fun tapClaudeSignIn() {
        signedInCodex = false
        signedOutClaude = true
        tour(startPage = 4)
        waitForText(R.string.onboarding_claim_claim)
        tap("onboarding.next")
        waitForText(R.string.onboarding_claim_title_ready)
        tap("onboarding.next")
        tap("onboarding.ai.provider.claude-code")
        tap("runtime-sign-in-start")
    }

    /** As above, until the sign-in waits for the person. */
    private fun startClaudeSignIn() {
        tapClaudeSignIn()
        waitForText(R.string.cancel)
    }

    /** Coming back to the app reads the sign-in again. */
    private fun leaveAndReturn() {
        val reads = loginReads
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(10_000) { loginReads > reads }
        waitFor("runtime-sign-in-start")
    }

    @Test fun aProviderSignInThatFailsIsOneFailurePerAttempt() {
        startClaudeSignIn()
        loginState = "failed"
        waitFor("runtime-sign-in-start")
        // The same attempt, read again: still one failure.
        leaveAndReturn()
        val first = arrayOf(
            "step_viewed claim", "step_completed claim",
            "step_viewed connect_ai", "step_failed connect_ai other",
        )
        assertSent(*first)
        attempt = 2
        tap("runtime-sign-in-start")
        assertSent(*first, "step_failed connect_ai other")
    }

    @Test fun aSignInTheServerRefusesIsOneFailurePerTap() {
        startCode = 409
        loginStep = """{"kind":"choose","options":[{"value":"a","label":"Fixture option"}]}"""
        tapClaudeSignIn()
        val refused = arrayOf(
            "step_viewed claim", "step_completed claim",
            "step_viewed connect_ai", "step_failed connect_ai rejected",
        )
        assertSent(*refused)
        startCode = 202
        tap("runtime-sign-in-start")
        val option = hasText("Fixture option") and isEnabled()
        compose.waitUntil(30_000) { compose.onAllNodes(option).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(option).performScrollTo().performClick()
        assertSent(*refused, "step_failed connect_ai server_error")
        // The attempt then ends as failed: the answer that failed was already counted.
        loginState = "failed"
        leaveAndReturn()
        assertSent(*refused, "step_failed connect_ai server_error")
    }

    @Test fun cancellingAProviderSignInIsNotAFailure() {
        startClaudeSignIn()
        compose.onNode(hasText(app.getString(R.string.cancel)) and isEnabled()).performScrollTo().performClick()
        waitFor("runtime-sign-in-start")
        assertEquals("cancelled", loginState)
        assertSent("step_viewed claim", "step_completed claim", "step_viewed connect_ai")
    }

    @Test fun agreeingToAiAccessIsRecordedOnceTheServerKeepsIt() {
        consentCode = 503
        show { auth.user?.let { ConsentScreen(it, events) } }
        val agree = app.getString(R.string.profile_consent_agree)
        fun tapAgree() {
            compose.waitUntil(10_000) { compose.onAllNodes(hasText(agree) and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(agree).performScrollTo().performClick()
        }
        tapAgree()
        assertSent("step_viewed ai_consent", "step_failed ai_consent server_error")
        consentCode = 200
        tapAgree()
        assertSent("step_viewed ai_consent", "step_failed ai_consent server_error", "step_completed ai_consent")
    }

    @Test fun notNowSkipsAiAccess() {
        show { auth.user?.let { ConsentScreen(it, events) } }
        compose.onNodeWithText(app.getString(R.string.profile_consent_not_now)).performScrollTo().performClick()
        assertSent("step_viewed ai_consent", "step_skipped ai_consent")
    }
}
