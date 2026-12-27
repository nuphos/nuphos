package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * Synthetic chat only (#6602): the Nuphos objects a post names show as cards under it and chips in its
 * words, each opening where it lives, and one the viewer cannot see says nothing about it. Never
 * touches a live API. Pass `-e darkTheme true` for the dark screenshots.
 */
@RunWith(AndroidJUnit4::class)
class ChannelEntityRefsFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-entity-refs"
    private val team = Team("64b5f1c2e4b0a1d2c3e4f5a6", "Fixture A")
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val opened = mutableListOf<String>()
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private val app get() = inst.targetContext.applicationContext as NuphosApplication
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun post(id: Int, text: String, refs: List<String> = emptyList(), person: Boolean = false): String {
        val sender = if (person) """{"type":"user","id":"5f1b2c3d4e5f60718293a4b5","displayName":"Diana Prince"}"""
            else """{"type":"agent","id":"agent-ops","displayName":"Release ops","agentRuntime":"codex"}"""
        val parts = listOf("""{"type":"text","text":"$text"}""") + refs.map {
            """{"type":"entity-ref","kind":"${it.substringBefore('/')}","id":"${it.substringAfter('/')}"}"""
        }
        return """{"id":"p$id","role":"user","metadata":{"version":1,"sender":$sender,"sentAt":"2026-11-03T09:2$id:00Z"${if (person) "" else ""","sourceSessionId":"agent-ops""""}},"parts":[${parts.joinToString(",")}]}"""
    }

    private fun detail(): String {
        val posts = listOf(
            post(1, "Morning! Can someone check the release today?", person = true),
            post(2, "On it. I added [Ship the 0.25 release notes](nuphos://todo/todo-notes), asked " +
                "[Release ops](nuphos://thread/agent-ops) to watch the build, and paused " +
                "[Nightly build check](nuphos://trigger/trigger-nightly). It needs " +
                "[your sign-off on the 0.25 release](nuphos://decision/call-signoff) first. " +
                "See [the discussion](${ai.nuphos.android.data.NuphosWeb.SITE_URL}/teams/${team.id}/agent/other-chat) for context.",
                listOf("todo/todo-notes", "thread/agent-ops", "trigger/trigger-nightly")),
            post(3, "This one was removed: [Old checklist](nuphos://todo/todo-gone).", listOf("todo/todo-gone")),
            post(4, "Everything for the release:",
                listOf("decision/call-signoff", "todo/todo-done", "trigger/trigger-nightly", "thread/task-build", "todo/todo-notes")),
        ).joinToString(",")
        return """{"kind":"channel","title":"release-planning","transcriptUpdatedAt":"t4","messageCount":4,"activitySeq":4,"messages":[$posts]}"""
    }

    private val entities = """{"refs":[
        {"kind":"todo","id":"todo-notes","accessible":true,"title":"Ship the 0.25 release notes","status":"open","dueAt":"2026-11-01T17:00:00.000Z","target":{"sessionId":"agent-ops"}},
        {"kind":"todo","id":"todo-done","accessible":true,"title":"Update the screenshots","status":"done","doneAt":"2026-11-02T10:00:00.000Z","target":{"sessionId":"agent-ops"}},
        {"kind":"thread","id":"agent-ops","accessible":true,"title":"Release ops","status":"running","bot":true,"agentRuntime":"codex","target":{"sessionId":"agent-ops"}},
        {"kind":"thread","id":"task-build","accessible":true,"title":"Build 0.25 for TestFlight","status":"idle","bot":false,"agentRuntime":"codex","target":{"sessionId":"task-build"}},
        {"kind":"trigger","id":"trigger-nightly","accessible":true,"title":"Nightly build check","status":"paused","scheduleLabel":"Every day at 02:00","target":{"sessionId":"agent-ops"}},
        {"kind":"decision","id":"call-signoff","accessible":true,"title":"Sign off on the 0.25 release?","status":"pending","target":{"sessionId":"task-signoff"}}]}"""

    private val pending = """{"conversations":[{"sessionId":"task-signoff","teamId":"${team.id}","title":"Prepare the 0.25 release",
        "firstMessage":"Prepare the release","messageCount":2,"createdAt":"2026-11-03T08:00:00Z","lastActiveAt":"2026-11-03T09:40:00Z",
        "isOwner":true,"readOnly":false,"agentRuntime":"codex","inputRequests":[{"id":"call-signoff","question":"Sign off on the 0.25 release?",
        "options":["Ship it","Hold"],"category":"approval","askedAt":"2026-11-03T09:30:00Z","status":"open"}]}],"parents":[],"hasMore":false}"""

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("entity-refs-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/entity-refs/resolve") -> entities
                path.endsWith("/agent/conversations/chat-release") -> detail()
                path.endsWith("/agents") -> """{"agents":[{"sessionId":"agent-ops","title":"Release ops","agentRuntime":"codex"}]}"""
                path.endsWith("/agent/conversations") && request.url.queryParameter("pendingDecision") == "true" -> pending
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/read") -> """{"activitySeq":4,"readSeq":4,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("entity_refs_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.signOut(); auth.adoptSynthetic(token, NuphosUser.preview)
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun render() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ChannelScreen("chat-release", onBack = { fail("The chat closed itself") }, onLink = { opened += it },
                        onOpenTask = { opened += "task:$it" })
                }
            }
        }
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("entity.todo.todo-done", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun postsShowTheObjectsTheyNameAndEachOpensWhereItLives() {
        render()
        capture("refs")
        // Read and drawn: a done to-do, a paused schedule, and one the viewer cannot see, as a card and a chip.
        compose.onAllNodesWithText("Item unavailable", useUnmergedTree = true).assertCountEquals(1)
        compose.onAllNodesWithText("Unavailable", useUnmergedTree = true).assertCountEquals(1)
        compose.onNodeWithTag("entity.chip.todo-notes", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("conversation-link-mark:other-chat", useUnmergedTree = true).assertExists()
        // The fourth and fifth of the last post wait behind "+2 more", which lists all five.
        compose.onAllNodesWithTag("entity.thread.task-build", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("entity.more").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("entity.thread.task-build", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        capture("more")
        compose.onNodeWithTag("entity.thread.task-build", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        assertEquals(listOf("task:task-build"), opened.toList())

        // An open Inbox card answers in its sheet. On a short screen its post sits above the last one.
        compose.onNodeWithTag("entity.chip.call-signoff", useUnmergedTree = true).performScrollTo().performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Ship it", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("entity.openTask").assertExists()
        capture("inbox")
        // Nothing went to the browser: an object link never leaves the app.
        assertEquals(listOf("task:task-build"), opened.toList())
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(600)
        val directory = File(inst.targetContext.applicationContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "entity-$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
