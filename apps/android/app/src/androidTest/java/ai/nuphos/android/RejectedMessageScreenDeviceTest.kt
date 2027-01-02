package ai.nuphos.android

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
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** The real ConversationScreen on a stubbed transport: a rejected message, then Edit and Retry. No real account or backend. */
@RunWith(AndroidJUnit4::class)
class RejectedMessageScreenDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val token = "synthetic-rejected-screen"
    private val team = Team("fixture-team", "Synthetic workspace")
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val posted = CopyOnWriteArrayList<JsonValue>()
    @Volatile private var refuse = true
    /** What a refused send is answered with: 409 says the message was not taken, 500 says nothing about it. */
    @Volatile private var refusal = 409
    private lateinit var auth: AuthSession
    private lateinit var store: AgentStore
    private lateinit var savedAccess: Any
    private val reply = listOf("{\"type\":\"start\",\"messageId\":\"reply\"}", "{\"type\":\"text-start\",\"id\":\"t\"}",
        "{\"type\":\"text-delta\",\"id\":\"t\",\"delta\":\"Reply\"}", "{\"type\":\"text-end\",\"id\":\"t\"}",
        "{\"type\":\"atlas-turn-complete\"}", "{\"type\":\"atlas-stream-done\"}").joinToString("") { "data: $it\n\n" }

    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }
    private fun userId(body: JsonValue) = body["messages"]?.arrayValue.orEmpty().last { it["role"]?.stringValue == "user" }["id"]?.stringValue

    @Before fun setup() {
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
            val path = request.url.encodedPath
            var code = 200
            var media = Http.jsonMedia
            val body = when {
                path == "/agent/chat" -> {
                    posted += JsonValue.parse(sent)!!
                    if (refuse) { code = refusal; """{"error":{"code":"conversation_busy","message":"busy","requestId":"req"}}""" }
                    else { media = "text/event-stream".toMediaType(); reply }
                }
                path == "/agent/conversations/fixture" ->
                    """{"title":"Fixture","isOwner":true,"canManage":true,"messages":[{"id":"one","role":"assistant","parts":[{"type":"text","text":"Earlier answer"}]}]}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .header("Content-Type", media.toString()).body(body.toResponseBody(media)).build()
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
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
    }
    @After fun cleanup() {
        store.disposeForConsent()
        (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
        accessState().value = savedAccess
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }
    private fun render() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides auth, LocalAgentStore provides store) {
                    ConversationScreen("fixture", false, {}, rememberNavController())
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Earlier answer").fetchSemanticsNodes().isNotEmpty() }
    }
    private fun renderAndReject() {
        render()
        compose.runOnIdle { assertTrue(store.session("fixture", "Fixture").send("Restart the pods")) }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("failed-submission").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun editPutsTheRejectedTextInTheComposerAndNothingIsShownTwice() {
        renderAndReject()
        compose.onAllNodesWithText("This task is busy with another reply.").assertCountEquals(1)
        compose.onNodeWithTag("failed-submission-edit").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("failed-submission").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertTextContains("Restart the pods")
        assertNull(store.session("fixture", "Fixture").error)
        assertEquals("Edit doesn't send", 1, posted.size)
    }
    @Test fun aChatWithAMessageNotSentIsKeptWhenManyOthersAreOpened() {
        renderAndReject()
        assertKeptAfterOpeningOtherChats()
    }
    @Test fun aChatWithADeliveryToCheckIsKeptWhenManyOthersAreOpened() {
        refusal = 500
        render()
        compose.runOnIdle { assertTrue(store.session("fixture", "Fixture").send("Restart the pods")) }
        compose.waitUntil(10_000) { store.session("fixture", "Fixture").runtimeRecoveryRequired }
        assertKeptAfterOpeningOtherChats()
    }
    /** The store keeps 20 chats; this opens more than that. */
    private fun assertKeptAfterOpeningOtherChats() = compose.runOnIdle {
        val chat = store.session("fixture", "Fixture")
        val first = store.session("other-0", "Other")
        for (index in 1..25) store.session("other-$index", "Other")
        assertNotSame("an idle chat is still let go", first, store.session("other-0", "Other"))
        assertSame("the unsent message went with its chat", chat, store.session("fixture", "Fixture"))
    }
    @Test fun retrySendsTheSameMessageIdAndTheBubbleGoes() {
        renderAndReject()
        refuse = false
        compose.onNodeWithTag("failed-submission-retry").performClick()
        compose.waitUntil(10_000) { posted.size == 2 && compose.onAllNodesWithTag("failed-submission").fetchSemanticsNodes().isEmpty() }
        assertEquals(userId(posted[0]), userId(posted[1]))
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Reply").fetchSemanticsNodes().isNotEmpty() }
    }
}
