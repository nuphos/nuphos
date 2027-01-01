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
                    "{}"
                }
                path == "/agent/conversations" && request.url.queryParameter("pendingDecision") == "true" -> {
                    val asked = if (answers.isEmpty()) """{"id":"q-1","category":"preference","question":"Roll out 1.4 to production?",
                        "options":["Ship it","Wait for QA"],"askedAt":"2026-11-16T09:00:00Z","status":"open"}""" else ""
                    """{"conversations":[{"sessionId":"fixture","title":"Fixture","isOwner":true,"inputRequests":[$asked]}],"hasMore":false}"""
                }
                path == "/agent/conversations/fixture" ->
                    """{"title":"Fixture","isOwner":true,"canManage":true,"messages":[{"id":"one","role":"assistant","parts":[{"type":"text","text":"The build is green."}]}]}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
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

    @Test fun aTasksQuestionIsAnsweredInItsChat() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides auth, LocalAgentStore provides store) {
                    ConversationScreen("fixture", false, {}, rememberNavController())
                }
            }
        }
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
}
