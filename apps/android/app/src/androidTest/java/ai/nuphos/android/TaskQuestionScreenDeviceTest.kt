package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/** The real ConversationScreen on a stubbed transport: a Task's open question is asked and answered in its chat. */
@RunWith(AndroidJUnit4::class)
class TaskQuestionScreenDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val token = "synthetic-task-question"
    private val team = Team("fixture-team", "Synthetic workspace")
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val answers = CopyOnWriteArrayList<JsonValue>()
    private var question = "Roll out 1.4 to production?"
    @Volatile private var refusals = 0
    private lateinit var auth: AuthSession
    private lateinit var store: AgentStore
    private lateinit var savedAccess: Any

    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }

    @Before fun setup() {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path == "/agent/conversations/fixture/decisions/q-1/answer" -> {
                    answers += JsonValue.parse(okio.Buffer().also { request.body?.writeTo(it) }.readUtf8())!!
                    // A refusal that arrives after the sheet has closed.
                    if (refusals > 0) {
                        android.os.SystemClock.sleep(3000)
                        """{"error":{"message":"Please try again."}}"""
                    } else "{}"
                }
                path == "/agent/conversations" && request.url.queryParameter("pendingDecision") == "true" -> {
                    val asked = if (answers.isEmpty() || refusals > 0) """{"id":"q-1","category":"preference","question":"$question",
                        "options":["Ship it","Wait for QA"],"askedAt":"2026-11-16T09:00:00Z","status":"open"}""" else ""
                    """{"conversations":[{"sessionId":"fixture","title":"Fixture","isOwner":true,"inputRequests":[$asked]}],"hasMore":false}"""
                }
                path == "/agent/conversations/fixture" ->
                    """{"title":"Fixture","isOwner":true,"canManage":true,"messages":[{"id":"one","role":"assistant","parts":[{"type":"text","text":"The build is green."}]}]}"""
                else -> "{}"
            }
            val code = if (request.method == "POST" && path.endsWith("/answer") && refusals > 0) 409.also { refusals-- } else 200
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .header("Content-Type", Http.jsonMedia.toString()).body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
        }
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val app = context.applicationContext as NuphosApplication
        savedAccess = accessState().value
        auth = AuthSession(app, app.tokenStore)
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        state(auth, "state", AuthSession.State.SignedIn(NuphosUser.preview))
        AiAccess.activate(token); AiAccess.grant(token)
        store = AgentStore(token, context)
        state(store, "selectedTeam", team)
        store.acceptMemberships(listOf(team))
    }

    @After fun cleanup() {
        store.disposeForConsent()
        (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
        accessState().value = savedAccess
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        android.os.SystemClock.sleep(1500)
        val inst = InstrumentationRegistry.getInstrumentation()
        File(inst.targetContext.getExternalFilesDir(null), "$name.png").outputStream().use {
            inst.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun show() = compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides auth, LocalAgentStore provides store) {
                    ConversationScreen("fixture", false, {}, rememberNavController())
                }
            }
    }

    private fun shows(tag: String) = compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()

    @Test fun aTasksQuestionIsAnsweredInItsChat() {
        show()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("The build is green.").fetchSemanticsNodes().isNotEmpty() }
        capture("task-chat")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("chat.decision").fetchSemanticsNodes().isNotEmpty() }
        capture("task-chat-question")
        compose.onNodeWithTag("chat.decision").performClick()
        compose.onNodeWithText("Ship it").performClick()
        capture("task-chat-question-sheet")
        compose.onNodeWithTag("decision-forward").performClick()
        compose.waitUntil(10_000) { answers.size == 1 }
        assertEquals("Ship it", answers[0]["choices"]?.arrayValue?.single()?.stringValue)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("chat.decision").fetchSemanticsNodes().isEmpty() }
        capture("task-chat-question-answered")
    }

    /** The Task summary lists the questions on its own, so the chat reads again once it closes. */
    @Test fun anAnswerInTheTaskSummaryLeavesNoQuestionInTheChat() {
        show()
        compose.waitUntil(10_000) { shows("chat.decision") }
        compose.onNodeWithText("Fixture").performClick()
        // The summary's card, not the chat's bubble behind it.
        val card = hasText(question, substring = true) and hasAnyAncestor(hasTestTag("task-summary"))
        compose.waitUntil(10_000) { compose.onAllNodes(card).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodes(card).onFirst().performClick()
        compose.waitUntil(10_000) { shows("bot-question-option") }
        compose.onNode(hasTestTag("bot-question-option") and hasText("Ship it")).performClick()
        if (answers.isEmpty() && shows("bot-question-send")) compose.onNodeWithTag("bot-question-send").performClick()
        compose.waitUntil(10_000) { answers.size == 1 }
        // Back closes the topmost sheet, so the question's has to be gone first.
        compose.waitUntil(10_000) { !shows("decision-sheet") }
        InstrumentationRegistry.getInstrumentation().uiAutomation
            .performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
        compose.waitUntil(5_000) { !shows("task-summary") }
        // Inside the 20 s poll, so only closing the summary can have read the list again.
        compose.waitUntil(10_000) { !shows("chat.decision") }
    }

    @Test fun aRefusedAnswerComesBackAndADraftSurvivesTheSheet() {
        question = "Roll out 1.4 to production now, or wait until the remaining QA checks on the staging cluster have finished?"
        refusals = 1
        show()
        compose.waitUntil(10_000) { shows("chat.decision") }
        capture("task-chat-question-long")
        compose.onNodeWithTag("chat.decision").performClick()
        compose.onNodeWithText("Wait for QA").performClick()
        val close = InstrumentationRegistry.getInstrumentation().targetContext.getString(R.string.decision_close)
        compose.onNodeWithContentDescription(close).performClick()
        compose.waitUntil(10_000) { !shows("decision-sheet") }
        compose.onNodeWithTag("chat.decision").performClick()
        compose.onNode(hasTestTag("bot-question-option") and hasText("Wait for QA")).assertIsSelected()
        compose.onNodeWithTag("decision-forward").performClick()
        compose.waitUntil(10_000) { !shows("chat.decision") }
        compose.waitUntil(20_000) { shows("chat.decision") && compose.onAllNodesWithText("Please try again.", substring = true).fetchSemanticsNodes().isNotEmpty() }
        capture("task-chat-question-refused")
        compose.onNodeWithTag("chat.decision").performClick()
        compose.onNodeWithTag("decision-forward").performClick()
        compose.waitUntil(10_000) { answers.size == 2 }
        assertEquals("Wait for QA", answers[1]["choices"]?.arrayValue?.single()?.stringValue)
        compose.waitUntil(10_000) { !shows("chat.decision") }
    }
}
