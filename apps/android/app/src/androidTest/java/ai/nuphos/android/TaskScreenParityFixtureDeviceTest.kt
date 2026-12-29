package ai.nuphos.android

import androidx.compose.ui.test.performSemanticsAction
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.chat.TranscriptList
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.NuphosTheme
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
import java.io.File
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The Task transcript's remaining visual details as iOS draws them (#6168): the space under each
 * kind of row, the sunken bubble with a plain "Show more", the time divider, a read-only Task
 * with no extra line, and the muted spinner. Synthetic data only; `-e darkTheme true` captures the dark theme.
 */
@RunWith(AndroidJUnit4::class)
class TaskScreenParityFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val token = "synthetic-task-screen-parity"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private val slow = CountDownLatch(1)
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val answer = "The nightly build failed at the lint step: an unused import in the release script."
    private val done = "Fixed and pushed. The next nightly build should pass."
    private val log = (1..20).joinToString("\\n") { "line $it of the pasted build log with some detail" }
    private val shared = "Shared with you by a teammate, so only they can answer."
    private fun task(id: String, readOnly: Boolean = false) = """{"sessionId":"$id","title":"Nightly build","isOwner":true,"canManage":true,"readOnly":$readOnly,
        "agentRuntime":"openab","messages":[
        {"id":"u1","role":"user","createdAt":"2026-11-02T09:00:00Z","parts":[{"type":"text","text":"Why did the nightly build fail?"}]},
        {"id":"a1","role":"assistant","createdAt":"2026-11-02T09:00:20Z","parts":[{"type":"text","text":"$answer"}]},
        {"id":"u2","role":"user","createdAt":"2026-11-02T09:40:00Z","parts":[{"type":"text","text":"$log"}]},
        {"id":"a2","role":"assistant","createdAt":"2026-11-02T09:40:30Z","parts":[{"type":"text","text":"${if (readOnly) shared else done}"}]}]}"""

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("task-screen-parity-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/task-parity") -> task("task-parity")
                path.endsWith("/agent/conversations/task-read-only") -> task("task-read-only", readOnly = true)
                path.endsWith("/agent/conversations/task-slow") -> { slow.await(20, TimeUnit.SECONDS); task("task-slow") }
                path.endsWith("/queue") -> """{"messages":[]}"""
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agents") -> """{"agents":[]}"""
                path.endsWith("/agent/triggers") -> "[]"
                path.endsWith("/resources") -> """{"resources":[]}"""
                else -> "{}"
            }
            val failed = path.endsWith("/agent/conversations/task-failed")
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (failed) 500 else 200).message("fixture")
                .body((if (failed) """{"error":"The server could not read this task."}""" else body).toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("task_screen_parity_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync { savedAccess = access().value; auth = AuthSession(app, tokens); auth.restore() }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync { store = AgentStore(token, context); store.acceptMemberships(listOf(team), team.id) }
    }

    @After fun after() {
        slow.countDown()
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private var shown by mutableStateOf("")
    private fun open(id: String) {
        shown = id
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    key(shown) { ConversationScreen(shown, fresh = false, onBack = {}, nav = rememberNavController()) }
                }
            }
        }
    }
    private fun words(id: Int) = inst.targetContext.getString(id)
    private fun latest() = compose.onNodeWithContentDescription(words(R.string.chat_scroll_to_latest))
    private fun waitForText(text: String) = compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    private fun px(value: Dp) = with(compose.density) { value.toPx() }
    private fun SemanticsNodeInteraction.bounds() = fetchSemanticsNode().boundsInRoot
    private fun SemanticsNodeInteraction.style(): TextStyle {
        val results = mutableListOf<TextLayoutResult>()
        fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!.invoke(results)
        return results.single().layoutInput.style
    }
    private val muted get() = if (dark) Color(0xFFA09C95) else Color(0xFF69645D)
    private val sunken get() = if (dark) Color(0xFF272624) else Color(0xFFEEECE8)

    /** iOS `rowSpacing` and `additionalInsets`: each kind of row keeps its own distance from the next. */
    @Test fun rowsSitAsFarApartAsOnIos() {
        val user = ChatRow.User("user", "m1", "A question", emptyList())
        val rows = listOf(
            ChatRow.Timestamp("time", Instant.EPOCH) to 14.dp,
            user to 22.dp,
            ChatRow.Memory("memory", created = 1, updated = 0) to 14.dp,
            ChatRow.Hint("hint", "Stopped", isError = false) to 18.dp,
            ChatRow.Answered("answered", ai.nuphos.android.model.AnsweredQuestion("Preview User", "Deploy now?", "Yes")) to 6.dp,
            ChatRow.AssistantText("text", "m2", "An answer", streaming = false) to 28.dp,
            ChatRow.Event("event", user.copy(id = "event-content")) to 18.dp,
            ChatRow.Bottom to 0.dp,
        )
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Surface(Modifier.fillMaxSize()) {
                    TranscriptList(rows.map { it.first }, 0, Modifier.fillMaxSize()) { row ->
                        Box(Modifier.fillMaxWidth().height(if (row is ChatRow.Bottom) 1.dp else 20.dp).testTag("row:${row.id}"))
                    }
                }
            }
        }
        compose.waitForIdle()
        val list = compose.onNodeWithTag("transcript-list").bounds()
        fun row(index: Int) = compose.onNodeWithTag("row:${rows[index].first.id}").bounds()
        assertEquals("12 above the first row", px(12.dp), row(0).top - list.top, 1f)
        assertEquals("16 beside every row", px(16.dp), row(0).left - list.left, 1f)
        for (index in 0 until rows.lastIndex) {
            val (kind, gap) = rows[index]
            assertEquals("Under ${kind.id}", px(gap), row(index + 1).top - row(index).bottom, 1f)
        }
    }

    @Test fun theTranscriptReadsAsOnIos() {
        open("task-parity")
        waitForText(done)

        // The time divider: iOS caption (12) in the muted colour, 12 + 4 under the bar and 14 above the message.
        // A reader's drags to the top: the list stops following the end. Rows are composed lazily, so
        // on a short screen the first divider only exists once the list is there.
        repeat(3) {
            compose.onNodeWithTag("transcript-list").performTouchInput { swipeDown() }
            compose.waitForIdle()
        }
        val divider = compose.onAllNodesWithTag("transcript-timestamp").onFirst()
        assertEquals(12.sp, divider.style().fontSize)
        assertEquals(FontWeight.Normal, divider.style().fontWeight ?: FontWeight.Normal)
        assertEquals(muted, divider.style().color)
        val list = compose.onNodeWithTag("transcript-list").bounds()
        // The list runs on under the translucent bar, so the divider is measured from the bar's bottom: the back
        // button sits in the middle of the bar's 56 under the status bar.
        val barBottom = compose.onNodeWithContentDescription("Back").bounds().center.y +
            px(ai.nuphos.android.ui.components.NuphosTopBarDefaults.Height) / 2
        assertEquals("The first divider sits 16 under the bar", px(16.dp), divider.bounds().top - barBottom, 1f)
        val first = compose.onAllNodesWithTag("user-bubble").onFirst()
        assertEquals("14 between the divider and the message", px(14.dp), first.bounds().top - divider.bounds().bottom, 1f)
        assertEquals("The bubble ends 16 from the edge", px(16.dp), list.right - first.bounds().right, 1f)

        // The bubble is iOS `Theme.sunken`.
        val pixels = first.captureToImage().toPixelMap()
        assertEquals(sunken.toArgb(), pixels[pixels.width / 2, px(4.dp).toInt()].toArgb())

        // "Show more" is plain words in the muted colour, not a 48 dp Material button.
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("user-bubble-toggle"))
        val toggle = compose.onNodeWithTag("user-bubble-toggle")
        toggle.assertTextEquals(words(R.string.chat_show_more)).assertHasClickAction()
        assertEquals(13.sp, toggle.style().fontSize)
        assertEquals(FontWeight.Medium, toggle.style().fontWeight)
        assertEquals(muted, toggle.style().color)
        assertTrue("No taller than its line", toggle.bounds().height <= px(20.dp))
        compose.onNodeWithText("line 20 of the pasted build log with some detail", substring = true).assertDoesNotExist()
        capture("task-transcript")
        // Scrolling to a node only brings it into the list, which runs on under the composer: lift it clear of it.
        val covered = toggle.bounds().bottom - compose.onNodeWithTag("chat-composer-surface").bounds().top
        if (covered > 0) compose.onNodeWithTag("transcript-list")
            .performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, covered + px(8.dp)) }
        compose.waitForIdle()
        toggle.performClick()
        compose.onNodeWithTag("user-bubble-toggle").assertTextEquals(words(R.string.chat_show_less))
        compose.onNodeWithText("line 20 of the pasted build log with some detail", substring = true).assertExists()
        capture("task-transcript-expanded")
    }

    /**
     * iOS says nothing above the composer: a read-only Task only stops taking messages (ChatSession.swift `canSubmit`).
     * So it is laid out exactly as a Task that can be answered, with no line between the transcript and the composer.
     */
    @Test fun aReadOnlyTaskHasNoExtraLine() {
        open("task-parity")
        waitForText(done)
        fun layout() = listOf("transcript-list", "chat-composer-surface").map { compose.onNodeWithTag(it).bounds() }
        val answerable = layout()
        compose.runOnIdle { shown = "task-read-only" }
        waitForText(shared)
        compose.waitForIdle()
        assertEquals(answerable, layout())
        compose.onNodeWithText("Read-only task").assertDoesNotExist()
        compose.onNodeWithContentDescription(words(R.string.composer_ask_nuphos)).assertIsNotEnabled()
        compose.onNodeWithTag("composer-send").assertIsNotEnabled()
        capture("task-read-only")
    }

    /** iOS `ProgressView().tint(Theme.muted)` until the Task is read. */
    @Test fun aTaskStillLoadingShowsOneSpinner() {
        open("task-slow")
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("task-loading").fetchSemanticsNodes().isNotEmpty() }
        val list = compose.onNodeWithTag("task-loading").bounds()
        val root = compose.onRoot().bounds()
        assertEquals("Centred across the screen", root.center.x, list.center.x, 1f)
        compose.onNodeWithTag("transcript-list").assertDoesNotExist()
        capture("task-loading")
        slow.countDown()
        waitForText(done)
        compose.onNodeWithTag("task-loading").assertDoesNotExist()
    }

    /** iOS `ContentUnavailableView("Couldn't load this task")`: the Lucide warning, the title and the reason, with no button. */
    @Test fun aTaskThatFailedToLoadSaysSoAsOnIos() {
        open("task-failed")
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("chat-load-failed").fetchSemanticsNodes().isNotEmpty() }
        val title = compose.onNodeWithText(words(R.string.chat_load_failed_title))
        assertEquals(22.sp, title.style().fontSize)
        assertEquals(FontWeight.Bold, title.style().fontWeight)
        val failed = compose.onNodeWithTag("chat-load-failed").bounds()
        assertEquals("Centred across the screen", compose.onRoot().bounds().center.x, failed.center.x, 1f)
        compose.onNodeWithText(words(R.string.try_again)).assertDoesNotExist()
        compose.onNodeWithTag("task-loading").assertDoesNotExist()
        compose.onNodeWithTag("transcript-list").assertDoesNotExist()
        capture("task-load-failed")
    }

    /** iOS `latestButton`: a 40 dp neutral circle with the Lucide arrow, 16 from the side and 12 above the bottom. */
    @Test fun theLatestButtonIsTheIosCapsule() {
        val rows = (0..34).map { ChatRow.AssistantText("row-$it", "m-$it", "Synthetic history $it\nSecond line\nThird line", false) } + ChatRow.Bottom
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                // The canvas the Task screen draws the transcript on.
                Surface(Modifier.fillMaxSize(), color = LocalChatCanvas.current, contentColor = androidx.compose.material3.MaterialTheme.colorScheme.onSurface) {
                    TranscriptList(rows, 0, Modifier.fillMaxSize()) { row ->
                        if (row is ChatRow.AssistantText) androidx.compose.material3.Text(row.text) else Box(Modifier.height(1.dp))
                    }
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic history 34", substring = true).fetchSemanticsNodes().isNotEmpty() }
        latest().assertDoesNotExist()
        compose.onNodeWithTag("transcript-list").performTouchInput { swipeDown() }
        compose.waitForIdle()
        val button = latest().assertHasClickAction().bounds()
        val list = compose.onNodeWithTag("transcript-list").bounds()
        assertEquals(px(40.dp), button.width, 1f)
        assertEquals(px(40.dp), button.height, 1f)
        // Two pixels: the padding rounds to a whole pixel, and centring the 40 dp circle in its 48 dp touch target can
        // move it one more where the two differ by an odd number of pixels (a 390 dpi screen, for one).
        assertEquals("16 from the side", px(16.dp), list.right - button.right, 2f)
        assertEquals("12 above the bottom", px(12.dp), list.bottom - button.bottom, 2f)
        // A flat fill in the neutral container colour, and round: the corner shows the list behind it.
        val pixels = latest().captureToImage().toPixelMap()
        val fill = pixels[pixels.width / 2, px(4.dp).toInt()]
        assertEquals(if (dark) Color(0xFF242321) else Color(0xFFF2F0EC), fill)
        assertTrue("Round, not a rounded square", pixels[1, 1] != fill)
        capture("task-latest-button")
        latest().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription(words(R.string.chat_scroll_to_latest)).fetchSemanticsNodes().isEmpty() }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
