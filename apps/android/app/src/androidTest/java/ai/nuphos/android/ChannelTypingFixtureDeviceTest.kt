package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.chats.TypingSlot
import ai.nuphos.android.ui.chats.WORK_LINE_SETTLE_MS
import ai.nuphos.android.ui.chats.WORK_STEP_HOLD_MS
import ai.nuphos.android.model.ChannelAgent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.runBlocking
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
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** Synthetic chat only: an agent's dots follow its turn, and its reply arrives as they end. Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class ChannelTypingFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-chats-typing"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val listings = AtomicInteger()
    private val checks = AtomicInteger()
    @Volatile private var failFullReads = false
    @Volatile private var failChecks = false
    private val reads = CopyOnWriteArrayList<Int>()
    @Volatile private var messages = 1
    @Volatile private var running = false
    @Volatile private var isOneOnOneBot = false
    @Volatile private var subTaskRunning = false
    @Volatile private var answering = "chat-a"
    /** Extra fields of the agent's runtime state, as its running tools or a pending request. */
    @Volatile private var step = ""
    /** The chat's member list is all a viewer reads of a teammate's Bot: its own Task answers 404. */
    @Volatile private var teammates = false
    /** What the member list says of the agent's turn: null as from an older backend, else whether it is working here. */
    @Volatile private var listedWorking: Boolean? = null
    /** The run's `startedAt`, when it says one. */
    @Volatile private var startedAt: String? = null
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun detail(): String {
        val posts = (1..messages).joinToString(",") {
            """{"id":"p$it","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"agent-ops","displayName":"Release ops"},"sentAt":"2026-11-03T09:0$it:00Z","sourceSessionId":"agent-ops"},"parts":[{"type":"text","text":"Post $it"}]}"""
        }
        val title = if (isOneOnOneBot) "Release ops" else "chat-a"
        val botChat = if (isOneOnOneBot) ""","group":false,"faces":[{"id":"agent-ops","name":"Release ops","agent":{"avatar":"02-leonardo"}}]""" else ""
        return """{"kind":"channel","title":"$title","transcriptUpdatedAt":"t$messages","messageCount":$messages,"activitySeq":$messages$botChat,"messages":[$posts]}"""
    }
    private fun conversationsList(): String {
        if (!isOneOnOneBot) return """{"conversations":[],"hasMore":false}"""
        val kidRun = if (subTaskRunning) ""","activeRun":{"streamId":"kid-run-1"},"runtimeState":{"state":"active","schemaVersion":2,"phase":"working"}""" else ""
        return """{"conversations":[{"sessionId":"agent-ops","title":"Release ops","avatar":"02-leonardo","createdAt":"2026-11-03T09:00:00Z","lastActiveAt":"2026-11-03T09:01:00Z","runtimeState":{"state":"idle","schemaVersion":2,"phase":"idle"}},{"sessionId":"kid-1","parentSessionId":"agent-ops","title":"Draft release notes","createdAt":"2026-11-03T09:00:00Z","lastActiveAt":"2026-11-03T09:01:00Z"$kidRun}],"hasMore":false}"""
    }
    private fun roster(): String {
        val state = when (listedWorking) {
            null -> ""
            true -> ""","runtimeState":{"state":"active","schemaVersion":2,"phase":"working","channelIds":["$answering"]}"""
            false -> ""","runtimeState":null"""
        }
        return """{"agents":[{"sessionId":"agent-ops","title":"Release ops","avatar":"02-leonardo"$state}]}"""
    }
    /** The agent is asked directly, so being past the first page of the agent list makes no difference. */
    private fun agent(): String {
        val start = startedAt?.let { ""","startedAt":"$it"""" }.orEmpty()
        val run = if (running) ""","activeRun":{"streamId":"run-1"$start},"runtimeState":{"state":"active","schemaVersion":2,"phase":"working","channelIds":["$answering"]$step}""" else ""
        return """{"sessionId":"agent-ops","title":"Release ops","isOwner":true,"messages":[]$run}"""
    }

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("chats-typing-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            var code = 200
            val body = when {
                path.endsWith("/agent/conversations/chat-a") -> {
                    reads += messages
                    if (failFullReads && request.url.queryParameter("tail") != "1") { code = 500; "{}" } else detail()
                }
                path.endsWith("/agent/conversations/agent-ops") -> {
                    checks.incrementAndGet()
                    when {
                        failChecks -> { code = 500; "{}" }
                        teammates -> { code = 404; """{"error":"Conversation not found"}""" }
                        else -> agent()
                    }
                }
                path.endsWith("/agents") -> roster()
                path.endsWith("/agent/conversations") -> { if (request.url.queryParameter("kind") == null) listings.incrementAndGet(); conversationsList() }
                path.endsWith("/read") -> """{"activitySeq":1,"readSeq":1,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("chats_typing_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.signOut()
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
        // #6702: the store's first listing ends on the main thread by rewriting the agents' turns. A turn a
        // test loads from this thread at that moment is overwritten, and the line then says "Thinking…" with
        // the run's time still beside it. Tests load once that listing is in, as a chat opened after it does.
        compose.waitUntil(5_000) { store.phase == AgentStore.Phase.Loaded }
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
                    ChannelScreen("chat-a", onBack = { fail("The chat closed itself") }, onLink = {})
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Post 1").fetchSemanticsNodes().isNotEmpty() }
    }
    private val dark = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true"
    /** Evidence for review: the whole chat with the line, in the theme the run asked for. */
    private fun capture(name: String) {
        compose.waitForIdle()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        val fileName = "$name-${if (dark) "dark" else "light"}.png"
        val dirs = listOfNotNull(
            compose.activity.getExternalFilesDir(null),
            InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { java.io.File(it) },
        )
        for (dir in dirs) {
            dir.mkdirs()
            java.io.File(dir, fileName).outputStream().use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
    private val dots = hasContentDescription("Release ops is thinking")
    private fun showing() = compose.onAllNodes(dots).fetchSemanticsNodes().isNotEmpty()

    @Test fun dotsFollowATurnThatStartsWhileTheChatIsOpen() {
        render()
        assertFalse(showing())
        running = true
        compose.waitUntil(8_000) { showing() }
        // A post during the turn shows while the dots keep going: the agent is still working.
        messages = 2
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Post 2").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(showing())
    }

    @Test fun theLineSaysTheRunningStepAndHoldsItThroughSilentOnes() {
        running = true
        render()
        compose.waitUntil(8_000) { showing() }
        compose.onNode(dots).assertTextEquals("Thinking…")
        step = ""","tools":[{"id":"t1","status":"running","description":"Drafting the  release\nnotes"}]"""
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Drafting the release notes").fetchSemanticsNodes().isNotEmpty() }
        capture("channel-work-line")
        // A step that describes nothing leaves the last words standing.
        step = ""","tools":[{"id":"t1","status":"completed","description":"Drafting the release notes"},{"id":"t2","status":"running","title":"Bash"}]"""
        val checked = checks.get()
        compose.waitUntil(8_000) { checks.get() > checked + 1 }
        compose.waitForIdle()
        compose.onNode(dots).assertTextEquals("Drafting the release notes")
        // A turn held on a question runs no step: its card answers, and the line goes.
        step = ""","requests":[{"id":"q1","kind":"question"}]"""
        compose.waitUntil(8_000) { !showing() }
    }

    @Test fun theLineSaysHowLongTheRunHasGoneAndOpensItsWork() {
        running = true
        startedAt = java.time.Instant.now().minusSeconds(72).toString()
        step = ""","tools":[{"id":"t1","status":"running","description":"Drafting the release notes"}]"""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        val opened = AtomicInteger()
        val mayOpen = mutableStateOf(true)
        val agent = ChannelAgent("agent-ops", "Release ops")
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store) {
                    Surface(Modifier.fillMaxWidth()) { Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                        TypingSlot(listOf(agent), workOf = { id -> if (mayOpen.value && id == agent.sessionId) ({ opened.incrementAndGet(); Unit }) else null })
                    } }
                }
            }
        }
        compose.waitUntil(5_000) { showing() }
        compose.onNode(dots).assert(hasText("Drafting the release notes")).assert(hasText("1m 1", substring = true))
        compose.onNode(dots).assertHasClickAction().performClick()
        assertEquals(1, opened.get())
        // Someone who may not open the work still sees how long it has gone on, on a line that opens nothing.
        inst.runOnMainSync { mayOpen.value = false }
        compose.waitForIdle()
        compose.onNode(dots).assertHasNoClickAction().assert(hasText("1m 1", substring = true))
    }

    /**
     * The chat polls on the composition's clock and sees a turn end and the next begin seconds apart, so
     * the line alone is set here: its agents change while the paused clock holds its exit where it is.
     */
    @Test fun aTurnThatStartsWhileTheLineLeavesBeginsWithoutTheLastTurnsWords() {
        running = true
        step = ""","tools":[{"id":"t1","status":"running","description":"Drafting the release notes"}]"""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        // #6702: the line below sometimes says "Thinking…"; this tells a store that never had the step from a line that lost it.
        assertEquals("checks=${checks.get()} phase=${store.phase}", "Drafting the release notes",
            RuntimeObservation.ownWords(store.agentRuntime("agent-ops")))
        val agent = ChannelAgent("agent-ops", "Release ops")
        val agents = mutableStateOf(listOf(agent))
        compose.mainClock.autoAdvance = false
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store) {
                    Surface(Modifier.fillMaxWidth()) { Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) { TypingSlot(agents.value) } }
                }
            }
        }
        compose.mainClock.advanceTimeBy(2_000)
        compose.onNode(dots).assertTextEquals("Drafting the release notes")
        // The turn ends, and after the wait the line starts to leave: a few frames in, it is still there.
        inst.runOnMainSync { agents.value = emptyList() }
        compose.mainClock.advanceTimeBy(WORK_LINE_SETTLE_MS)
        repeat(3) { compose.mainClock.advanceTimeByFrame() }
        assertTrue(showing())
        // The next turn starts before the line has gone, and has said nothing yet.
        step = ""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        inst.runOnMainSync { agents.value = listOf(agent) }
        compose.mainClock.advanceTimeBy(WORK_LINE_SETTLE_MS + 100)
        compose.onNode(dots).assertTextEquals("Thinking…")
        capture("channel-line-next-turn")
    }

    @Test fun theLineWaitsBeforeItComesOrGoesAndHoldsEachStep() {
        running = true
        startedAt = java.time.Instant.now().minusSeconds(72).toString()
        step = ""","tools":[{"id":"t1","status":"running","description":"Drafting the release notes"}]"""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        val agent = ChannelAgent("agent-ops", "Release ops")
        val agents = mutableStateOf(emptyList<ChannelAgent>())
        val opened = AtomicInteger()
        compose.mainClock.autoAdvance = false
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store) {
                    Surface(Modifier.fillMaxWidth()) { Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                        TypingSlot(agents.value, workOf = { { opened.incrementAndGet(); Unit } })
                    } }
                }
            }
        }
        // A turn shorter than the wait never shows.
        inst.runOnMainSync { agents.value = listOf(agent) }
        compose.mainClock.advanceTimeBy(200)
        inst.runOnMainSync { agents.value = emptyList() }
        compose.mainClock.advanceTimeBy(1_000)
        assertFalse(showing())
        // One that lasts shows once the wait is over.
        inst.runOnMainSync { agents.value = listOf(agent) }
        compose.mainClock.advanceTimeBy(WORK_LINE_SETTLE_MS - 100)
        assertFalse(showing())
        compose.mainClock.advanceTimeBy(200)
        assertTrue(showing())
        compose.onNode(dots).assert(hasText("Drafting the release notes"))
        // Two steps inside the hold: the line skips the first and names the second when the hold ends.
        step = ""","tools":[{"id":"t2","status":"running","description":"Checking the links"}]"""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        compose.mainClock.advanceTimeBy(100)
        step = ""","tools":[{"id":"t3","status":"running","description":"Writing the summary"}]"""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        compose.mainClock.advanceTimeBy(100)
        compose.onNode(dots).assert(hasText("Drafting the release notes"))
        compose.mainClock.advanceTimeBy(WORK_STEP_HOLD_MS)
        compose.onNode(dots).assert(hasText("Writing the summary"))
        // A gap shorter than the wait keeps the line as it is: its words through a silent step, its time and its Task.
        step = ""
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        inst.runOnMainSync { agents.value = emptyList() }
        compose.mainClock.advanceTimeBy(200)
        compose.onNode(dots).assert(hasText("Writing the summary")).assert(hasText("1m 1", substring = true)).assertHasClickAction()
        inst.runOnMainSync { agents.value = listOf(agent) }
        compose.mainClock.advanceTimeBy(1_000)
        assertTrue(showing())
        compose.onNode(dots).assert(hasText("Writing the summary")).assert(hasText("1m 1", substring = true)).assertHasClickAction()
            .performClick()
        assertEquals(1, opened.get())
    }

    @Test fun theReplyArrivesAsTheDotsEndNeverAfter() {
        running = true
        render()
        compose.waitUntil(8_000) { showing() }
        // The agent posts, then its turn ends.
        messages = 2; running = false
        compose.waitUntil(8_000) { !showing() }
        compose.onNodeWithText("Post 2").assertExists()
    }

    @Test fun whenTheReadFailsTheDotsWaitForTheReply() {
        running = true
        render()
        compose.waitUntil(8_000) { showing() }
        failFullReads = true
        messages = 2; running = false
        val checked = checks.get()
        compose.waitUntil(8_000) { checks.get() > checked + 1 }
        Thread.sleep(5_000); compose.waitForIdle()
        assertTrue("The read failed, so the reply isn't here: the dots stay", showing())
        compose.onNodeWithText("Post 2").assertDoesNotExist()
        failFullReads = false
        compose.waitUntil(10_000) { !showing() }
        compose.onNodeWithText("Post 2").assertExists()
    }

    @Test fun aTurnAnsweringElsewhereShowsNoDotsHere() {
        running = true
        render()
        compose.waitUntil(8_000) { showing() }
        // The agent stays in its turn throughout: only the chat it answers changes.
        answering = "chat-b"
        compose.waitUntil(8_000) { !showing() }
        answering = "chat-a"
        compose.waitUntil(8_000) { showing() }
    }

    @Test fun anAgentThatCannotBeCheckedKeepsItsDots() {
        running = true
        render()
        compose.waitUntil(8_000) { showing() }
        failChecks = true
        val checked = checks.get()
        compose.waitUntil(8_000) { checks.get() > checked + 1 }
        compose.waitForIdle()
        assertTrue(showing())
    }

    /** Whether the line comes to [want] in time, so a line that never does fails on what it shows. */
    private fun comesTo(want: Boolean) = runCatching { compose.waitUntil(12_000) { showing() == want } }.isSuccess

    @Test fun aTeammatesBotShowsItIsWorkingUntilItsTurnEnds() {
        teammates = true; listedWorking = false
        render()
        compose.waitUntil(8_000) { checks.get() >= 1 }
        assertFalse(showing())
        listedWorking = true
        assertTrue("The chat's member list says the teammate's Bot is working", comesTo(true))
        // The list says only that it works: no step, no time, and nothing to open.
        compose.onNode(dots).assertTextEquals("Thinking…").assertHasNoClickAction()
        compose.onNode(hasTestTag("channel-work-elapsed")).assertDoesNotExist()
        capture("channel-work-line-teammate")
        // Its turn is about another chat for a while, then it posts here and ends.
        answering = "chat-b"
        assertTrue("A turn answering elsewhere shows no line here", comesTo(false))
        answering = "chat-a"
        assertTrue("Its turn answers this chat again", comesTo(true))
        messages = 2; listedWorking = false
        assertTrue("Its turn ended", comesTo(false))
        compose.onNodeWithText("Post 2").assertExists()
    }

    @Test fun whatTheAgentItselfSaysWinsOverTheMemberList() {
        // The viewer reads this one's own Task, which says it is idle; the list has not caught up.
        listedWorking = true
        runBlocking { store.loadAgentTurns(listOf("agent-ops")) }
        render()
        val checked = checks.get()
        compose.waitUntil(12_000) { checks.get() > checked + 2 }
        compose.waitForIdle()
        assertFalse("Its own check found no turn", showing())
        running = true
        step = ""","tools":[{"id":"t1","status":"running","description":"Drafting the release notes"}]"""
        assertTrue(comesTo(true))
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Drafting the release notes").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun checksStopWhileStoppedAndNeverTouchTheAgentList() {
        render()
        compose.waitUntil(8_000) { checks.get() >= 1 }
        val listed = listings.get()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        Thread.sleep(1_000)
        val stopped = checks.get()
        Thread.sleep(7_000)
        assertEquals("No checks while stopped", stopped, checks.get())
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(8_000) { checks.get() > stopped }
        assertEquals(listed, listings.get())
    }

    @Test fun fallbackThinkingShowsCompactLineWithoutCapsule() {
        val agent = ChannelAgent("agent-ops", "Release ops", avatar = "02-leonardo")
        val agents = mutableStateOf(listOf(agent))
        val opened = AtomicInteger()
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store) {
                    Surface(Modifier.fillMaxWidth()) {
                        Box(Modifier.padding(horizontal = 16.dp, vertical = 8.dp)) {
                            TypingSlot(agents.value, workOf = { { opened.incrementAndGet(); Unit } }, fallback = true)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        compose.onNode(hasTestTag("channel-work-line"))
            .assertExists()
            .assertHasNoClickAction()
            .assertContentDescriptionEquals("Release ops is thinking")
            .assert(hasText("Thinking…"))
        compose.onNode(hasTestTag("channel-work-elapsed")).assertDoesNotExist()
        capture("channel-work-line-fallback")
        inst.runOnMainSync { agents.value = emptyList() }
        compose.waitForIdle()
        compose.onNode(hasTestTag("channel-work-line")).assertDoesNotExist()
    }

    @Test fun subTaskShowsFallbackThinkingInBotChatAndClearsWhenDone() {
        isOneOnOneBot = true
        subTaskRunning = true
        runBlocking { store.reload() }
        render()
        compose.waitUntil(8_000) { showing() }
        compose.onNode(hasTestTag("channel-work-line"))
            .assertExists()
            .assertHasNoClickAction()
            .assertContentDescriptionEquals("Release ops is thinking")
            .assert(hasText("Thinking…"))
        compose.onNode(hasTestTag("channel-work-elapsed")).assertDoesNotExist()
        capture("channel-work-line-bot-subtask")
        subTaskRunning = false
        runBlocking { store.reload() }
        compose.waitUntil(8_000) { !showing() }
        capture("channel-work-line-bot-subtask-done")
    }
}
