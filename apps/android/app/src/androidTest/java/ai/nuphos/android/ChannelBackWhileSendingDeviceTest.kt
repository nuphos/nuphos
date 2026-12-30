package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AttachmentTransfers
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.ComposerSubmission
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** Synthetic chat only: a message still uploading when its chat is left. Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class ChannelBackWhileSendingDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-back-while-sending"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private var open by mutableStateOf(true)
    private val upload = CompletableDeferred<Unit>()
    @Volatile private var uploading = false
    private val posts = CopyOnWriteArrayList<String>()
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    private fun client() = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }

    private val transport = object : ChannelSession.Transport {
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString(
            """{"kind":"channel","title":"chat-a","transcriptUpdatedAt":"t1","messageCount":0,"messages":[]}""")
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String): TransferDownloadGroup = error("unused")
        override suspend fun upload(attachments: List<ComposerAttachment>): String {
            uploading = true
            upload.await()
            return "64b5f1c2e4b0a1d2c3e4f5a9"
        }
        override suspend fun upload(attachments: List<ComposerAttachment>, onProgress: (AttachmentTransfers.Progress) -> Unit) = upload(attachments)
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) { posts += text }
    }
    private val session = ChannelSession(team.id, "chat-a", "chat-a", transport)

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("back-sending-fixture", mode)
        }
        original = client().get(null) as OkHttpClient
        client().set(null, OkHttpClient.Builder().addInterceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body("{}".toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("back_sending_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens)
            // Signed in: the composer only sends, and takes a message back, for a user who allows AI.
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            AiAccess.activate(token); AiAccess.grant(token)
            @Suppress("UNCHECKED_CAST")
            val state = AuthSession::class.java.getDeclaredField("state\$delegate").also { it.isAccessible = true }
                .get(auth) as MutableState<AuthSession.State>
            state.value = AuthSession.State.SignedIn(NuphosUser.preview)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
            @Suppress("UNCHECKED_CAST")
            val sessions = AgentStore::class.java.getDeclaredField("channelSessions").also { it.isAccessible = true }
                .get(store) as MutableMap<Pair<String, String>, ChannelSession>
            sessions[team.id to "chat-a"] = session
        }
        // The composer stays inert until the share inbox is bound to the signed-in account, as the app's root binds it.
        runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        client().set(null, original)
    }

    /** Sends a message with a file from the real composer, then leaves the chat while the file uploads. */
    private fun sendThenLeave() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    if (open) ChannelScreen("chat-a", onBack = {}, onLink = {})
                }
            }
        }
        compose.waitUntil(8_000) { session.loaded }
        compose.runOnIdle {
            session.unsent = ComposerSubmission("Ship it",
                listOf(ComposerAttachment(name = "notes.txt", kind = ComposerAttachment.Kind.File("synthetic".toByteArray(), "text/plain"))))
        }
        compose.waitUntil(8_000) { session.unsent == null }
        compose.onNodeWithTag("composer-send").performClick()
        compose.waitUntil(8_000) { uploading }
        compose.runOnIdle { open = false }
        compose.waitForIdle()
    }

    @Test fun aMessageStillUploadingWhenTheChatIsLeftStillGoesOut() {
        sendThenLeave()
        upload.complete(Unit)
        compose.waitUntil(8_000) { posts.isNotEmpty() }
        assertEquals(listOf("Ship it"), posts.toList())
    }

    @Test fun anUploadThatFailsAfterTheChatIsLeftGivesTheMessageBack() {
        sendThenLeave()
        upload.completeExceptionally(java.io.IOException("Synthetic upload failure"))
        compose.waitUntil(8_000) { session.unsent != null }
        assertEquals("Ship it", session.unsent?.text)
        assertEquals(listOf("notes.txt"), session.unsent?.attachments?.map { it.name })
    }

    @Test fun aChatStillSendingIsNotLetGoForNewerOnes() {
        sendThenLeave()
        inst.runOnMainSync {
            repeat(25) { store.channelSession("other-$it") }
            assertSame(session, store.channelSession("chat-a"))
        }
    }
}
