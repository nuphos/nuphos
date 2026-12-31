package ai.nuphos.android

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import ai.nuphos.android.ui.chats.ChatDecisions
import ai.nuphos.android.ui.chats.rememberQuestionConnect
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PersonalCredentialIntents
import ai.nuphos.android.session.PersonalCredentialReturns
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.chats.ChannelTranscript
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * #5900: a Bot asks in its chat for the member's own Gmail, which the member has not connected yet.
 * Tapping the card signs in to it from there, as iOS and the desktop, and the card is answered with
 * the new credential added to the asking conversation. The backend is stubbed and the browser
 * intercepted; the test sends the browser's return itself. Fictional data only.
 */
@RunWith(AndroidJUnit4::class)
class OwnCredentialCardFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val token = "synthetic-own-credential-card"
    private val team = Team("dddddddddddddddddddddddd", "Fixture Team")
    private val requests = CopyOnWriteArrayList<String>()
    private lateinit var store: AgentStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private var savedOnRevoked: () -> Unit = {}
    @Volatile private var claimed = false
    /** Connected before, and since refused by Google. */
    @Volatile private var refused = false
    private var shown: Activity? = null
    private var launch: Intent? = null
    private lateinit var browser: Instrumentation.ActivityMonitor

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun body(request: Request) = request.body?.let { Buffer().also(it::writeTo).readUtf8() }.orEmpty()

    /** The Bot's chat, with one open question asking for the member's own Gmail until a save answers it. */
    private class Transport(private val named: Boolean = false) : ChannelSession.Transport {
        val saved = CopyOnWriteArrayList<JsonValue>()
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString(
            """{"kind":"channel","title":"${if (named) "Support triage" else "Mail Helper"}","faces":[{"id":"bot-mail","name":"Mail Helper","agent":{"avatar":"07"}}],""" +
                (if (named) """"group":true,"questionsBotId":"bot-mail",""" else "") + """"messages":[]}""")
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String): TransferDownloadGroup = error("No files in this fixture")
        override suspend fun upload(attachments: List<ai.nuphos.android.model.ComposerAttachment>): String = error("Not posting in this fixture")
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) = error("Not posting in this fixture")
        override suspend fun pending() = listOf(
            AgentConversation(sessionId = "bot-mail", title = "Mail Helper", isOwner = true,
                inputRequests = if (saved.isNotEmpty()) emptyList() else listOf(Http.json.decodeFromString<InputRequest>(
                    """{"id":"q-gmail","category":"integration","question":"Connect your Gmail so I can read your latest emails.",""" +
                        """"createdAt":"2026-12-04T09:00:00Z","credentials":[{"provider":"personal","id":"gmail"}]}"""))))
        override suspend fun credentials(sessionId: String): JsonValue? = JsonValue.Obj(emptyMap())
        override suspend fun saveCredentials(sessionId: String, access: JsonValue) { saved += access }
    }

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
            val text = when (path) {
                "/agent/credential-options" -> if (claimed)
                    """{"options":{"personalCredentials":[{"provider":"gmail","login":"riley@example.com"}]}}"""
                    else if (refused) """{"options":{"personalCredentials":[{"provider":"gmail","login":"riley@example.com","status":"reconnect_required"}]}}"""
                    else """{"options":{}}"""
                "/personal-credentials/gmail/start" ->
                    """{"authorizeUrl":"https://accounts.example.com/o/oauth2/auth?fixture=1","state":"fixture-state"}"""
                "/personal-credentials/gmail/complete" -> { claimed = true; """{"provider":"gmail"}""" }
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

    @Test fun anOwnGmailNotConnectedYetIsSignedInToFromTheCard() = signsInToGmailFromTheCard()

    @Test fun anOwnGmailNeedingReconnectIsSignedInToFromTheCard() {
        refused = true
        signsInToGmailFromTheCard()
    }

    private fun signsInToGmailFromTheCard() {
        val transport = Transport()
        val session = ChannelSession(team.id, "bot-mail", "Mail Helper", transport)
        val connectors = ConnectorsStore(ConnectorApi(token))
        runBlocking { session.refresh(force = true); session.refreshQuestions(); connectors.select(team) }
        show(session, connectors)
        val asked = "Connect your Gmail so I can read your latest emails."
        compose.waitUntil(10_000) { compose.onAllNodes(hasText(asked)).fetchSemanticsNodes().isNotEmpty() }
        capture("own-gmail-1-card")

        compose.onNodeWithTag("chat.decision").performClick()
        compose.onNodeWithTag("bot-question-connect").performClick()
        compose.waitUntil(15_000) {
            browser.hits == 1 || compose.onAllNodesWithTag("bot-question-failure").fetchSemanticsNodes().isNotEmpty()
        }
        capture("own-gmail-2-after-tap")
        // The Google sign-in opens from the card, not a dead end pointing to the desktop.
        assertEquals(1, browser.hits)
        assertTrue(requests.any { it.startsWith("POST /personal-credentials/gmail/start") && it.contains(team.id) })

        returnToApp("nuphos://personal-credential?provider=gmail&state=fixture-state&code=fixture-code")
        compose.waitUntil(20_000) { transport.saved.isNotEmpty() }
        assertTrue(requests.any { it.startsWith("POST /personal-credentials/gmail/complete") && it.contains("fixture-code") })
        assertEquals(listOf("gmail"), transport.saved.single()["personalCredentialIds"]?.arrayValue?.mapNotNull { it.stringValue })
        compose.waitUntil(10_000) { compose.onAllNodes(hasText(asked)).fetchSemanticsNodes().isEmpty() }
        capture("own-gmail-3-answered")
    }

    private fun show(session: ChannelSession, connectors: ConnectorsStore) {
        compose.runOnIdle {
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, compose.activity)
            store.acceptMemberships(listOf(team), team.id)
            shown = compose.activity
            launch = Intent(compose.activity.intent)
            compose.activity.setContent {
                PersonalCredentialReturns(connectors) // as Home does
                CompositionLocalProvider(LocalAgentStore provides store, LocalConnectorsStore provides connectors) {
                    NuphosTheme(darkTheme = false) {
                        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                            val selected = remember { mutableStateOf(emptyList<String>()) }
                            val scope = rememberCoroutineScope()
                            ChannelTranscript(session, ChannelPost.items(session.posts, session.events, emptyList(), session.questions),
                                viewerId = "me", onLink = {}, onDecision = { selected.value = listOf(it) })
                            if (selected.value.isNotEmpty()) {
                                ChatDecisions(session.open, session.questions, session.questionsBotId, selected.value,
                                    scope, { true }, rememberQuestionConnect(session.open) { true }, {}, {}) { selected.value = emptyList() }
                            }
                        }
                    }
                }
            }
        }
    }

    /** A titled chat is a group to every client, yet the backend still asks the Bot's questions in it. */
    @Test fun aNamedChatTheBackendAsksABotsQuestionsInShowsTheCard() {
        val session = ChannelSession(team.id, "bot-mail", "Support triage", Transport(named = true))
        val connectors = ConnectorsStore(ConnectorApi(token))
        runBlocking { session.refresh(force = true); session.refreshQuestions(); connectors.select(team) }
        show(session, connectors)
        compose.waitUntil(10_000) { compose.onAllNodes(hasText("Connect your Gmail so I can read your latest emails.")).fetchSemanticsNodes().isNotEmpty() }
        capture("named-chat-bot-question")
    }

    /** The browser's redirect back to the app, through the manifest and MainActivity. */
    private fun returnToApp(data: String) {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        app.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(data)).setPackage(app.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
    }

    /** Saved to the run's additional test output, for the PR's screenshots. */
    private fun capture(name: String) {
        compose.waitForIdle()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val directory = File(context.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
