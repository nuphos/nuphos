package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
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
import coil3.asImage
import java.io.File

/** Synthetic Bot chats only: the header's desktop button follows the Bot's runtime. Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class BotDesktopFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val token = "synthetic-bot-desktop"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    /** The screen's own settings, kept while a test changes its text size or width. */
    private var savedConfiguration: android.content.res.Configuration? = null
    private var historicalPosts = false
    @Volatile private var denyBotTask = false
    @Volatile private var composerFixture = false
    @Volatile private var nonOwner = false
    /** The Tasks list carries what Release notes dispatched, oldest waiting first to show state outranks time. */
    @Volatile private var dispatched = false
    /** A second Task asks too, with options to pick from. */
    @Volatile private var choices = false
    /** The waiting Task's question cites a file between two paragraphs, long enough to be cut. */
    @Volatile private var citesFile = false
    private val citedGroup = "bbbbbbbbbbbbbbbbbbbbbbbb"
    /** Release notes is in chats without its owner; the server lists them to whoever asks, so only the app's check hides them. */
    @Volatile private var guestChats = false
    private val guestReads = java.util.concurrent.atomic.AtomicInteger()
    private fun guestChat(id: String, user: String, group: Boolean = false, title: String? = null, bots: String = "\"Release notes\"", botToBot: Boolean = false) =
        """{"sessionId":"$id","group":$group,"title":${title?.let { "\"$it\"" }},"user":{"id":"u-$id","name":"$user","email":null,"avatarURL":null},
            "lastActiveAt":"2026-11-08T09:00:00Z","archived":false,"botToBot":$botToBot,"bots":[$bots],"own":false}"""
    /** chat-plain's Bot name, long enough to fill the header when set. */
    @Volatile private var plainTitle = "Release notes"
    /** A pull request linked to the Bot's own session, which Bot details leaves out (#4790). */
    @Volatile private var linkedPr = false
    /** The Bot's instructions save is refused with the server's reason (#4084). */
    @Volatile private var refuseInstructions = false
    /** When non-null, serves a synthetic runtime quota window with this usedPercent for fixture-runtime. */
    @Volatile private var quotaUsedPercent: Double? = null
    /** When true, fixture-runtime is an Antigravity out of its Claude & GPT pool with its Gemini one hardly used. */
    @Volatile private var quotaAntigravity = false
    @Volatile private var quotaResetsAfter = java.time.Duration.ofHours(3)
    private val fixtureAgent get() = if (quotaAntigravity) "antigravity" else "claude-code"
    /** When true, serves a Sign in required quota state for fixture-runtime. */
    @Volatile private var quotaNeedsSignIn = false
    @Volatile private var sentTitle: String? = null
    @Volatile private var sentAvatar: Pair<String, String>? = null
    /** Where the backend says the uploaded photo is hosted; the test's image loader answers it, so no network is used. */
    private val hostedPhoto = "https://lh3.googleusercontent.com/a/synthetic-bot-photo"
    /** The raw image the Edit Bot photo upload sent, and its content type. */
    @Volatile private var sentPhoto: ByteArray? = null
    @Volatile private var sentPhotoType: String? = null
    /** Holds the photo upload's answer, and makes it a failure. */
    @Volatile private var holdPhotoUpload: java.util.concurrent.CountDownLatch? = null
    @Volatile private var failPhotoUpload = false
    @Volatile private var sentInstructions: String? = null
    @Volatile private var sentBypass: Boolean? = null
    private val patchPaths = java.util.concurrent.CopyOnWriteArrayList<String>()
    /** What was answered to the Task's question, as the request carried it. */
    private val sentAnswers = java.util.concurrent.CopyOnWriteArrayList<String>()
    private val triggerRequests = java.util.concurrent.atomic.AtomicInteger()
    /** The Bot's own read is held until released, or fails, while the Bots list already names its runtime. */
    @Volatile private var holdBotRead: java.util.concurrent.CountDownLatch? = null
    @Volatile private var failBotRead = false
    private val cites get() = if (!citesFile) "" else
        ""","body":"The draft, as built:\n\n![notes](https://nuphos.ai/_reply-images/$citedGroup)\n\nIt replaces the 0.25 page.""""
    private val tasks get() = listOf(
        Triple("task-old", "Prune stale branches", """"lastActiveAt":"2026-11-01T09:00:00Z","runtimeState":{"schemaVersion":2,"state":"idle","phase":"idle"}"""),
        Triple("task-wait", "Confirm the release date", """"lastActiveAt":"2026-11-02T09:00:00Z","inputRequests":[{"id":"q1","question":"Ship 0.26 on Friday?"$cites}]"""),
        Triple("task-run", "Collect merged PRs", """"lastActiveAt":"2026-11-03T09:00:00Z","activeRun":{"streamId":"s1"},"runtimeState":{"schemaVersion":2,"state":"active","phase":"turn"}"""),
        Triple("task-new", "Draft the changelog", """"lastActiveAt":"2026-11-07T09:00:00Z","runtimeState":{"schemaVersion":2,"state":"idle","phase":"idle"}"""),
    )
    private var dockHistory = false
    private var dockSources = false
    private var dockFallbacks = false
    private val dockOpenedTargets = java.util.concurrent.CopyOnWriteArrayList<String>()
    private val dockWrites = java.util.concurrent.CopyOnWriteArrayList<String>()
    private val dockOpen = java.util.concurrent.atomic.AtomicBoolean()
    private val botReads = java.util.concurrent.atomic.AtomicInteger()
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    /** chat-box is the 1:1 of a Bot whose Box has a desktop; chat-plain's Bot has none. */
    private data class Bot(val id: String, val title: String, val avatar: String, val desktop: Boolean, val asked: String, val answer: String)
    private val bots get() = mapOf(
        "chat-box" to Bot("bot-box", "Sign-in helper", "05-rembrandt", true,
            "Sign in to the staging dashboard for me.", "I opened the sign-in page in a browser on my Box. Open my desktop to type your password."),
        "chat-plain" to Bot("bot-plain", plainTitle, "02-leonardo", false,
            "Draft the 0.26 release notes.", "Here is a first draft of the 0.26 release notes."),
    )

    private fun chat(id: String, bot: Bot): String {
        fun post(n: String, sender: String, text: String, at: String) =
            """{"id":"$n","role":"user","metadata":{"version":1,"sender":$sender,"sentAt":"$at"${if (n == "a") ""","sourceSessionId":"${bot.id}"""" else ""}},"parts":[{"type":"text","text":"$text"}]}"""
        val posts = (if (historicalPosts) (0..39).map { index ->
            post("history-$index", """{"type":"user","id":"viewer","displayName":"Preview User"}""",
                "Historical post $index. A retained conversation position should survive opening the Bot Task.", "2026-11-08T09:38:00Z")
        } else emptyList()) + listOf(
            post("u", """{"type":"user","id":"viewer","displayName":"Preview User"}""", bot.asked, "2026-11-08T09:38:00Z"),
            post("a", """{"type":"agent","id":"${bot.id}","displayName":"${bot.title}"}""", bot.answer, "2026-11-08T09:39:00Z"),
        )
        return """{"sessionId":"$id","kind":"channel","title":"${bot.title}","isOwner":true,"transcriptUpdatedAt":"t","messageCount":2,"activitySeq":2,"readSeq":2,
            "faces":[{"id":"${bot.id}","name":"${bot.title}","agent":{"avatar":"${bot.avatar}"}}],"messages":[${posts.joinToString(",")}]}"""
    }
    private fun bot(bot: Bot): String {
        val desktop = if (bot.desktop) ""","canOpenDesktop":true""" else ""
        val native = if (composerFixture) ""","agentRuntime":"$fixtureAgent","runtimeId":"fixture-runtime","runtimeLabel":"Fixture Box"""" else ""
        return """{"sessionId":"${bot.id}","title":"${bot.title}","avatar":"${bot.avatar}","isOwner":${!nonOwner},"canManage":${!nonOwner},"readOnly":$nonOwner$native,"messages":[
            {"id":"task-prompt","role":"user","parts":[{"type":"text","text":"Draft the 0.26 release notes."}]},
            {"id":"task-answer","role":"assistant","parts":[{"type":"text","text":"Release notes draft: Shared Bot Tasks keep the conversation and working context together."}]}],
            "runtimeState":{"schemaVersion":2,"state":"idle","phase":"idle","actions":{"send":true}$desktop}}"""
    }

    private val computerDesktopRequested = java.util.concurrent.atomic.AtomicBoolean()

    @Before fun before() {
        val target = inst.targetContext
        target.getSharedPreferences("bot-desktop-fixture", Context.MODE_PRIVATE).edit().clear().commit()
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot-desktop-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val chatId = bots.keys.firstOrNull { path.endsWith("/agent/conversations/$it") }
            val ofBot = bots.values.firstOrNull { path.endsWith("/agent/conversations/${it.id}") }
            val ofTask = tasks.firstOrNull { path.endsWith("/agent/conversations/${it.first}") }
            if (ofBot != null) {
                botReads.incrementAndGet()
                holdBotRead?.await(30, java.util.concurrent.TimeUnit.SECONDS)
                if (failBotRead) return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                    .code(500).message("fixture").body("""{"error":{"message":"internal"}}""".toResponseBody(Http.jsonMedia)).build()
                if (denyBotTask) return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                    .code(403).message("fixture").body("""{"error":{"message":"Session access denied"}}""".toResponseBody(Http.jsonMedia)).build()
            }
            if (request.method == "POST" && path.contains("/decisions/") && path.endsWith("/answer")) {
                sentAnswers.add(okio.Buffer().also { request.body?.writeTo(it) }.readUtf8())
            }
            if (request.method == "PATCH" && path.endsWith("/agent/conversations/bot-plain/title")) {
                patchPaths.add(path)
                val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                val next = org.json.JSONObject(sent).getString("title")
                sentTitle = next
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                    .body("""{"title":"$next"}""".toResponseBody(Http.jsonMedia)).build()
            }
            if (request.method == "PUT" && path.endsWith("/agent/conversations/bot-plain/avatar/image")) {
                patchPaths.add(path)
                sentPhotoType = request.body?.contentType()?.toString()
                sentPhoto = okio.Buffer().also { request.body?.writeTo(it) }.readByteArray()
                holdPhotoUpload?.await(30, java.util.concurrent.TimeUnit.SECONDS)
                val url = hostedPhoto
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                    .code(if (failPhotoUpload) 500 else 200).message("fixture")
                    .body("""{"avatar":"$url"}""".toResponseBody(Http.jsonMedia)).build()
            }
            if (request.method == "PATCH" && path.endsWith("/agent/conversations/bot-plain/avatar")) {
                patchPaths.add(path)
                val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                val obj = org.json.JSONObject(sent)
                sentAvatar = obj.getString("avatar") to obj.getString("background")
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                    .body("""{"ok":true}""".toResponseBody(Http.jsonMedia)).build()
            }
            if (request.method == "PATCH" && path.endsWith("/agent/conversations/bot-plain/instructions")) {
                patchPaths.add(path)
                val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                val next = org.json.JSONObject(sent).getString("instructions")
                sentInstructions = next
                val (code, reply) = if (refuseInstructions) 400 to """{"error":{"code":"invalid_request","message":"Instructions must be at most 8000 characters"}}"""
                    else 200 to """{"instructions":${org.json.JSONObject.quote(next)}}"""
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                    .body(reply.toResponseBody(Http.jsonMedia)).build()
            }
            if (request.method == "PUT" && path.endsWith("/agent/auto-mode/bypass")) {
                val sent = okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                sentBypass = org.json.JSONObject(sent).getBoolean("bypass")
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                    .body("""{"ok":true}""".toResponseBody(Http.jsonMedia)).build()
            }
            if (path.contains("/guest-chats")) guestReads.incrementAndGet()
            val body = when {
                guestChats && path.endsWith("/bot-plain/guest-chats") -> """{"chats":[${listOf(
                    guestChat("guest-bots", "Mei Chen", bots = "\"Release notes\",\"Budget keeper\"", botToBot = true),
                    guestChat("guest-group", "Mei Chen", group = true, title = "Offsite planning"),
                    guestChat("guest-leo", "Leo Park"), guestChat("guest-ana", "Ana Silva"),
                    guestChat("guest-sam", "Sam Okafor"), guestChat("guest-ivy", "Ivy Tanaka"),
                ).joinToString(",")}]}"""
                guestChats && path.endsWith("/bot-plain/guest-chats/guest-bots") -> """{"messages":[
                    {"index":0,"sender":{"type":"agent","id":"bot-budget","name":"Budget keeper"},"sentAt":"2026-11-08T09:00:00.000Z","text":"What is in 0.26?"},
                    {"index":1,"sender":{"type":"agent","id":"bot-plain","name":"Release notes"},"sentAt":"2026-11-08T09:01:00.000Z","text":"Twelve merged changes, two of them fixes."},
                    {"index":2,"sender":{"type":"agent","id":"bot-budget","name":"Budget keeper"},"sentAt":"2026-11-08T09:02:00.000Z","text":"Please list them by area, and say which ones change something a person sees, so that I can check the cost of each one before the release notes go out."},
                    {"index":3,"sender":{"type":"agent","id":"bot-plain","name":"Release notes"},"sentAt":"2026-11-08T09:03:00.000Z","text":"| Area | Changes | Fixes |\n| --- | --- | --- |\n| Chat | 7 | 1 |\n| Desktop | 5 | 1 |"}]}"""
                dockFallbacks && path.endsWith("/favorites") ->
                    """{"entries":[{"label":"Legacy favorite","key":"legacy.page"}],"revision":1}"""
                dockSources && path.endsWith("/favorites") ->
                    """{"entries":[{"label":"Pinned release chat","key":"agent-session:chat-plain"},
                        {"label":"Pinned Files","key":"team.files"}],"revision":1}"""
                dockSources && path.endsWith("/connectors") ->
                    """{"github":[{"id":"demo-source","accountLogin":"Preview Engineering"}],
                        "notion":[{"id":"demo-notes","label":"Preview Notes"}]}"""
                path.endsWith("/agent-runtimes") -> """{"runtimes":[]}"""
                path.endsWith("/agent-runtimes/quota") -> when {
                    quotaUsedPercent != null -> {
                        val resetsAt = java.time.Instant.now().plus(java.time.Duration.ofHours(3)).toString()
                        """{"quotas":[{"runtimeId":"fixture-runtime","available":true,"windows":[{"id":"five_hour","label":"5-hour","usedPercent":$quotaUsedPercent,"resetsAt":"$resetsAt"}]}]}"""
                    }
                    quotaAntigravity -> {
                        val resetsAt = java.time.Instant.now().plus(quotaResetsAfter).toString()
                        """{"quotas":[{"runtimeId":"fixture-runtime","provider":"antigravity","available":true,"windows":[
                            {"id":"gemini-weekly","label":"Gemini · Weekly","usedPercent":4,"resetsAt":"$resetsAt"},
                            {"id":"3p-weekly","label":"Claude & GPT · Weekly","usedPercent":100,"resetsAt":"$resetsAt"}]}]}"""
                    }
                    quotaNeedsSignIn ->
                        """{"quotas":[{"runtimeId":"fixture-runtime","available":false,"reason":"Sign in required","windows":[]}]}"""
                    else -> """{"quotas":[]}"""
                }
                path.endsWith("/agent/devices") -> """{"devices":[
                    {"deviceId":"online","label":"Online fixture","online":true,"desktopRuntimeId":"fixture-host"},
                    {"deviceId":"offline","label":"Offline fixture","online":false,"desktopRuntimeId":"offline-host"},
                    {"deviceId":"unsupported","label":"Unsupported fixture","online":true}]}"""
                path.endsWith("/runtime-desktop/runtime/fixture-host") && request.method == "POST" -> {
                    computerDesktopRequested.set(true)
                    "{}"
                }

                path.endsWith("/browser-tabs/bot-box") && request.method == "POST" -> {
                    dockWrites.add("open")
                    dockOpenedTargets.add(okio.Buffer().also { request.body?.writeTo(it) }.readUtf8())
                    dockOpen.set(true)
                    """{"id":"fixture-tab"}"""
                }
                path.endsWith("/browser-tabs/bot-box/fixture-tab/focus") && request.method == "POST" -> {
                    dockWrites.add("focus")
                    """{"ok":true}"""
                }
                path.endsWith("/browser-tabs/bot-box/fixture-tab/view") && request.header("Upgrade") == "websocket" -> {
                    dockWrites.add("view")
                    "{}"
                }
                path.endsWith("/browser-tabs/bot-box/fixture-tab") && request.method == "DELETE" -> {
                    dockWrites.add("close")
                    dockOpen.set(false)
                    """{"ok":true}"""
                }
                path.endsWith("/browser-tabs/bot-box") && dockFallbacks ->
                    """{"tabs":[],"dock":{"tabs":[],"recent":[{"href":"/teams/${team.id}/agent","title":"Recent agent page"}]}}"""
                path.endsWith("/browser-tabs/bot-box") && dockHistory -> {
                    val history = (1..7).joinToString(",") { index ->
                        """{"href":"/teams/${team.id}/browser?url=https://example.com/$index","title":"Recent page $index","url":"https://example.com/$index"}"""
                    }
                    """{"tabs":[],"dock":{"tabs":[],"recent":[$history]}}"""
                }
                path.endsWith("/browser-tabs/bot-box") -> if (dockOpen.get()) {
                    """{"tabs":[{"id":"fixture-tab","title":"Fixture page","url":"https://example.com"}]}"""
                } else """{"tabs":[]}"""

                citesFile && path.endsWith("/teams/${team.id}/file-transfers/$citedGroup/download") ->
                    """{"groupId":"$citedGroup","expiresAt":"2099-01-01T00:00:00Z","createdAt":"2026-11-02T09:00:00Z","files":[
                        {"id":"f1","fileName":"release-notes.pdf","status":"ready","contentType":"application/pdf","downloadUrl":"https://storage.example.test/release-notes.pdf","size":2048}]}"""
                path.endsWith("/model-config") && quotaAntigravity -> """{"status":"ready","options":[{"id":"model","name":"Model","kind":"model","currentValue":"claude-sonnet-4-6","options":[{"value":"claude-sonnet-4-6","name":"Claude Sonnet 4.6"}]}]}"""
                path.endsWith("/model-config") && composerFixture -> """{"status":"ready","options":[{"id":"model","name":"Model","kind":"model","currentValue":"sonnet","options":[{"value":"sonnet","name":"Sonnet"},{"value":"opus","name":"Opus"}]}]}"""
                chatId != null -> chat(chatId, bots.getValue(chatId))
                ofBot != null -> bot(ofBot)
                ofTask != null -> """{"sessionId":"${ofTask.first}","title":"${ofTask.second}","isOwner":true,"canManage":true,"readOnly":false,"parentSessionId":"bot-plain",
                    "messages":[{"id":"m","role":"assistant","parts":[{"type":"text","text":"Working on: ${ofTask.second}."}]}]}"""
                path.endsWith("/agents") -> bots.entries.first { path.contains("/${it.key}/") }.value
                    .let { """{"agents":[{"sessionId":"${it.id}","title":"${it.title}","avatar":"${it.avatar}","ownerId":"${if (denyBotTask || nonOwner) "another-viewer" else "viewer"}"}]}""" }
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                path.endsWith("/agent/conversations") && request.url.queryParameter("bots") == "true" -> """{"conversations":[${bots.values.joinToString(",") {
                    """{"sessionId":"${it.id}","title":"${it.title}","avatar":"${it.avatar}","isOwner":${!nonOwner},"readOnly":$nonOwner,"agentRuntime":"$fixtureAgent","runtimeId":"fixture-runtime","runtimeLabel":"Fixture Box","lastActiveAt":"2026-11-08T09:39:00Z",
                        "instructions":"Ship the 2.4 release. Ask before tagging."}""" }}],"hasMore":false}"""
                path.endsWith("/agent/conversations") && request.url.queryParameter("kind") == "channel" -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agent/triggers") -> {
                    triggerRequests.incrementAndGet()
                    "[]"
                }
                path.endsWith("/agent/conversations") -> """{"conversations":[${if (!dispatched) "" else tasks.joinToString(",") { (id, title, rest) ->
                    val asks = if (choices && id == "task-old") ""","inputRequests":[{"id":"q2","question":"Which notes lead?","options":["Fixes","Features"]}]""" else ""
                    """{"sessionId":"$id","title":"$title","isOwner":true,"agentRuntime":"claude-code","parentSessionId":"bot-plain",$rest$asks}""" }}],"hasMore":false}"""
                linkedPr && path.endsWith("/agent/conversations/bot-plain/resources") ->
                    """{"resources":[{"id":"pr1","provider":"github","title":"Release notes for 0.26","url":"https://github.com/example/project/pull/42","state":"open","number":42}]}"""
                path.endsWith("/resources") -> """{"resources":[]}"""
                path.endsWith("/read") -> """{"activitySeq":2,"readSeq":2,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("bot_desktop_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync {
            savedAccess = access().value
            // Signed in as the Bot's owner, through the app's own restore, since the viewer needs a user.
            auth = AuthSession(app, tokens); auth.restore()
        }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync {
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            savedConfiguration?.let(::configure)
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun render(
        chatId: String,
        taskNavigation: Boolean = false,
        listBots: Boolean = false,
        onLink: (String) -> Unit = {},
    ) {
        // As Home loads it: where a Bot's face and runtime come from.
        if (listBots) {
            inst.runOnMainSync { store.refresh() }
            var listed = false
            repeat(100) { if (!listed) { inst.runOnMainSync { listed = store.bots.isNotEmpty() }; Thread.sleep(50) } }
            assertTrue("The synthetic Bots listing did not load", listed)
        }
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    if (!taskNavigation) ChannelScreen(chatId, onBack = { fail("The chat closed itself") }, onLink = onLink)
                    else {
                        val nav = rememberNavController()
                        NavHost(nav, startDestination = "chat") {
                            composable("chat") {
                                ChannelScreen(chatId, onBack = { fail("The retained chat closed itself") }, onLink = {},
                                    onOpenTask = { id -> nav.navigate("task/$id") })
                            }
                            composable("task/{id}") { entry ->
                                ai.nuphos.android.ui.chat.ConversationScreen(entry.arguments!!.getString("id")!!,
                                    fresh = false, onBack = { nav.popBackStack() }, nav = nav)
                            }
                        }
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText(bots.getValue(chatId).answer).fetchSemanticsNodes().isNotEmpty() }
    }
    private val button = hasText("Desktop") and hasClickAction()

    /**
     * The Browser Dock, from the Bot's Task menu: as on iOS, a Bot's chat has no Dock button of its own (#6155),
     * so the Dock is reached where iOS reaches it, from the Bot's Task. [openDock] taps Task actions, then the
     * menu's Work tools item (`chat_menu_work_tools`, `TaskMenu.Item.WorkTools`), which opens the Dock.
     */
    private fun renderDock(onLink: (String) -> Unit = {}, onOpenConnectors: () -> Unit = {}) {
        inst.runOnMainSync { store.refresh() }
        var listed = false
        repeat(100) { if (!listed) { inst.runOnMainSync { listed = store.bots.isNotEmpty() }; Thread.sleep(50) } }
        assertTrue("The synthetic Bots listing did not load", listed)
        lateinit var bot: ai.nuphos.android.session.ChatSession
        inst.runOnMainSync { bot = store.session("bot-box", "Sign-in helper").also { s -> store.botRow("bot-box")?.let(s::seedFromListRow) } }
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    androidx.compose.runtime.LaunchedEffect(bot) { if (bot.needsLoad) bot.load() }
                    ai.nuphos.android.ui.chat.ConversationMenu(bot, store, onArchived = {}, onOpenDesktop = {},
                        onOpenConversation = onLink, onOpenConnectors = onOpenConnectors)
                }
            }
        }
        compose.waitUntil(5_000) { bot.isOwner && bot.canManage }
    }

    private fun openDock() {
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.chat_task_actions)).performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.chat_menu_work_tools)).performClick()
    }

    @Test fun computerPageOpensDirectDesktop() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ai.nuphos.android.ui.agent.RuntimesPage()
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Desktop").fetchSemanticsNodes().size == 1 }
        compose.onNodeWithText("Desktop").performClick()
        compose.waitUntil(5_000) { computerDesktopRequested.get() }
    }

    @Test fun browserDockListsOpensAndClosesTabs() {
        val openLabel = compose.activity.getString(R.string.chat_dock_open_address, "https://example.com/")
        renderDock()
        openDock()
        compose.waitUntilExactlyOneExists(hasTestTag("dock-web-address"), timeoutMillis = 5_000)
        compose.onNodeWithText("Fixture page").assertDoesNotExist()
        compose.onNodeWithTag("dock-web-address").performClick().performTextReplacement("https://example.com")
        compose.waitUntilExactlyOneExists(hasText(openLabel), timeoutMillis = 5_000)
        compose.onNodeWithText(openLabel).performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("dock-web-address").performImeAction()
        compose.waitUntil(5_000) { "view" in dockWrites }
        val close = compose.activity.getString(R.string.shell_close)
        compose.onNodeWithContentDescription(close).performClick()
        compose.waitUntilExactlyOneExists(hasText("Fixture page"))
        compose.onAllNodesWithContentDescription(compose.activity.getString(R.string.chat_dock_close_tab)).onFirst().performScrollTo().performClick()
        compose.waitUntilExactlyOneExists(hasTestTag("dock-web-address"), timeoutMillis = 5_000)
        compose.onNodeWithText("Fixture page").assertDoesNotExist()
        assertEquals(listOf("open", "view", "close"), dockWrites.toList())
    }

    @Test fun browserDockNewTabShowsSixRecentPagesAndOpensWorkspaceDestinations() {
        dockHistory = true
        renderDock()
        openDock()
        compose.waitUntilExactlyOneExists(hasText("Recent page 1"), timeoutMillis = 5_000)
        capture("dock-new-tab")

        compose.onNodeWithText("Recent page 6").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Recent page 7").assertDoesNotExist()
        compose.onNodeWithText("Files").performScrollTo().performClick()
        compose.waitUntilExactlyOneExists(hasText("Files is open on your Mac."), timeoutMillis = 5_000)
        compose.onNodeWithText("Desktop").performScrollTo().assertIsDisplayed()
        capture("dock-workspace")

        assertEquals("team.files", org.json.JSONObject(dockOpenedTargets.single()).getString("page"))
        assertEquals(listOf("open", "focus"), dockWrites.toList())

        compose.onNodeWithText("Recent page 1").performScrollTo().performClick()
        compose.waitUntil(5_000) { "view" in dockWrites }
        val href = org.json.JSONObject(dockOpenedTargets.last()).getString("href")
        assertTrue(href.endsWith("?url=https%3A%2F%2Fexample.com%2F1"))
        assertEquals(listOf("open", "focus", "open", "view"), dockWrites.toList())
    }

    @Test fun browserDockListsFavoritesAndBoundSourcesAndOpensTheirDestinations() {
        dockSources = true
        val openedConnectors = java.util.concurrent.atomic.AtomicInteger()
        val openedConversation = java.util.concurrent.atomic.AtomicReference<String>()
        renderDock(onLink = { openedConversation.set(it) }, onOpenConnectors = { openedConnectors.incrementAndGet() })
        openDock()
        compose.waitUntilExactlyOneExists(hasText("Pinned release chat"), timeoutMillis = 5_000)
        compose.onNodeWithText("Favorites").assertIsDisplayed()
        capture("dock-favorites")
        compose.onNodeWithText("Pinned release chat").performClick()
        assertEquals("https://nuphos.ai/teams/${team.id}/agent/chat-plain", openedConversation.get())
        openDock()
        compose.waitUntilExactlyOneExists(hasText("Preview Engineering"), timeoutMillis = 5_000)
        compose.onNodeWithText("Preview Notes").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Source control").assertIsDisplayed()
        compose.onNodeWithText("GitHub").assertIsDisplayed()
        capture("dock-connected-sources")
        compose.onNodeWithText("Preview Engineering").performClick()
        assertEquals(1, openedConnectors.get())
        assertTrue(dockWrites.isEmpty())
    }

    @Test fun browserDockOpensUnsupportedRecentAndLegacyFavoritesOnMac() {
        dockFallbacks = true
        renderDock()
        openDock()
        compose.waitUntilExactlyOneExists(hasText("Legacy favorite"), timeoutMillis = 5_000)
        compose.onNodeWithText("Legacy favorite").performClick()
        compose.waitUntilExactlyOneExists(hasText("Legacy favorite is open on your Mac."), timeoutMillis = 5_000)
        assertEquals("legacy.page", org.json.JSONObject(dockOpenedTargets.single()).getString("page"))

        compose.onNodeWithText("Recent agent page").performClick()
        compose.waitUntilExactlyOneExists(hasText("Recent agent page is open on your Mac."), timeoutMillis = 5_000)
        assertEquals("/teams/${team.id}/agent", org.json.JSONObject(dockOpenedTargets.last()).getString("href"))
        assertEquals(listOf("open", "focus", "open", "focus"), dockWrites.toList())
    }

    @Test fun browserDockSearchesBeyondRecentPreviewAndOpensSearchOrWorkspace() {
        dockHistory = true
        dockSources = true
        renderDock()
        openDock()
        compose.waitUntilExactlyOneExists(hasText("Recent page 6"), timeoutMillis = 5_000)
        compose.onNodeWithText("Recent page 7").assertDoesNotExist()
        val search = compose.onNodeWithTag("dock-web-address")
        search.performClick().performTextReplacement("RECENT 7")
        compose.onNodeWithText("Search for “RECENT 7”").assertIsDisplayed()
        compose.onNodeWithText("Recent page 7").assertIsDisplayed()
        compose.onNodeWithText("Recent page 6").assertDoesNotExist()
        compose.onNodeWithText("Favorites").assertDoesNotExist()
        capture("dock-history-search")

        search.performTextReplacement("runtime terminal")
        compose.onNodeWithText("Runtime terminal").assertIsDisplayed()
        compose.onNodeWithText("Local terminal").assertDoesNotExist()
        capture("dock-workspace-search")

        search.performTextReplacement("preview & notes")
        compose.onNodeWithText("Search for “preview & notes”").performClick()
        compose.waitUntil(5_000) { "view" in dockWrites }
        val href = org.json.JSONObject(dockOpenedTargets.single()).getString("href")
        val encodedSearch = android.net.Uri.parse(href).getQueryParameter("url")
        assertEquals("preview & notes", android.net.Uri.parse(requireNotNull(encodedSearch)).getQueryParameter("q"))
        assertEquals(listOf("open", "view"), dockWrites.toList())
    }

    @Test fun browserDockConnectsToSelectedTabWithoutFocusingOnMac() {
        dockOpen.set(true)
        renderDock()
        openDock()
        compose.waitUntilExactlyOneExists(hasText("Fixture page"))
        compose.onNodeWithText("Fixture page").performClick()
        compose.waitUntil(5_000) { "view" in dockWrites }
        assertEquals(listOf("view"), dockWrites.toList())
    }

    @Test fun channelMembershipDoesNotExposePrivateBotTask() {
        denyBotTask = true
        render("chat-plain", taskNavigation = true)
        compose.waitUntil(5_000) { botReads.get() > 0 && store.session("bot-plain", "Release notes")?.loadError != null }
        compose.onNodeWithTag("chat-bot-task").assertDoesNotExist()
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("task-summary").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-task-entry").assertDoesNotExist()
        androidx.test.espresso.Espresso.pressBack()
        compose.onNodeWithTag("channel-transcript").assertExists()
    }

    @Test fun botTaskReturnsToOriginalChatScrollAndDraft() {
        historicalPosts = true
        val app = inst.targetContext.applicationContext as NuphosApplication
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(auth.user!!.id) }
        render("chat-plain", taskNavigation = true)
        compose.waitUntil(5_000) { store.session("bot-plain", "Release notes")?.readAllowed == true }
        compose.waitUntil(8_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasSetTextAction()).performTextInput("Retained Bot draft")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("channel-transcript").performScrollToIndex(12)
        compose.waitForIdle()
        fun position() = compose.onNodeWithTag("channel-transcript").fetchSemanticsNode()
            .config[SemanticsProperties.VerticalScrollAxisRange].value()
        val before = position()
        assertTrue(before > 5)
        // The details card's own entry sits in the details, not in the transcript.
        compose.onNodeWithTag("bot-task-entry").assertDoesNotExist()
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-task-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        capture("5-bot-details-task-button")
        compose.onNodeWithTag("bot-task-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(5_000) { store.session("bot-plain", "Release notes")?.readAllowed == true }
        compose.onNodeWithText("Release notes draft: Shared Bot Tasks keep the conversation and working context together.").assertExists()
        compose.waitUntil(5_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        capture("6-bot-own-task")
        compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chat_task_actions)).performClick()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_share_add_people)).assertDoesNotExist()
        // This deep-link fixture did not load the Bots catalog: archive stays disabled rather than using the Task endpoint.
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_menu_archive)).assertIsNotEnabled()
        androidx.test.espresso.Espresso.pressBack()
        compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chat_back)).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        assertEquals(before, position(), 0.05f)
        compose.onNode(hasSetTextAction()).assertTextContains("Retained Bot draft")
        capture("7-task-return-scroll-and-draft")
    }

    @Test fun titleBarTaskButtonOpensBotTaskAndReturns() {
        render("chat-plain", taskNavigation = true)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("chat-more").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("chat-more").performClick()
        compose.onNodeWithTag("chat-bot-task")
            .assert(hasText(inst.targetContext.getString(R.string.chat_task_fallback_title)) and hasClickAction())
        capture("11-title-bar-task-button")
        compose.onNodeWithTag("chat-bot-task").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Release notes draft: Shared Bot Tasks keep the conversation and working context together.").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chat_back)).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("chat-more").assertExists()
    }

    // A way into the product from a Bot's chat (#4205), as HomeNavigationFixtureDeviceTest has for home.
    // Where an entry sits is not asserted, only that it is there and opens what it names.

    /** Waits for what [find] matches, failing with [missing] rather than a bare timeout. */
    private fun reach(missing: String, find: () -> SemanticsNodeInteractionCollection) =
        assertTrue(missing, runCatching { compose.waitUntil(8_000) { find().fetchSemanticsNodes().isNotEmpty() } }.isSuccess)

    @Test fun botChatReachesItsOwnTask() {
        render("chat-plain", taskNavigation = true)
        val task = inst.targetContext.getString(R.string.chat_task_fallback_title)
        val ownTask = "Release notes draft: Shared Bot Tasks keep the conversation and working context together."
        fun opensOwnTask(entry: String) {
            if (entry == "chat-bot-task") compose.onNodeWithTag("chat-more").performClick()
            compose.onNodeWithTag(entry).performClick()
            assertTrue("$entry did not leave the Bot's chat", runCatching {
                compose.waitUntil(8_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isEmpty() }
            }.isSuccess)
            reach("$entry did not open the Bot's own Task") { compose.onAllNodesWithText(ownTask) }
            compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chat_back)).performClick()
            reach("Back from the Bot's own Task did not return to its chat") { compose.onAllNodesWithTag("channel-transcript") }
        }
        // One tap from the title bar.
        reach("The Bot's chat has no ⋯ in its title bar") { compose.onAllNodesWithTag("chat-more") }
        compose.onNodeWithTag("chat-more").performClick()
        compose.onNodeWithTag("chat-bot-task").assert(hasText(task) and hasClickAction())
        androidx.test.espresso.Espresso.pressBack()
        opensOwnTask("chat-bot-task")
        // And from Bot details, as on Desktop and iOS.
        reach("The Bot's chat has no way into Bot details") { compose.onAllNodesWithTag("bot-details-entry") }
        compose.onNodeWithTag("bot-details-entry").assertHasClickAction().performClick()
        reach("Bot details offer no Task") { compose.onAllNodesWithTag("bot-task-entry") }
        compose.onNodeWithTag("bot-task-entry").assert(hasText(task) and hasClickAction())
        opensOwnTask("bot-task-entry")
    }

    /** With Bot avatars on, the face's corner badge is the header's only runtime mark, as on iOS. */
    @Test fun botAvatarsOnShowTheRuntimeMarkOnceInTheHeader() = headerRuntimeMarks(avatars = true, shot = "12-header-bot-avatars-on")

    /** With Bot avatars off, the avatar itself is the header's only runtime mark, as on iOS. */
    @Test fun botAvatarsOffShowTheRuntimeMarkOnceInTheHeader() = headerRuntimeMarks(avatars = false, shot = "13-header-bot-avatars-off")

    private fun headerRuntimeMarks(avatars: Boolean, shot: String) {
        composerFixture = true
        val app = inst.targetContext.applicationContext as NuphosApplication
        val previous = app.botAvatarsEnabled
        try {
            inst.runOnMainSync { app.updateBotAvatars(avatars) }
            render("chat-plain", taskNavigation = true)
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("chat-more").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("chat-more").performClick()
            compose.onNodeWithTag("chat-bot-task").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isEmpty() }
            compose.waitUntil(5_000) { compose.onAllNodesWithText("Fixture Box", substring = true).fetchSemanticsNodes().isNotEmpty() }
            compose.waitForIdle()
            capture(shot)
            val marks = compose.onAllNodesWithTag("runtime-provider-mark", useUnmergedTree = true).fetchSemanticsNodes().size
            assertEquals("With Bot avatars ${if (avatars) "on" else "off"} the header shows the runtime mark once", 1, marks)
        } finally {
            inst.runOnMainSync { app.updateBotAvatars(previous) }
        }
    }

    @Test fun aBotWithoutADesktopHasNoButton() {
        render("chat-plain")
        // Long enough for the Bot's own read to land.
        compose.mainClock.advanceTimeBy(2_000)
        compose.waitForIdle()
        assertTrue(compose.onAllNodes(button).fetchSemanticsNodes().isEmpty())
        // Nowhere to open a Task: no Task item either, so no ⋯ at all.
        compose.onNodeWithTag("chat-more").assertDoesNotExist()
        compose.onNodeWithTag("chat-bot-task").assertDoesNotExist()
        // Nothing dispatched: nothing under the name.
        compose.onNodeWithTag("bot-state", useUnmergedTree = true).assertDoesNotExist()
        capture("2-no-desktop")
    }

    @Test fun botPageShowsAndOpensWhatItDispatched() {
        dispatched = true
        render("chat-plain", taskNavigation = true, listBots = true)
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("bot-details-entry") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-task-row").fetchSemanticsNodes().size == 4 }
        compose.waitForIdle()
        val order = compose.onAllNodesWithTag("bot-task-row").fetchSemanticsNodes()
            .map { node -> node.config[SemanticsProperties.Text].first().text }
        assertEquals(listOf("Confirm the release date", "Collect merged PRs", "Draft the changelog", "Prune stale branches"), order)
        // The waiting Task says what it waits on, its question's first line; its dot still says that it waits.
        val statuses = compose.onAllNodesWithTag("bot-task-status", useUnmergedTree = true).fetchSemanticsNodes()
            .map { node -> node.config[SemanticsProperties.Text].first().text }
        assertEquals("Ship 0.26 on Friday?", statuses.first())
        compose.onAllNodesWithText(inst.targetContext.getString(R.string.chat_summary_needs_input)).assertCountEquals(1)
        compose.onAllNodesWithContentDescription(inst.targetContext.getString(R.string.chat_summary_needs_input), useUnmergedTree = true)
            .assertCountEquals(1)
        capture("9-bot-details")
        compose.onNodeWithTag("task-summary").performScrollToNode(hasText(inst.targetContext.getString(R.string.chat_bot_details_no_triggers)))
            .performTouchInput { swipeUp() }
        capture("9b-bot-details-triggers")
        compose.onAllNodesWithTag("bot-task-row")[1].performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Working on: Collect merged PRs.").fetchSemanticsNodes().isNotEmpty() }
        capture("10-sub-task-open")
        compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chat_back)).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("channel-transcript").fetchSemanticsNodes().isNotEmpty() }
        // One Task waits on you and one runs, yet the header shows only the Bot's name, as on iOS (#6312).
        compose.onNodeWithTag("bot-state", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("bot-task-entry").assertDoesNotExist()
        capture("8-bot-header")
    }

    @Test fun theOwnerReadsATeammatesChat() {
        guestChats = true
        render("chat-plain", taskNavigation = true, listBots = true)
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("bot-details-entry") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("bot-guest-chat").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("bot-guest-chat").assertCountEquals(5)
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_guest_chats)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_show_more)).performScrollTo()
        capture("guest-chats-section")
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_show_more)).performClick()
        compose.onAllNodesWithTag("bot-guest-chat").assertCountEquals(6)

        compose.onNodeWithText("Release notes & Budget keeper").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-guest-bubble").fetchSemanticsNodes().isNotEmpty() }
        // The chat opens at its newest message; a small screen composes the oldest one only after scrolling up.
        compose.onNodeWithTag("bot-guest-transcript").performScrollToNode(hasText(inst.targetContext.getString(R.string.chat_bot_read_only)))
        // A short message's bubble is as wide as its words, not the column.
        val column = compose.onNodeWithTag("bot-guest-transcript").getBoundsInRoot()
        val short = compose.onNode(hasTestTag("bot-guest-bubble") and hasAnyDescendant(hasText("What is in 0.26?"))).getBoundsInRoot()
        assertTrue("$short in $column", short.right - short.left < (column.right - column.left) * 0.75f)
        capture("guest-chat-transcript")
        androidx.test.espresso.Espresso.pressBack()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-guest-chat").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun someoneElsesBotListsNoChats() {
        guestChats = true
        composerFixture = true
        nonOwner = true
        render("chat-plain")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Sonnet").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("bot-guest-chat").assertCountEquals(0)
        assertEquals(0, guestReads.get())
    }

    /** The capsule's two tap zones: the name opens Bot details as before, the count opens the Bot's inbox over the chat. */
    @Test fun theCountOpensTheInboxAndAnswersThere() {
        dispatched = true
        render("chat-plain", taskNavigation = true, listBots = true)
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("bot-inbox-entry").fetchSemanticsNodes().isNotEmpty() }
        // One question and one running Task: the Task that waits is counted by its question.
        compose.onNodeWithTag("bot-inbox-entry").assertContentDescriptionEquals(inst.targetContext.getString(R.string.chats_bot_inbox_entry, 2))
        compose.onNodeWithTag("bot-details-entry").assertHeightIsEqualTo(44.dp).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-details-close").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-inbox").assertDoesNotExist()
        compose.onNodeWithTag("bot-details-close").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("task-summary").fetchSemanticsNodes().isEmpty() }
        openInbox()
        // The chat stays under the panel, out of reach until it closes; one question has nothing to page.
        compose.onNodeWithTag("bot-details-entry").assertDoesNotExist()
        compose.onNodeWithTag("bot-inbox-position").assertDoesNotExist()
        compose.onAllNodesWithTag("bot-task-row").assertCountEquals(4)
        capture("14-bot-inbox")
        val inPanel = hasAnyAncestor(hasTestTag("bot-inbox"))
        // The panel's card is dense: a pill is 36 high, where the chat's is 44.
        compose.onNode(hasTestTag("bot-question-dismiss") and inPanel).assertHeightIsEqualTo(36.dp)
        compose.onNode(hasSetTextAction() and inPanel).performTextInput("Friday works")
        compose.onNode(hasTestTag("bot-question-send") and inPanel).performClick()
        compose.waitUntil(5_000) { sentAnswers.isNotEmpty() }
        assertEquals("Friday works", org.json.JSONObject(sentAnswers.single()).getString("text"))
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("bot-question") and inPanel).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_summary_no_questions)).assertIsDisplayed()
        closeInbox { compose.onNodeWithTag("bot-inbox-close").performClick() }
        compose.onNodeWithTag("bot-inbox-entry").assertContentDescriptionEquals(inst.targetContext.getString(R.string.chats_bot_inbox_entry, 1))
        // A Task opens from its row, and the panel goes with it.
        openInbox()
        compose.onAllNodesWithTag("bot-task-row")[1].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Working on: Collect merged PRs.").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-inbox").assertDoesNotExist()
    }

    /** Questions show one at a time, paged by the arrows, and an option's lettered row answers with one tap. */
    @Test fun theInboxPagesItsQuestionsAndAnswersByOption() {
        dispatched = true
        choices = true
        render("chat-plain", taskNavigation = true, listBots = true)
        openInbox()
        val inPanel = hasAnyAncestor(hasTestTag("bot-inbox"))
        compose.onNodeWithTag("bot-inbox-position").assertTextEquals("1/2")
        compose.onAllNodes(hasTestTag("bot-question") and inPanel).assertCountEquals(1)
        compose.onNodeWithTag("bot-inbox-previous").assertIsNotEnabled()
        // The panel's sub-task rows repeat each question's title, so look for it on the card itself.
        val onCard = hasAnyAncestor(hasTestTag("bot-question")) and inPanel
        // Whichever question comes first, an answer typed into one survives paging away and back.
        val typedFirst = compose.onAllNodes(hasText("Ship 0.26 on Friday?") and onCard).fetchSemanticsNodes().isNotEmpty()
        if (!typedFirst) compose.onNodeWithTag("bot-inbox-next").performClick()
        compose.onNode(hasSetTextAction() and inPanel).performTextInput("Friday works")
        compose.onNodeWithTag(if (typedFirst) "bot-inbox-next" else "bot-inbox-previous").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-question-option").fetchSemanticsNodes().size == 2 }
        compose.onNodeWithTag(if (typedFirst) "bot-inbox-previous" else "bot-inbox-next").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasSetTextAction() and inPanel and hasText("Friday works")).fetchSemanticsNodes().isNotEmpty() }
        if (typedFirst) compose.onNodeWithTag("bot-inbox-next").performClick()
        compose.onNodeWithTag("bot-inbox-position").assertTextEquals("2/2")
        compose.onNodeWithTag("bot-inbox-next").assertIsNotEnabled()
        // Whichever question came first, the one with options is at most a step back.
        compose.waitForIdle()
        if (compose.onAllNodesWithTag("bot-question-option").fetchSemanticsNodes().isEmpty()) compose.onNodeWithTag("bot-inbox-previous").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-question-option").fetchSemanticsNodes().size == 2 }
        compose.onAllNodes(hasText("A") and inPanel, useUnmergedTree = true).assertCountEquals(1)
        capture("15-bot-inbox-options")
        compose.onAllNodesWithTag("bot-question-option")[1].performClick()
        compose.waitUntil(5_000) { sentAnswers.isNotEmpty() }
        assertEquals("Features", org.json.JSONObject(sentAnswers.single()).getJSONArray("choices").getString(0))
        // The question left takes its place, and there is nothing to page.
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-inbox-position").fetchSemanticsNodes().isEmpty() }
        compose.onNode(hasText("Ship 0.26 on Friday?") and onCard).assertIsDisplayed()
        compose.onNode(hasSetTextAction() and inPanel and hasText("Friday works")).assertIsDisplayed()
    }

    /** The panel's dense card shows a file its question cites as the file's card (#6594), whether the body is cut or open. */
    @Test fun theInboxCardShowsTheFileItsQuestionCites() {
        dispatched = true
        citesFile = true
        render("chat-plain", taskNavigation = true, listBots = true)
        openInbox()
        val inPanel = hasAnyAncestor(hasTestTag("bot-inbox"))
        val inBody = hasAnyAncestor(hasTestTag("bot-question-body")) and hasAnyAncestor(hasTestTag("bot-question")) and inPanel
        // A file that is not an image or video is a channel post's Save chip (#6599), named by its click label.
        val file = SemanticsMatcher("saves release-notes.pdf") { it.config.getOrNull(SemanticsActions.OnClick)?.label == "Save release-notes.pdf" } and inBody
        reach("No file card for release-notes.pdf in the inbox card's body while it is cut") { compose.onAllNodes(file, useUnmergedTree = true) }
        compose.onAllNodes(file, useUnmergedTree = true).assertCountEquals(1)
        compose.onAllNodes(hasText("_reply-images", substring = true) and inPanel, useUnmergedTree = true).assertCountEquals(0)
        compose.onNode(hasTestTag("bot-question-more") and inPanel).performClick()
        compose.waitForIdle()
        reach("No file card for release-notes.pdf in the inbox card's body after Show more") { compose.onAllNodes(file, useUnmergedTree = true) }
        val card = compose.onNode(file, useUnmergedTree = true).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val before = compose.onNode(hasText("The draft, as built:", substring = true) and inBody, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val after = compose.onNode(hasText("It replaces the 0.25 page.", substring = true) and inBody, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("The file card is not between its paragraphs: $before $card $after", before.bottom <= card.top && card.bottom <= after.top)
        capture("17-bot-inbox-cited-file")
    }

    /** A long name gives way on the capsule: the count, the inbox's only way in, keeps its width and opens it. */
    @Test fun aLongBotNameLeavesTheCountOnTheCapsule() {
        dispatched = true
        plainTitle = "Release notes for the spring platform and documentation update"
        render("chat-plain", taskNavigation = true, listBots = true)
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("bot-inbox-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-details-entry").assertIsDisplayed()
        compose.onNodeWithTag("bot-inbox-entry").assertIsDisplayed().assertWidthIsAtLeast(48.dp)
        capture("16-bot-inbox-long-name")
        openInbox()
    }

    /** Back, a swipe up, the close button and a tap outside each shrink the inbox away and leave the chat under it. */
    @Test fun backSwipeCloseAndOutsideTapCloseTheInbox() {
        dispatched = true
        render("chat-plain", taskNavigation = true, listBots = true)
        val closes = listOf<() -> Unit>(
            { androidx.test.espresso.Espresso.pressBack() },
            { compose.onNodeWithTag("bot-inbox").performTouchInput { swipeUp() } },
            { compose.onNodeWithTag("bot-inbox-close").performClick() },
            { compose.onRoot().performTouchInput { click(androidx.compose.ui.geometry.Offset(centerX, bottom - 8f)) } },
        )
        closes.forEach { close ->
            openInbox()
            closeInbox(close)
            compose.onNodeWithTag("channel-transcript").assertIsDisplayed()
        }
    }

    private fun closeInbox(close: () -> Unit) {
        close()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-inbox").fetchSemanticsNodes().isEmpty() }
    }

    private fun openInbox() {
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("bot-inbox-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-inbox-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-inbox").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    /** As on Desktop (#4080): a pull request linked to the Bot's own session stays off Bot details. A Task's summary keeps it. */
    @Test fun botDetailsLeavesOutChanges() {
        linkedPr = true
        render("chat-plain")
        compose.waitUntil(5_000) { store.session("bot-plain", "Release notes")?.readAllowed == true }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("task-summary").fetchSemanticsNodes().isNotEmpty() }
        // The linked pull request has loaded, so its absence is the sheet's choice.
        compose.waitUntil(5_000) { store.session("bot-plain", "Release notes")?.linkedResources?.resources?.isNotEmpty() == true }
        compose.waitForIdle()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_summary_changes)).assertDoesNotExist()
        compose.onNodeWithText("Release notes for 0.26").assertDoesNotExist()
        capture("11-bot-details-no-changes")
    }

    /** iOS ChannelView `header`: a 44pt capsule with a 32pt face, and the Bot's other ways out behind one ⋯. */
    @Test fun theTitleIsACapsuleAndTheRestSitsBehindMore() {
        render("chat-box")
        compose.onNodeWithTag("bot-details-entry").assertHeightIsEqualTo(44.dp)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("chat-more").fetchSemanticsNodes().isNotEmpty() }
        // Nothing waits and nothing runs, so the capsule has no count.
        compose.onNodeWithTag("bot-inbox-entry").assertDoesNotExist()
        // No separate Desktop or Dock icons in the bar.
        compose.onNodeWithContentDescription(inst.targetContext.getString(R.string.chat_dock_browser_tabs)).assertDoesNotExist()
        compose.onNodeWithTag("chat-desktop").assertDoesNotExist()
        compose.onNodeWithTag("chat-more").performClick()
        compose.onNodeWithTag("chat-desktop").assert(hasText("Desktop") and hasClickAction())
    }

    @Test fun aBotWithADesktopOpensItFromTheHeader() {
        render("chat-box")
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("chat-more").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("chat-more").performClick()
        compose.waitUntilExactlyOneExists(hasTestTag("chat-desktop"))
        capture("3-desktop-button")
        compose.onNodeWithTag("chat-desktop").performClick()
        // The Task screen's own viewer, for the Bot's session.
        val close = inst.targetContext.getString(R.string.shell_close)
        compose.waitUntilExactlyOneExists(hasContentDescription(close), timeoutMillis = 5_000)
        compose.onNodeWithContentDescription(close).assertHasClickAction()
        capture("4-desktop-viewer")
    }

    /** A Bot's runtime and model are picked in its details; its chat's composer shows neither. */
    @Test fun ownerPicksBotModelInDetails() {
        composerFixture = true
        render("chat-plain")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-entry").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(compose.onAllNodesWithTag("bot-composer.model").fetchSemanticsNodes().isEmpty())
        captureComposer("bot-details-android-chat")
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Sonnet").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-runtime").assertHasClickAction()
        // Its value keeps to one line, as on iOS; the full name is still what it says.
        compose.onNodeWithText("Claude Code · Fixture Box").assertIsDisplayed()
        captureComposer("bot-details-android-owner")
        compose.onNodeWithTag("bot-details-model").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Opus").fetchSemanticsNodes().isNotEmpty() }
        captureComposer("bot-details-android-model")
    }

    @Test fun nonOwnerSeesBotRuntimeAndModelReadOnly() {
        composerFixture = true
        nonOwner = true
        render("chat-plain")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Sonnet").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-runtime").assertHasNoClickAction()
        compose.onNodeWithTag("bot-details-model").assertHasNoClickAction()
        compose.onNodeWithTag("bot-edit-entry").assertDoesNotExist()
        compose.onNodeWithTag("bot-desktop-entry").assertDoesNotExist()
        compose.onNodeWithText("Claude Code · Fixture Box").assertIsDisplayed()
        // As on iOS, the read-only rows carry no note of their own and Access rows are locked.
        compose.onNodeWithText("Only the owner can change model settings.").assertDoesNotExist()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_summary_needs_input)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("bot-details-access-credentials").performScrollTo().assertHasNoClickAction()
        compose.onNodeWithTag("bot-details-access-computers").performScrollTo().assertHasNoClickAction()
        compose.onNodeWithTag("bot-details-mode").performScrollTo().assertHasNoClickAction()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_summary_triggers)).assertDoesNotExist()
        assertEquals(0, triggerRequests.get())
        // The title now lives in the fixed header (an accessibility heading only), so there is nothing to scroll to.
        compose.onNodeWithTag("bot-details-title").assertExists()
        captureComposer("bot-details-android-member")
    }

    /** A Bot whose own read is slow still shows what it runs and its model while that read is on its way. */
    @Test fun runtimeShowsWhileBotLoads() {
        composerFixture = true
        val hold = java.util.concurrent.CountDownLatch(1).also { holdBotRead = it }
        try {
            render("chat-plain", listBots = true)
            compose.onNodeWithTag("bot-details-entry").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-details-runtime").fetchSemanticsNodes().isNotEmpty() }
            compose.waitForIdle()
            assertTrue("The runtime read as unset", compose.onAllNodesWithText("Claude Code · Fixture Box").fetchSemanticsNodes().isNotEmpty())
            val model = runCatching { compose.waitUntil(6_000) { compose.onAllNodesWithText("Sonnet").fetchSemanticsNodes().isNotEmpty() } }
            assertTrue("The Bot's model did not show while it loads", model.isSuccess)
            assertFalse("The Bot's read landed before the check", store.session("bot-plain", "Release notes").loaded)
            captureComposer("bot-details-android-loading")
        } finally { hold.countDown() }
        compose.waitUntil(10_000) { store.session("bot-plain", "Release notes").loaded }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-details-runtime").assertHasClickAction()
        captureComposer("bot-details-android-loaded")
    }

    /** A Bot whose own read fails still shows what it runs and its model. */
    @Test fun runtimeAndModelShowWhenBotReadFails() {
        composerFixture = true
        failBotRead = true
        render("chat-plain", listBots = true)
        compose.waitUntil(5_000) { store.session("bot-plain", "Release notes").loadError != null }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-details-runtime").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        assertTrue("The Bot's runtime is missing", compose.onAllNodesWithText("Claude Code · Fixture Box").fetchSemanticsNodes().isNotEmpty())
        val model = runCatching { compose.waitUntil(10_000) { compose.onAllNodesWithText("Sonnet").fetchSemanticsNodes().isNotEmpty() } }
        assertTrue("The Bot's model never showed", model.isSuccess)
        assertTrue("The runtime picker opens for a Bot whose read failed",
            compose.onAllNodes(androidx.compose.ui.test.hasTestTag("bot-details-runtime") and hasClickAction()).fetchSemanticsNodes().isEmpty())
        captureComposer("bot-details-android-failed")
    }

    /** Owner sees Desktop button (when runtime has desktop), Runtime usage bar, persistent Needs your input, Access, and Edit pencil. */
    @Test fun ownerSeesDesktopUsageAccessAndNeedsInput() {
        composerFixture = true
        quotaUsedPercent = 38.0
        render("chat-box", taskNavigation = true, listBots = true)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-usage").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-edit-entry").assertIsDisplayed().assertHasClickAction()
        compose.onNodeWithTag("bot-task-entry").assertIsDisplayed().assertHasClickAction()
        compose.onNodeWithTag("bot-desktop-entry").assertIsDisplayed().assertHasClickAction()
        compose.onNodeWithTag("bot-details-usage").assertTextContains("62% left", substring = true)
        captureComposer("bot-details-android-owner-aligned")
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_summary_needs_input)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_summary_no_questions)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_bot_access)).performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("bot-details-access-credentials").performScrollTo().assertHasClickAction()
        compose.onNodeWithTag("bot-details-access-computers").performScrollTo().assertHasClickAction()
        compose.onNodeWithTag("bot-details-mode").performScrollTo().assertHasClickAction()
        compose.onNodeWithText(inst.targetContext.getString(R.string.auto_mode)).performScrollTo().assertIsDisplayed()
    }

    /** Tapping Desktop inside Bot details closes the sheet and opens the desktop viewer. */
    @Test fun ownerOpensDesktopFromBotDetails() {
        composerFixture = true
        render("chat-box", taskNavigation = true, listBots = true)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-desktop-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-desktop-entry").performClick()
        val close = inst.targetContext.getString(R.string.shell_close)
        compose.waitUntilExactlyOneExists(hasContentDescription(close), timeoutMillis = 5_000)
        compose.onNodeWithContentDescription(close).assertHasClickAction()
    }

    /** Runtime usage bar renders amber (>=80%), red (>=95%) and spent (100% Limit reached) states. */
    @Test fun usageBarShowsAmberState() {
        composerFixture = true
        quotaUsedPercent = 85.0
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-usage").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-usage").assertTextContains("15% left", substring = true)
        captureComposer("bot-details-android-usage-amber")
    }

    @Test fun usageBarShowsRedState() {
        composerFixture = true
        quotaUsedPercent = 96.0
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-usage").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-usage").assertTextContains("4% left", substring = true)
        captureComposer("bot-details-android-usage-red")
    }

    @Test fun usageBarShowsSpentState() {
        composerFixture = true
        quotaUsedPercent = 100.0
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-usage").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-usage").assertTextContains(inst.targetContext.getString(R.string.agent_limit_reached), substring = true)
        captureComposer("bot-details-android-usage-spent")
    }

    /** #8195: Antigravity meters each model family on its own, so the line says whose limit was reached. */
    @Test fun usageBarNamesTheAntigravityModelFamily() {
        composerFixture = true
        quotaAntigravity = true
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-usage").fetchSemanticsNodes().isNotEmpty() }
        captureComposer("bot-details-android-usage-antigravity-${if (dark) "dark" else "light"}")
        compose.onNodeWithTag("bot-details-usage")
            .assertTextContains("Claude & GPT · ${inst.targetContext.getString(R.string.agent_limit_reached)} · ", substring = true)
        compose.onNodeWithTag("bot-details-usage").assertResetTimeOnOneLine()
    }

    @Test fun antigravityUsageSharesTheTitleRowAtTheDefaultTextSize() = antigravityUsageIsWhole(fontScale = 1f, below = false)

    @Test fun antigravityUsageGoesUnderTheTitleInLargeText() = antigravityUsageIsWhole(fontScale = 2f, below = true)

    @Test fun antigravityUsageIsWholeOnANarrowScreen() = antigravityUsageIsWhole(fontScale = 1f, below = false, widthDp = 320)

    @Test fun antigravityUsageIsWholeOnANarrowScreenInLargeText() = antigravityUsageIsWhole(fontScale = 2f, below = true, widthDp = 320)

    /** The Spanish title leaves too little room beside it for the time, whatever time is left. */
    @Test fun antigravityUsageGoesUnderALongTitleOnA320dpScreen() = antigravityUsageIsWhole(fontScale = 1f, below = true, widthDp = 320, language = "es")

    @Test fun antigravityUsageGoesUnderALongTitleOnA320dpScreenInLargerText() = antigravityUsageIsWhole(fontScale = 1.3f, below = true, widthDp = 320, language = "es")

    @Test fun antigravityUsageGoesUnderALongTitleOnA360dpScreenInLargerText() = antigravityUsageIsWhole(fontScale = 1.3f, below = true, widthDp = 360, language = "es")

    /** The same title on a wider screen leaves room for the time, so the line stays beside it. */
    @Test fun antigravityUsageStaysBesideALongTitleWhereTheTimeFits() = antigravityUsageIsWhole(fontScale = 1f, below = false, widthDp = 360, language = "es")

    /** A runtime without model families keeps its one line beside the title, whatever the text size. */
    @Test fun otherUsageStaysBesideTheTitleInLargeText() {
        quotaUsedPercent = 38.0
        openPlainDetailsAt(fontScale = 2f)
        assertUsagePlace(below = false)
        assertEquals("One line", 1, compose.onNodeWithTag("bot-details-usage").textLayout().lineCount)
    }

    private fun antigravityUsageIsWhole(fontScale: Float, below: Boolean, widthDp: Int? = null, language: String? = null) {
        quotaAntigravity = true
        if (language != null) quotaResetsAfter = java.time.Duration.ofMinutes(23 * 60 + 59)
        openPlainDetailsAt(fontScale, widthDp, language)
        captureComposer("bot-details-android-usage-antigravity-${widthDp?.let { "${it}dp-" }.orEmpty()}${language?.let { "$it-" }.orEmpty()}font$fontScale-${if (dark) "dark" else "light"}")
        compose.onNodeWithTag("bot-details-usage").assertTextContains("Claude & GPT · ", substring = true)
        assertUsagePlace(below)
        compose.onNodeWithTag("bot-details-usage").assertResetTimeOnOneLine()
        compose.onNodeWithTag("bot-details-usage").assertWordsWhole()
    }

    /** Opens Bot details, scrolled to its usage, at this text size and, when given, on a screen this wide and in this language. */
    private fun openPlainDetailsAt(fontScale: Float, widthDp: Int? = null, language: String? = null) {
        composerFixture = true
        inst.runOnMainSync {
            val current = compose.activity.resources.configuration
            savedConfiguration = android.content.res.Configuration(current)
            configure(android.content.res.Configuration(current).apply {
                this.fontScale = fontScale
                if (language != null) setLocale(java.util.Locale.forLanguageTag(language))
                if (widthDp != null) {
                    densityDpi = compose.activity.resources.displayMetrics.widthPixels * 160 / widthDp
                    screenWidthDp = widthDp
                }
            })
        }
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-usage").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-usage").performScrollTo()
        val density = compose.onNodeWithTag("bot-details-usage").textLayout().layoutInput.density
        assertEquals("Text size", fontScale, density.fontScale, 0.01f)
        if (widthDp != null) assertEquals("Screen width", widthDp.toFloat(), compose.activity.resources.displayMetrics.widthPixels / density.density, 1f)
    }

    @Suppress("DEPRECATION")
    private fun configure(configuration: android.content.res.Configuration) =
        compose.activity.resources.updateConfiguration(configuration, compose.activity.resources.displayMetrics)

    /** Whether the usage is on the card title's row or, from the same left edge, under it. */
    private fun assertUsagePlace(below: Boolean) {
        fun bounds(node: SemanticsNodeInteraction) = node.fetchSemanticsNode().run { androidx.compose.ui.geometry.Rect(positionInRoot, androidx.compose.ui.geometry.Size(size.width.toFloat(), size.height.toFloat())) }
        val usage = bounds(compose.onNodeWithTag("bot-details-usage"))
        val title = bounds(compose.onNode(hasText(compose.activity.getString(R.string.agent_runtime)) and
            !hasAnyAncestor(hasTestTag("bot-details-runtime")), useUnmergedTree = true))
        if (below) assertTrue("Under the title: $usage, $title", usage.top >= title.bottom && usage.left == title.left)
        else assertTrue("Beside the title: $usage, $title", usage.left >= title.right && usage.top < title.bottom && title.top < usage.bottom)
    }

    /** Owner switches permission mode from Auto Mode to Full Access in Access card. */
    @Test fun ownerSwitchesPermissionModeToFullAccess() {
        composerFixture = true
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-mode").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-mode").performScrollTo().performClick()
        val fullAccess = inst.targetContext.getString(R.string.bypass_permissions)
        compose.waitUntil(5_000) { compose.onAllNodesWithText(fullAccess).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(fullAccess).performClick()
        compose.waitUntil(5_000) { sentBypass == true }
        assertEquals(true, sentBypass)
        compose.onNodeWithText(fullAccess).assertIsDisplayed()
    }

    /** Edit Bot sheet updates name, background, and instructions, sending only modified fields. */
    @Test fun ownerEditsBotInEditBotSheet() {
        composerFixture = true
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-edit-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-edit-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-name").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("edit-bot-name").assertIsDisplayed()
        captureComposer("edit-bot-android-initial")
        compose.onNodeWithTag("edit-bot-name").performTextReplacement("Release notes v2")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("edit-bot-bg:sky").performScrollTo().performClick()
        compose.onNodeWithTag("edit-bot-instructions").performScrollTo().performTextReplacement("Be brief.")
        compose.waitUntil(5_000) {
            compose.onAllNodesWithText("Be brief.", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        captureComposer("edit-bot-android-edited")
        compose.onNodeWithTag("edit-bot-save").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-sheet").fetchSemanticsNodes().isEmpty() }
        assertEquals("Release notes v2", sentTitle)
        assertEquals("02-leonardo" to "sky", sentAvatar)
        assertEquals("Be brief.", sentInstructions)
        assertEquals(3, patchPaths.size)
    }

    /**
     * The owner picks a real photo from the system photo picker: it is uploaded as a JPEG, the preview wears it
     * over the Bot's chosen scene, and the sheet saves nothing else. While an upload is on its way, neither a
     * character nor Save can be tapped; a failed upload gives the characters back.
     */
    @Test fun ownerPicksAPhotoFromTheSystemPickerAndItUploads() {
        composerFixture = true
        val resolver = inst.targetContext.contentResolver
        val seeded = android.content.ContentValues().apply {
            put(android.provider.MediaStore.Images.Media.DISPLAY_NAME, "nuphos-e2e-photo-${System.nanoTime()}.png")
            put(android.provider.MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(android.provider.MediaStore.Images.Media.RELATIVE_PATH, "Pictures/nuphos-e2e")
        }.let { resolver.insert(android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, it) } ?: error("Could not seed a photo")
        installHostedPhotoLoader()
        try {
            resolver.openOutputStream(seeded)!!.use {
                Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFF2F6FDE.toInt()) }
                    .compress(Bitmap.CompressFormat.PNG, 100, it)
            }
            openPlainDetails()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-edit-entry").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("bot-edit-entry").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-photo").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("edit-bot-bg:winter-grove").performScrollTo().performClick()
            compose.onNodeWithTag("edit-bot-photo").performScrollTo().performClick()

            // The real system picker opens; tap the first photo in it.
            fun pickFirstPhoto() {
                val deadline = System.currentTimeMillis() + 60_000
                var picked = false
                while (!picked && System.currentTimeMillis() < deadline) {
                    picked = tapFirstPhotoInPicker()
                    if (!picked) Thread.sleep(500)
                }
                assertTrue("The system photo picker never showed a photo to pick", picked)
            }
            fun characters() = compose.onAllNodes(SemanticsMatcher("a built-in character") {
                it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("edit-bot-face:") == true
            })
            fun assertCharactersEnabled(enabled: Boolean) {
                val nodes = characters()
                val count = nodes.fetchSemanticsNodes().size
                assertTrue("No characters on the sheet", count > 0)
                repeat(count) { if (enabled) nodes[it].assertIsEnabled() else nodes[it].assertIsNotEnabled() }
            }

            // A first upload that fails.
            val failing = java.util.concurrent.CountDownLatch(1)
            holdPhotoUpload = failing
            failPhotoUpload = true
            pickFirstPhoto()
            compose.waitUntil(30_000) { sentPhoto != null }
            assertCharactersEnabled(false)
            compose.onNodeWithTag("edit-bot-save").assertIsNotEnabled()
            characters()[0].performScrollTo()
            captureComposer("edit-bot-android-uploading")
            failing.countDown()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("edit-bot-photo-error").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(inst.targetContext.getString(R.string.chat_ok)).performClick()
            assertCharactersEnabled(true)

            // The second succeeds.
            val succeeding = java.util.concurrent.CountDownLatch(1)
            holdPhotoUpload = succeeding
            failPhotoUpload = false
            sentPhoto = null
            compose.onNodeWithTag("edit-bot-photo").performScrollTo().performClick()
            pickFirstPhoto()
            compose.waitUntil(30_000) { sentPhoto != null }
            assertCharactersEnabled(false)
            succeeding.countDown()
            val sent = sentPhoto!!
            // The upload is a raw body, as on Desktop; the server reads the image format from the bytes.
            assertEquals("application/octet-stream", sentPhotoType)
            assertTrue("Not a JPEG", sent.size > 3 && sent[0] == 0xFF.toByte() && sent[1] == 0xD8.toByte())
            assertTrue("Over the 2 MB limit", sent.size <= 2 * 1024 * 1024)
            val decoded = android.graphics.BitmapFactory.decodeByteArray(sent, 0, sent.size)
            assertEquals("A centered square", decoded.width, decoded.height)
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText(inst.targetContext.getString(R.string.profile_edit_change_photo)).fetchSemanticsNodes().isNotEmpty()
            }
            assertCharactersEnabled(true)
            compose.onNodeWithTag("edit-bot-photo-preview").performScrollTo().assertIsDisplayed()
            captureComposer("edit-bot-android-photo-picked")
            // The photo is already saved; saving the sheet sends nothing more.
            compose.onNodeWithTag("edit-bot-save").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-sheet").fetchSemanticsNodes().isEmpty() }
            assertEquals("Only the two photo uploads were sent: $patchPaths", 2, patchPaths.size)
            assertTrue(patchPaths.all { it.contains("/agent/conversations/bot-plain/avatar/image") })
        } finally {
            resolver.delete(seeded, null, null)
            restoreImageLoader()
        }
    }

    /**
     * Swaps the app's avatar image loader for one that answers [hostedPhoto] with a transparent image holding a
     * magenta disc, so the Bot's scene shows around the photo and nothing reaches the network.
     */
    @OptIn(coil3.annotation.ExperimentalCoilApi::class)
    private fun installHostedPhotoLoader() {
        val image = Bitmap.createBitmap(64, 64, Bitmap.Config.ARGB_8888).also {
            android.graphics.Canvas(it).drawCircle(32f, 32f, 20f, android.graphics.Paint().apply { color = 0xFFE0457B.toInt() })
        }
        val loader = coil3.ImageLoader.Builder(inst.targetContext.applicationContext).components {
            add(coil3.svg.SvgDecoder.Factory())
            add(coil3.intercept.Interceptor { chain ->
                val request = chain.request
                if (request.data == hostedPhoto) coil3.request.SuccessResult(image.asImage(), request) else chain.proceed()
            })
        }.build()
        agentImagesLoaderField().apply { isAccessible = true }.set(agentImagesInstance(), loader)
    }

    private fun restoreImageLoader() {
        agentImagesLoaderField().apply { isAccessible = true }.set(agentImagesInstance(), null)
    }

    private fun agentImagesClass() = Class.forName("ai.nuphos.android.ui.components.AgentImages")
    private fun agentImagesLoaderField() = agentImagesClass().getDeclaredField("loader")
    private fun agentImagesInstance() = agentImagesClass().getDeclaredField("INSTANCE").apply { isAccessible = true }.get(null)

    /** Taps the first thumbnail of the system photo picker, found through the accessibility tree. */
    private fun tapFirstPhotoInPicker(): Boolean {
        val root = inst.uiAutomation.rootInActiveWindow ?: return false
        val queue = java.util.ArrayDeque<android.view.accessibility.AccessibilityNodeInfo>().apply { add(root) }
        while (queue.isNotEmpty()) {
            val node = queue.poll()
            val id = node.viewIdResourceName.orEmpty()
            val described = node.contentDescription?.toString().orEmpty().startsWith("Photo")
            if (id.endsWith(":id/icon_thumbnail") || described && node.packageName?.toString() != inst.targetContext.packageName) {
                var target: android.view.accessibility.AccessibilityNodeInfo? = node
                while (target != null && !target.isClickable) target = target.parent
                if (target?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK) == true) return true
            }
            for (i in 0 until node.childCount) node.getChild(i)?.let(queue::add)
        }
        return false
    }

    /** Saving Edit Bot without changes sends no PATCH requests. */
    @Test fun savingUntouchedEditBotSendsNothing() {
        composerFixture = true
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-edit-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-edit-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-save").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("edit-bot-save").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-sheet").fetchSemanticsNodes().isEmpty() }
        assertTrue("Expected no PATCHes, got $patchPaths", patchPaths.isEmpty())
    }

    /** A refused save surfaces "Could not save Bot" alert and keeps the sheet open with draft text. */
    @Test fun refusedEditBotShowsErrorAlertAndKeepsDraft() {
        composerFixture = true
        refuseInstructions = true
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-edit-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-edit-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-instructions").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("edit-bot-instructions").performScrollTo().performTextReplacement("Too long instructions.")
        compose.onNodeWithTag("edit-bot-save").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-error").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_bot_edit_save_failed)).assertIsDisplayed()
        compose.onNodeWithTag("edit-bot-error").assertTextEquals("Instructions must be at most 8000 characters")
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_ok)).performClick()
        compose.onNodeWithTag("edit-bot-instructions").assertTextContains("Too long instructions.")
    }

    /** Partial failure (title saves 200, instructions refused 400) keeps unsaved drafts intact. */
    @Test fun partialFailureRefusalKeepsInstructionsDraft() {
        composerFixture = true
        refuseInstructions = true
        openPlainDetails()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-edit-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-edit-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-name").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("edit-bot-name").performTextReplacement("Release notes v2")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("edit-bot-instructions").performScrollTo().performTextReplacement("Unsaved draft instructions.")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.onNodeWithTag("edit-bot-save").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("edit-bot-error").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_bot_edit_save_failed)).assertIsDisplayed()
        compose.onNodeWithTag("edit-bot-error").assertTextEquals("Instructions must be at most 8000 characters")
        compose.onNodeWithText(inst.targetContext.getString(R.string.chat_ok)).performClick()
        assertEquals("Release notes v2", sentTitle)
        compose.onNodeWithTag("edit-bot-instructions").performScrollTo().assertTextContains("Unsaved draft instructions.")
        compose.onNodeWithTag("edit-bot-name").performScrollTo().assertTextContains("Release notes v2")
    }

    private fun openPlainDetails() {
        render("chat-plain", taskNavigation = true, listBots = true)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("bot-details-entry").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-details-entry").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("task-summary").fetchSemanticsNodes().isNotEmpty() }
    }

    private fun captureComposer(name: String) {
        compose.waitForIdle()
        val output = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let(::File)
            ?: inst.targetContext.getExternalFilesDir(null) ?: error("No screenshot directory")
        output.mkdirs()
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(output, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    /** Screenshots for review, only with `-e botDesktopShots true`. */
    private fun capture(name: String) {
        if (InstrumentationRegistry.getArguments().getString("botDesktopShots") != "true") return
        compose.waitForIdle()
        Thread.sleep(500)
        val directory = File(inst.targetContext.getExternalFilesDir(null), "bot-desktop").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
