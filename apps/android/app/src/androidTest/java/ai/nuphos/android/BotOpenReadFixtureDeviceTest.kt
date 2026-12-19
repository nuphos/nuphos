package ai.nuphos.android

import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chats.ChatsPage
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/**
 * Opening a Bot from Bots or a pin reads the Bot's own session up to what it had done by then,
 * as on Desktop and iOS (#5830). Real store and page, synthetic HTTP only.
 */
@RunWith(AndroidJUnit4::class)
class BotOpenReadFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val token = "synthetic-bot-open-read"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture")
    private lateinit var store: AgentStore
    private val originals = mutableMapOf<String, OkHttpClient>()
    private var savedAccess: Any? = null
    /** Each read marker the app sent, as `<session>:<seq>`. */
    private val marks = CopyOnWriteArrayList<String>()
    private val chats = AtomicInteger()
    /** Each Bot's own session on the server, as (activity, read). */
    private val server = ConcurrentHashMap(mapOf("bot-a" to (5L to 2L), "bot-b" to (3L to 1L), "bot-c" to (4L to 4L)))
    /** A Bot whose next turn finishes just as its marker lands, after the list was read. */
    @Volatile private var turnOnOpen: String? = null

    private fun bot(id: String, title: String, hour: Int): String {
        val (activity, read) = server.getValue(id)
        return """{"sessionId":"$id","teamId":"${team.id}","title":"$title","avatar":"05-rembrandt","agentRuntime":"codex","isOwner":true,""" +
            """"lastActiveAt":"2026-11-19T1$hour:00:00Z","activitySeq":$activity,"readSeq":$read,"unread":${activity > read}}"""
    }
    private fun bots() = """{"conversations":[${bot("bot-a", "Atlas", 5)},${bot("bot-b", "Beacon", 3)},${bot("bot-c", "Cedar", 4)}],"hasMore":false}"""

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        val context = object : ContextWrapper(app) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot-open-read-fixture", mode)
        }
        context.getSharedPreferences("x", 0).edit().clear().commit()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val read = Regex("^/agent/conversations/([^/]+)/read$").find(path)
            val body = when {
                read != null && request.method == "POST" -> {
                    val session = read.groupValues[1]
                    val raw = Buffer().also { request.body?.writeTo(it) }.readUtf8()
                    val seq = Regex("\"seq\":(\\d+)").find(raw)!!.groupValues[1].toLong()
                    marks += "$session:$seq"
                    if (turnOnOpen == session) server.computeIfPresent(session) { _, (activity, read) -> (activity + 1) to read }
                    val (activity, known) = server[session] ?: (seq to 0L)
                    val read = maxOf(known, minOf(seq, activity))
                    server[session] = activity to read
                    """{"activitySeq":$activity,"readSeq":$read,"unread":${activity > read}}"""
                }
                path == "/agent/channels" && request.method == "POST" -> """{"sessionId":"chat-${chats.incrementAndGet()}"}"""
                path.endsWith("/agents") && request.method == "POST" -> "{}"
                path.endsWith("/favorites") -> """{"entries":[{"label":"Beacon","href":"/teams/${team.id}/agent/bot-b"}],"revision":1}"""
                path.endsWith("/agent-runtimes") -> """{"runtimes":[{"id":"r1","provider":"codex","label":"Fixture","status":"active","kind":"external"}]}"""
                path == "/agent/conversations" && request.url.queryParameter("bots") == "true" -> bots()
                path == "/agent/conversations" -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
        }
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            savedAccess = access().value
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
        compose.setContent {
            NuphosTheme { CompositionLocalProvider(LocalAgentStore provides store) {
                val nav = rememberNavController()
                NavHost(nav, startDestination = "list") {
                    composable("list") { ChatsPage(nav) }
                    composable("channel/{id}") { Text("Opened ${it.arguments?.getString("id")}") }
                }
            } }
        }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("chat-row:bot-a").fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("pinned-bot:bot-b").fetchSemanticsNodes().isNotEmpty()
        }
    }

    @After fun after() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            access().value = savedAccess
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun open(tag: String) {
        compose.onNodeWithTag(tag).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Opened chat-", substring = true).fetchSemanticsNodes().isNotEmpty() }
    }

    /** Gives a marker time to land, then says what was sent, so a missing marker fails on its message and not a timeout. */
    private fun marksFor(session: String, expected: Int): List<String> {
        runCatching { compose.waitUntil(5_000) { marks.count { it.startsWith("$session:") } >= expected } }
        Thread.sleep(500); compose.waitForIdle()
        return marks.filter { it.startsWith("$session:") }
    }

    private fun unread(session: String): Boolean? {
        var result: Boolean? = null
        InstrumentationRegistry.getInstrumentation().runOnMainSync { result = store.botRow(session)?.unread?.boolValue }
        return result
    }

    @Test fun openingAnUnreadBotFromBotsReadsItsOwnSessionUpToThen() {
        assertEquals(true, unread("bot-a"))
        // A turn finishes after the list was read: it stays unread.
        turnOnOpen = "bot-a"
        open("chat-row:bot-a")
        assertEquals("Opening Atlas marks its own session read up to what the list showed", listOf("bot-a:5"), marksFor("bot-a", 1))
        compose.waitUntil(5_000) { store.botRow("bot-a")?.readSeq?.numberValue == 5.0 }
        assertEquals("The turn after opening still reads as unread", true, unread("bot-a"))
        assertEquals(6.0, store.botRow("bot-a")?.activitySeq?.numberValue)
    }

    @Test fun openingAnUnreadPinnedBotReadsItsOwnSession() {
        open("pinned-bot:bot-b")
        assertEquals("Opening the pinned Beacon marks its own session read", listOf("bot-b:3"), marksFor("bot-b", 1))
        compose.waitUntil(5_000) { unread("bot-b") == false }
    }

    @Test fun openingABotThatIsAlreadyReadSendsNoMarker() {
        open("chat-row:bot-c")
        assertEquals("Cedar was read already", emptyList<String>(), marksFor("bot-c", 1))
    }
}
