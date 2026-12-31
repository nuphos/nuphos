package ai.nuphos.android

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.*
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** A Trigger row opens its details, Edit starts a message in the composer, and the switch stays its own control. Blocked HTTP. */
@RunWith(AndroidJUnit4::class)
class ConversationTriggersFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val requests = CopyOnWriteArrayList<String>()
    private lateinit var session: ChatSession
    private var savedAccess: Any? = null
    private val fixtureToken = "synthetic-no-credentials"
    @Volatile private var weeklyEnabled = false
    @Volatile private var none = false
    @Volatile private var viewer = false
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val pauseReason = "Paused after 3 runs in a row failed. This agent’s sign-in is no longer valid. Sign the agent in again. Then turn the Trigger back on."

    private fun triggers() = if (none) "[]" else """[
        {"id": "digest", "name": "Morning PR digest", "enabled": true, "triggerType": "cron", "cronExpression": "0 9 * * 1-5", "scheduleDescription": "Weekdays at 09:00 UTC", "nextRunAt": "2027-01-04T09:00:00.000Z", "canManage": ${!viewer}, "messageTemplate": "Summarize the pull requests merged since yesterday and post the list here."},
        {"id": "watch", "name": "Production alerts", "enabled": true, "triggerType": "webhook", "scheduleDescription": "When a webhook arrives", "canManage": true},
        {"id": "weekly", "name": "Weekly dependency review", "enabled": $weeklyEnabled, "triggerType": "cron", "cronExpression": "0 10 * * 1", "scheduleDescription": "Mondays at 10:00 UTC", "canManage": true, "executionAuthorizationError": "$pauseReason"},
        {"id": "inbox", "name": "Invoice inbox", "enabled": true, "triggerType": "composio", "scheduleDescription": "When a new email arrives", "canManage": true, "messageTemplate": "File each new invoice email in the finance tracker."}
    ]"""

    @Before fun blockNetwork() {
        compose.runOnIdle {
            savedAccess = accessState().value
            AiAccess.activate(fixtureToken)
            AiAccess.grant(fixtureToken)
        }
        val mock = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            requests += request.method + " " + path
            val toggle = request.method == "PATCH" && path == "/agent/triggers/weekly"
            if (toggle) weeklyEnabled = !weeklyEnabled
            val listing = request.method == "GET" && path == "/agent/triggers"
            val body = when {
                listing -> triggers()
                toggle -> "{}"
                else -> "{\"error\":{\"message\":\"Fixture polling unavailable\"}}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (listing || toggle) 200 else 503)
                .message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, mock)
        }
    }
    @After fun restoreNetwork() {
        compose.runOnIdle {
            compose.activity.setContent { }
            accessState().value = savedAccess
            if (::session.isInitialized) {
                (ChatSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(session) as CoroutineScope).cancel()
            }
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }
    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, value: Any?) {
        val field = target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }
        (field.get(target) as MutableState<Any?>).value = value
    }
    private fun render(dark: Boolean = false) {
        // Drafts are saved per conversation, so one test's text would otherwise reach the next.
        val shares = (compose.activity.application as NuphosApplication).incomingShares
        kotlinx.coroutines.runBlocking {
            shares.identityReset()
            shares.awaitIdle()
            shares.bindAccount("triggers-fixture")
        }
        val store = AgentStore(fixtureToken, compose.activity)
        session = ChatSession(fixtureToken, "ui-team", "fixture")
        compose.runOnIdle {
            state(store, "selectedTeam", Team("ui-team", "UI fixture"))
            state(session, "loaded", true)
            state(session, "messages", listOf(ChatMessage(id = "ui-assistant", role = ChatMessage.Role.Assistant,
                parts = listOf(ChatPart.Text(text = "Synthetic trigger conversation")))))
            @Suppress("UNCHECKED_CAST")
            val sessions = AgentStore::class.java.getDeclaredField("sessions").also { it.isAccessible = true }.get(store) as MutableMap<Any, ChatSession>
            val keyType = Class.forName("ai.nuphos.android.session.AgentStore\$SessionKey")
            val key = keyType.getDeclaredConstructor(String::class.java, String::class.java).also { it.isAccessible = true }.newInstance("ui-team", "fixture")
            sessions[key] = session
            val app = compose.activity.application as NuphosApplication
            val auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, fixtureToken)
            state(auth, "state", AuthSession.State.SignedIn(NuphosUser("triggers-fixture", "triggers@example.invalid", "Triggers fixture")))
            auth.composerDrafts.onIdentity("triggers-fixture")
            auth.composerDrafts.clear()
            compose.activity.setContent {
                NuphosTheme(darkTheme = dark) {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                        ConversationScreen("fixture", false, {}, rememberNavController())
                    }
                }
            }
        }
        compose.waitUntil(10_000) { shares.isBound("triggers-fixture") }
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertIsEnabled()
    }
    /** The title opens the Task summary; its Triggers row opens the list, as on iOS. */
    private fun openTriggers(row: String = "trigger-row-digest") {
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("conversation-trigger-entry") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("conversation-trigger-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("summary-trigger-digest").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("summary-trigger-digest").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag(row).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle() // The rows exist while the sheet is still animating in.
    }
    private fun composerConfig() = compose.onNodeWithContentDescription("Ask Nuphos anything").fetchSemanticsNode().config
    private fun composerText() = composerConfig().getOrNull(SemanticsProperties.EditableText)?.text

    @Test fun switchTogglesWithoutOpeningTheRow() {
        render()
        openTriggers()
        compose.onNodeWithContentDescription("Enable Weekly dependency review").assertIsOff().performClick()
        compose.waitUntil(10_000) { "PATCH /agent/triggers/weekly" in requests }
        compose.waitUntil(10_000) {
            runCatching { compose.onNodeWithContentDescription("Enable Weekly dependency review").assertIsOn() }.isSuccess
        }
        compose.onNodeWithTag("trigger-instruction").assertDoesNotExist()
        compose.onNodeWithTag("trigger-row-digest").assertIsDisplayed()
    }

    @Test fun aPausedTriggerSaysWhy() = pausedTriggerSaysWhy(dark = false)

    @Test fun aPausedTriggerSaysWhyInDark() = pausedTriggerSaysWhy(dark = true)

    private fun pausedTriggerSaysWhy(dark: Boolean) {
        render(dark)
        openTriggers("trigger-row-weekly")
        compose.onNodeWithText(pauseReason, substring = true).performScrollTo().assertIsDisplayed()
        shoot("trigger-paused-row-${if (dark) "dark" else "light"}")
        compose.onNodeWithTag("trigger-row-weekly").performClick()
        compose.onNodeWithTag("trigger-title").assertTextEquals("Weekly dependency review")
        compose.onNodeWithText(pauseReason, substring = true).performScrollTo().assertIsDisplayed()
        shoot("trigger-paused-details-${if (dark) "dark" else "light"}")
    }

    /** The additional test output is what CI uploads with the report. */
    private fun shoot(name: String) {
        compose.waitForIdle()
        val shot = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        val dir = androidx.test.platform.app.InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        java.io.File(dir).mkdirs()
        java.io.File(dir, "$name.png").outputStream().use { shot.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun rowOpensDetailsAndEditStartsAMessage() {
        render()
        compose.onNodeWithContentDescription("Ask Nuphos anything").performTextInput("Keep it short.")
        openTriggers()
        compose.onNodeWithTag("trigger-row-digest").performClick()
        compose.onNodeWithTag("trigger-title").assertTextEquals("Morning PR digest")
        compose.onNodeWithTag("trigger-instruction").assertIsDisplayed()
            .assertTextEquals("Summarize the pull requests merged since yesterday and post the list here.")
        compose.onAllNodesWithText("Weekdays at 09:00 UTC").onLast().assertIsDisplayed()
        // The switches stay on the list; the details show one Trigger.
        compose.onNodeWithContentDescription("Enable Morning PR digest").assertDoesNotExist()

        compose.onNodeWithTag("trigger-edit").assertIsDisplayed().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("trigger-edit").fetchSemanticsNodes().isEmpty() }
        // The request goes in front of what was already typed, with the cursor at the end.
        val expected = "Edit your trigger “Morning PR digest”: Keep it short."
        compose.waitUntil(10_000) { composerText() == expected }
        Assert.assertEquals(androidx.compose.ui.text.TextRange(expected.length), composerConfig().getOrNull(SemanticsProperties.TextSelectionRange))
        Assert.assertTrue("Edit sent the message", requests.none { it.startsWith("POST /agent/chat") })
    }

    @Test fun backReturnsFromDetailsToTheList() {
        render()
        openTriggers()
        compose.onNodeWithTag("trigger-row-digest").performClick()
        compose.onNodeWithTag("trigger-instruction").assertIsDisplayed()
        // System back leaves the details, not the sheet.
        androidx.test.espresso.Espresso.pressBack()
        compose.onNodeWithTag("trigger-row-digest").assertIsDisplayed()
        compose.onNodeWithTag("trigger-instruction").assertDoesNotExist()
    }

    @Test fun webhookDetailsHaveNoInstruction() {
        render()
        openTriggers("trigger-row-watch")
        compose.onNodeWithTag("trigger-row-watch").performClick()
        compose.onNodeWithTag("trigger-title").assertTextEquals("Production alerts")
        compose.onAllNodesWithText("When a webhook arrives").onLast().assertIsDisplayed()
        compose.onNodeWithText("Waiting for webhook").assertIsDisplayed()
        compose.onNodeWithTag("trigger-instruction").assertDoesNotExist()
        compose.onNodeWithTag("trigger-edit").assertIsDisplayed()
    }

    @Test fun emailTriggerShowsItsEventNotNoUpcomingRuns() {
        render()
        openTriggers("trigger-row-inbox")
        // An email or calendar Trigger runs when its event arrives, so it never has a next run.
        // On a short screen the sheet opens half expanded with this row below the fold, so drag it up as a person would.
        compose.onNodeWithTag("trigger-row-digest").performTouchInput { swipeUp() }
        compose.waitForIdle()
        compose.onNodeWithTag("trigger-row-inbox").performScrollTo()
        compose.onAllNodesWithText("When a new email arrives").onLast().assertIsDisplayed()
        compose.onNodeWithText("No upcoming runs").assertDoesNotExist()

        compose.onNodeWithTag("trigger-row-inbox").performClick()
        compose.onNodeWithTag("trigger-title").assertTextEquals("Invoice inbox")
        compose.onAllNodesWithText("When a new email arrives").onLast().assertIsDisplayed()
        compose.onNodeWithText("No upcoming runs").assertDoesNotExist()
    }

    @Test fun viewerReadsADigestButCannotEditOrToggleIt() {
        viewer = true
        render()
        openTriggers()
        compose.onNodeWithContentDescription("Enable Morning PR digest").assertIsNotEnabled()
        compose.onNodeWithTag("trigger-row-digest").performClick()
        compose.onNodeWithTag("trigger-instruction").assertIsDisplayed()
        compose.onAllNodesWithText("Weekdays at 09:00 UTC").onLast().assertIsDisplayed()
        compose.onNodeWithTag("trigger-edit").assertDoesNotExist()
        compose.onNodeWithText("Ask here to change this trigger.").assertDoesNotExist()
    }

    @Test fun summaryWithoutTriggersAsksHere() {
        none = true
        render()
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("conversation-trigger-entry") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("conversation-trigger-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Ask here to schedule recurring work.").fetchSemanticsNodes().isNotEmpty() }
    }
}
