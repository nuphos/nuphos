package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.*
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/** The files of a question, cited in its body or attached to it, show in the Inbox, read with the team's access. Synthetic responses only. */
@RunWith(AndroidJUnit4::class)
class InboxCitedFileFixtureDeviceTest {
    private val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val requests = CopyOnWriteArrayList<Request>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val token = "inbox-cited-file-fixture-no-credentials"
    private val team = "0123456789abcdef0123abcd"
    private val group = "0123456789abcdef01234567"
    private val clip = "0123456789abcdef01234568"
    private var savedAccess: Any? = null
    private lateinit var store: AgentStore
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>
    private val groups = mapOf(
        group to TransferDownloadGroup(group, "2099-01-01T00:00:00Z",
            listOf(TransferDownloadFile("f1", "header.png", "ready", "image/png", "https://storage.example.test/header.png", 18)), "2026-12-04T09:00:00Z"),
        clip to TransferDownloadGroup(clip, "2099-01-01T00:00:00Z",
            listOf(TransferDownloadFile("f2", "clip.mp4", "ready", "video/mp4", "https://storage.example.test/clip.mp4", 18)), "2026-12-04T09:00:00Z"))
    private val network = object : ExternalResource() {
        override fun before() {
            inst.runOnMainSync { savedAccess = state(AiAccess, "state", false).value; AiAccess.activate(token) }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request(); requests += request
                val body = groups.entries.firstOrNull { request.url.encodedPath == "/teams/$team/file-transfers/${it.key}/download" }
                    ?.let { Http.json.encodeToString(TransferDownloadGroup.serializer(), it.value) }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (body == null) 500 else 200)
                    .message("fixture").body((body ?: "{}").toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
            }
        }
        override fun after() {
            inst.runOnMainSync {
                if (::store.isInitialized) store.disposeForConsent()
                state(AiAccess, "state", false).value = savedAccess
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    private class Source(val asked: List<AgentConversation>) : ChannelSession.Transport {
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString("""{"kind":"channel","messages":[]}""")
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String): TransferDownloadGroup = error("Not a channel in this fixture")
        override suspend fun upload(attachments: List<ComposerAttachment>): String = error("Not posting in this fixture")
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) = error("Not posting in this fixture")
        override suspend fun pending() = asked
    }

    @Test fun aQuestionBodyShowsTheFileItCites() {
        open(InputRequest("q-header", "preference", "Ship the new header?", listOf("Ship", "Wait"), "2026-12-04T09:00:00Z",
            "The new header, as built:\n\n![header](https://nuphos.ai/_reply-images/$group)\n\nIt replaces the old banner."), "inbox-cited-file", opens("header.png"))
        compose.onAllNodesWithText("_reply-images", substring = true).assertCountEquals(0)
        // The last paragraph may be below the sheet viewport on a short screen.
        val card = compose.onNode(opens("header.png")).getUnclippedBoundsInRoot()
        val before = compose.onNode(hasText("The new header, as built:", substring = true) and hasAnyAncestor(hasTestTag("bot-question-body"))).getUnclippedBoundsInRoot()
        val after = compose.onNodeWithText("It replaces the old banner.", substring = true).getUnclippedBoundsInRoot()
        assertTrue("The card sits where the body cites it", before.bottom <= card.top && card.bottom <= after.top)
    }

    /** Files the agent attaches to a question (`files`) show under its body, an image and a video as a channel post's. */
    @Test fun aQuestionShowsTheFilesAttachedToIt() {
        open(InputRequest("q-header", "preference", "Ship the new header?", listOf("Ship", "Wait"), "2026-12-04T09:00:00Z",
            "The new header, as built. It replaces the old banner.", files = listOf(group, clip)), "inbox-question-files", opens("clip.mp4"))
        val body = compose.onNode(hasText("The new header, as built.", substring = true) and hasAnyAncestor(hasTestTag("decision-sheet"))).fetchSemanticsNode().boundsInRoot
        for (name in listOf("header.png", "clip.mp4")) {
            val tile = compose.onNode(hasContentDescription(name) and opens(name)).fetchSemanticsNode().boundsInRoot
            assertTrue("$name sits under the body", body.bottom <= tile.top)
        }
        assertTrue(requests.any { it.url.encodedPath == "/teams/$team/file-transfers/$clip/download" })
    }

    /** A file's preview, which opens it in the pager. */
    private fun opens(name: String) = SemanticsMatcher("opens $name") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Open $name" }

    /** Opens [request] in the Inbox once [ready] shows, and keeps a screenshot named [shot]. */
    private fun open(request: InputRequest, shot: String, ready: SemanticsMatcher) {
        val inbox = OpenQuestions(Source(listOf(AgentConversation(sessionId = "deploy", title = "Docs deploy", isOwner = true,
            inputRequests = listOf(request)))))
        runBlocking { inbox.refresh() }
        val app = inst.targetContext.applicationContext as NuphosApplication
        lateinit var auth: AuthSession
        inst.runOnMainSync {
            AiAccess.grant(token)
            store = AgentStore(token, inst.targetContext)
            state(store, "selectedTeam").value = Team(team, "Fixture")
            auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        }
        compose.setContent {
            NuphosTheme { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                InboxPage(inbox, rememberNavController(), allowed = { true })
            } }
        }
        compose.onNodeWithText(request.question).performClick()
        compose.onNodeWithText(if (request.files.isNullOrEmpty()) "Background" else "Attachments").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodes(ready).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        // Idle is not yet drawn: a slow emulator can still show the previous frame.
        Thread.sleep(1_500)
        // Uploaded with the device test report, as review evidence.
        val dir = File(inst.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        inst.uiAutomation.takeScreenshot()?.let { bitmap ->
            File(dir, "$shot.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
        compose.onAllNodes(ready).assertCountEquals(1)
        assertTrue(requests.any { it.url.encodedPath == "/teams/$team/file-transfers/$group/download" })
    }
}
