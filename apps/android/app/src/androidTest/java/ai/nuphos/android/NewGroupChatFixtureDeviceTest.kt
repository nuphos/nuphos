package ai.nuphos.android

import android.content.Context
import android.graphics.Bitmap
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.*
import ai.nuphos.android.ui.home.HomeScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.serialization.builtins.ListSerializer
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

/**
 * #5825: "+" follows its tab, and New Group Chat makes a chat with the people and Bots picked,
 * a teammate's public Bot among them (#8130).
 * All responses are synthetic. Unknown requests fail; this client never opens a socket.
 */
@RunWith(AndroidJUnit4::class)
class NewGroupChatFixtureDeviceTest {
    private val compose = createComposeRule()
    private val a = Team("507f1f77bcf86cd799439021", "Northwind Labs", role = "ADMINISTRATOR", isOwner = true)
    private val token = "group-chat-synthetic-no-credentials"
    private val requests = CopyOnWriteArrayList<Request>()
    private val unexpected = CopyOnWriteArrayList<Request>()
    /** Every write, in order: method, path, body. */
    private val writes = CopyOnWriteArrayList<Triple<String, String, String>>()
    @Volatile private var botsJson = BOTS
    @Volatile private var membersJson = MEMBERS
    /** The team directory, or null when it can't be read. */
    @Volatile private var directoryJson: String? = """{"members":[]}"""
    @Volatile private var createFailures = 0
    @Volatile private var inviteRefused = false
    @Volatile private var made = false
    private lateinit var app: NuphosApplication
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private var savedAccess: Any? = null
    private lateinit var savedAuth: AuthSession
    private var savedPrefs: Map<String, *> = emptyMap<String, Any>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>
    private fun ok(request: Request, body: String, code: Int = 200) = Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
        .code(code).message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()

    private val network = object : ExternalResource() {
        override fun before() {
            app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            savedAuth = app.authSession
            // AgentStore writes the last team, the remembered "has chats" launch tab and more; later tests read them.
            savedPrefs = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).all.toMap()
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                AiAccess.activate(token); AiAccess.grant(token)
                auth = AuthSession(app, app.tokenStore)
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
                state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                requests += request
                val path = request.url.encodedPath
                val inTeam = request.url.queryParameter("teamId") == a.id
                val body = request.body?.let { okio.Buffer().also { b -> it.writeTo(b) }.readUtf8() }.orEmpty()
                if (request.method != "GET") writes += Triple(request.method, path, body)
                when {
                    request.method == "GET" && path == "/agent/conversations" && inTeam -> when {
                        request.url.queryParameter("bots") == "true" -> ok(request, """{"conversations":$botsJson,"hasMore":false}""")
                        request.url.queryParameter("kind") == "channel" && made && request.url.queryParameter("scope") == "mine" ->
                            ok(request, """{"conversations":[{"sessionId":"group-1","teamId":"${a.id}","kind":"channel","title":"Launch room","isOwner":true,"lastActiveAt":"2026-01-03T00:00:00Z"}],"hasMore":false}""")
                        else -> ok(request, """{"conversations":[],"hasMore":false,"nextCursor":null}""")
                    }
                    request.method == "GET" && path == "/teams" -> ok(request, """{"teams":${Http.json.encodeToString(ListSerializer(Team.serializer()), listOf(a))}}""")
                    request.method == "GET" && path == "/teams/discoverable" -> ok(request, """{"teams":[]}""")
                    request.method == "GET" && path == "/teams/${a.id}/members" -> ok(request, """{"members":$membersJson}""")
                    request.method == "GET" && path == "/agent/team-directory" && inTeam ->
                        directoryJson?.let { ok(request, it) } ?: ok(request, """{"error":{"code":"internal","message":"Synthetic failure"}}""", 500)
                    request.method == "GET" && path == "/teams/${a.id}/agent-runtimes" ->
                        ok(request, """{"runtimes":[{"id":"synthetic-cloud","provider":"codex","label":"Synthetic Cloud","status":"active","kind":"external"}]}""")
                    request.method == "GET" && path == "/teams/${a.id}/agent-runtimes/quota" -> ok(request, """{"quotas":[]}""")
                    request.method == "GET" && path == "/teams/${a.id}/favorites" -> ok(request, """{"entries":[],"revision":0}""")
                    request.method == "GET" && path == "/teams/${a.id}/connectors" -> ok(request, "{}")
                    request.method == "GET" && path == "/agent/devices" -> ok(request, """{"devices":[]}""")
                    request.method == "GET" && path == "/agent/channels/mentions" -> ok(request, """{"mentions":[]}""")
                    request.method == "GET" && path == "/agent/plans" -> ok(request, """{"plans":[],"hasMore":false}""")
                    request.method == "GET" && path == "/agent/plan-approval-policy" -> ok(request, "{}")
                    request.method == "GET" && path == "/agent/credential-options" -> ok(request, "{}")
                    request.method == "GET" && path == "/invitations" -> ok(request, """{"invitations":[]}""")
                    request.method == "GET" && path == "/auth/ai-consent" -> ok(request, """{"version":"2026-11-23","accepted":true}""")
                    request.method == "POST" && path == "/agent/channels" && inTeam ->
                        if (createFailures > 0) { createFailures--; ok(request, """{"error":{"code":"limit","message":"Chat limit reached."}}""", 429) }
                        else { made = true; ok(request, """{"sessionId":"group-1"}""") }
                    request.method == "POST" && path == "/agent/conversations/group-1/participants" && inTeam ->
                        if (inviteRefused) ok(request, """{"error":{"code":"forbidden","message":"Not allowed"}}""", 403)
                        else ok(request, """{"generalAccess":"none","participants":[]}""")
                    request.method == "POST" && path in setOf("/agent/conversations/group-1/agents") && inTeam -> ok(request, "{}")
                    else -> { unexpected += request; ok(request, "{}", 500) }
                }
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
            }
        }
        override fun after() {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (::agent.isInitialized) agent.disposeForConsent()
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, savedAuth)
                state(AiAccess, "state", false).value = savedAccess
                app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().apply {
                    clear()
                    savedPrefs.forEach { (key, value) ->
                        @Suppress("UNCHECKED_CAST")
                        when (value) {
                            is String -> putString(key, value)
                            is Boolean -> putBoolean(key, value)
                            is Int -> putInt(key, value)
                            is Long -> putLong(key, value)
                            is Float -> putFloat(key, value)
                            is Set<*> -> putStringSet(key, value as Set<String>)
                        }
                    }
                }.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
            assertTrue("Unexpected requests: ${unexpected.map { it.method + " " + it.url }}", unexpected.isEmpty())
        }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    private fun text(id: Int, vararg args: Any) = app.getString(id, *args)
    private fun reach(message: String, nodes: () -> SemanticsNodeInteractionCollection) {
        try { compose.waitUntil(8_000) { nodes().fetchSemanticsNodes().isNotEmpty() } } catch (e: Throwable) { throw AssertionError(message, e) }
    }
    private fun render() {
        compose.runOnIdle {
            agent = AgentStore(token, app); agent.acceptMemberships(listOf(a), a.id)
            auth.composerDrafts.onIdentity(NuphosUser.preview.id)
            val plans = PlansStore(token)
            val connectors = ConnectorsStore(ConnectorApi(token))
            compose.setContent {
                CompositionLocalProvider(LocalAgentStore provides agent, LocalAuthSession provides auth,
                    LocalPlansStore provides plans, LocalConnectorsStore provides connectors) {
                    NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") {
                        val nav = rememberNavController()
                        NavHost(nav, startDestination = "fixture-home") {
                            composable("fixture-home") {
                                HomeScreen(NuphosUser.preview, nav, showComposer = true,
                                    newChatComposer = { ai.nuphos.android.ui.agent.NewChatComposer(nav) })
                            }
                            composable("conversation/{id}?fresh={fresh}") { Text("Synthetic task destination") }
                            composable("channel/{id}") { Text("Opened ${it.arguments?.getString("id")}") }
                        }
                    }
                }
            }
        }
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
    }
    private fun select(route: String) { compose.onNodeWithTag("home-tab-$route").performClick(); compose.waitForIdle() }
    private fun openSheet() {
        select("chats")
        compose.waitUntil(8_000) { agent.botsList.isNotEmpty() }
        compose.onNodeWithTag("home-create").performClick()
        compose.onNodeWithText(text(R.string.chats_new_group_chat)).performClick()
        reach("New Group Chat did not open") { compose.onAllNodesWithTag("new-group-sheet") }
    }
    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(400) // Let the sheet's animation and the popup window draw before capturing pixels.
        val dark = if (InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") "-dark" else ""
        val file = File(app.getExternalFilesDir(null), "group-chat-$name$dark.png")
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        try { file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } } finally { bitmap.recycle() }
    }
    /** The sheet's own row, not the Bots list behind it. */
    private fun inSheet(value: String) = compose.onNode(hasText(value) and hasAnyAncestor(hasTestTag("new-group-sheet")))
    private fun allInSheet(value: String) = compose.onAllNodes(hasText(value) and hasAnyAncestor(hasTestTag("new-group-sheet")))
    /**
     * Picks a row, scrolled into view first: the keyboard leaves room for only a few.
     * Pick before typing a name: a row scrolled to while the keyboard is still opening is gone before the click (#6177).
     */
    private fun pick(value: String) {
        compose.onNodeWithTag("new-group-list").performScrollToNode(hasText(value))
        inSheet(value).performClick()
    }
    /** A field of the sheet's list, scrolled back into view: on a small screen the picks push it off. */
    private fun field(tag: String): SemanticsNodeInteraction {
        compose.onNodeWithTag("new-group-list").performScrollToNode(hasTestTag(tag))
        return compose.onNodeWithTag(tag)
    }
    private fun writePaths() = writes.map { "${it.first} ${it.second}" }

    @Test fun plusFollowsItsTab() {
        render()
        val newTask = text(R.string.home_toolbar_new_task)
        val newBot = text(R.string.home_toolbar_new_bot)
        val newGroup = text(R.string.chats_new_group_chat)
        compose.waitUntil(8_000) { agent.botsList.isNotEmpty() }

        // Tasks: "+" makes a Task at once, with no menu, and says so.
        select("agent")
        compose.onNodeWithTag("home-create").assertContentDescriptionEquals(newTask).performClick()
        reach("\"+\" on Tasks did not open New Task") { compose.onAllNodesWithTag("new-task-sheet") }
        compose.onAllNodesWithText(newBot).assertCountEquals(0)
        compose.onNodeWithTag("new-task-cancel").performClick()

        // Bots: New Bot and New Group Chat, no New Task.
        select("chats")
        compose.onNodeWithTag("home-create").assertContentDescriptionEquals(text(R.string.home_toolbar_create)).performClick()
        reach("\"+\" on Bots has no New Group Chat") { compose.onAllNodesWithText(newGroup) }
        compose.onNodeWithText(newBot).assertIsDisplayed()
        compose.onAllNodesWithText(newTask).assertCountEquals(0)
        shot("bots-menu")
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        compose.waitForIdle()

        // Inbox: all three.
        select("inbox")
        compose.onNodeWithTag("home-create").performClick()
        reach("\"+\" on Inbox has no New Task") { compose.onAllNodesWithText(newTask) }
        compose.onNodeWithText(newBot).assertIsDisplayed()
        compose.onNodeWithText(newGroup).assertIsDisplayed()
        assertEquals(emptyList<String>(), writePaths())
    }

    @Test fun noBotsAndNoChatsLeavesNewGroupChatOut() {
        botsJson = "[]"
        render()
        select("chats")
        compose.onNodeWithTag("home-create").performClick()
        reach("\"+\" on Bots has no New Bot") { compose.onAllNodesWithText(text(R.string.home_toolbar_new_bot)) }
        compose.onAllNodesWithText(text(R.string.chats_new_group_chat)).assertCountEquals(0)
    }

    @Test fun aGroupChatIsMadeWithThePeopleAndBotsPickedAndOpens() {
        render()
        openSheet()
        compose.onNodeWithTag("new-group-list").performScrollToNode(hasText("Lena Park"))
        inSheet("Lena Park").assertIsDisplayed()
        allInSheet(NuphosUser.preview.name).assertCountEquals(0) // The viewer is in it already.
        allInSheet("Ex Teammate").assertCountEquals(0)
        allInSheet("Shared Helper").assertCountEquals(0) // A teammate's Bot that is not public.
        shot("sheet-empty")
        pick("Atlas")
        pick("Lena Park")
        pick("Omar Diaz")
        pick("Omar Diaz") // Unpicked again.
        field("new-group-name").performTextInput("  Launch room ")
        // The search is pinned under the bar, as iOS's `.searchable` drawer, so it never scrolls away.
        compose.onNodeWithTag("new-group-search").performTextInput("omar")
        allInSheet("Lena Park").assertCountEquals(0)
        compose.onNodeWithTag("new-group-list").performScrollToNode(hasText("Omar Diaz"))
        inSheet("Omar Diaz").assertIsDisplayed()
        compose.onNodeWithTag("new-group-search").performTextClearance()
        field("new-group-name").performClick()
        shot("sheet-picked")
        compose.onNodeWithTag("new-group-create").assertIsDisplayed().performClick()

        reach("The new chat did not open") { compose.onAllNodesWithText("Opened group-1") }
        assertEquals(listOf("POST /agent/channels", "POST /agent/conversations/group-1/participants",
            "POST /agent/conversations/group-1/agents"), writePaths())
        assertEquals(JsonValue.obj("group" to JsonValue.Bool(true), "title" to JsonValue.Str("Launch room")), JsonValue.parse(writes[0].third))
        assertEquals(JsonValue.obj("userIds" to JsonValue.Arr(listOf(JsonValue.Str("u-lena"))), "grantComputerUse" to JsonValue.Bool(false)),
            JsonValue.parse(writes[1].third))
        assertEquals(JsonValue.obj("sessionId" to JsonValue.Str("bot-atlas")), JsonValue.parse(writes[2].third))
        compose.runOnIdle {
            assertTrue("The new chat is not listed", agent.channels.any { it.sessionId == "group-1" })
            assertNull(agent.channelSession("group-1")?.notice)
        }
    }

    @Test fun aTeammatesPublicBotIsListedWithItsOwnerAndJoinsTheChat() {
        directoryJson = DIRECTORY
        render()
        openSheet()
        reach("No teammate's Bot is listed") { allInSheet("Mira · Lena Park") }
        inSheet("Atlas").assertExists()
        // A private Bot is never offered, and the viewer's own are not listed twice.
        compose.onAllNodes(hasText("Secret", substring = true)).assertCountEquals(0)
        compose.onAllNodesWithTag("new-group-bot").assertCountEquals(3)
        shot("teammate-bots")
        // Found by its owner too, as on Desktop.
        compose.onNodeWithTag("new-group-search").performTextInput("lena")
        compose.onAllNodesWithTag("new-group-bot").assertCountEquals(1)
        compose.onNodeWithTag("new-group-search").performTextClearance()
        pick("Mira · Lena Park")
        shot("teammate-bot-picked")
        compose.onNodeWithTag("new-group-create").performClick()

        reach("The new chat did not open") { compose.onAllNodesWithText("Opened group-1") }
        // It joins as a Bot, not as a person.
        assertEquals(listOf("POST /agent/channels", "POST /agent/conversations/group-1/agents"), writePaths())
        assertEquals(JsonValue.obj("sessionId" to JsonValue.Str("bot-mira")), JsonValue.parse(writes[1].third))
    }

    /** A teammate's Bot brings its owner, who can read the chat (#8208): said while one is picked, and read out by TalkBack. */
    @Test fun pickingATeammatesBotSaysItsOwnerCanViewTheChat() {
        val note = "The Bot’s owner can view this chat."
        directoryJson = DIRECTORY
        render()
        openSheet()
        reach("No teammate's Bot is listed") { allInSheet("Mira · Lena Park") }
        pick("Atlas")
        pick("Lena Park")
        allInSheet(note).assertCountEquals(0) // Your own Bot and a person bring nobody else.
        // TalkBack reads out text put into a live region it already had, so the region is there, with a size, before the pick.
        val region = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite) and
            hasAnyAncestor(hasTestTag("new-group-sheet"))
        val before = compose.onAllNodes(region).fetchSemanticsNodes().singleOrNull()

        pick("Mira · Lena Park")
        inSheet(note).assertIsDisplayed().assert(region)
        assertEquals("The note is not in the region TalkBack had", before?.id, inSheet(note).fetchSemanticsNode().id)
        assertTrue("The empty region had no height", before!!.size.height > 0)
        shot("owner-note")
        // Outside the list: neither a search that leaves the Bot out nor scrolling hides it.
        compose.onNodeWithTag("new-group-search").performTextInput("omar")
        allInSheet("Mira · Lena Park").assertCountEquals(0)
        inSheet(note).assertIsDisplayed()
        compose.onNodeWithTag("new-group-search").performTextClearance()

        pick("Mira · Lena Park") // Unpicked again.
        allInSheet(note).assertCountEquals(0)
        assertEquals(emptyList<String>(), writePaths())
    }

    @Test fun anUnreadableDirectoryStillOffersYourOwnBots() {
        directoryJson = null
        render()
        openSheet()
        reach("The team is not listed") { allInSheet("Lena Park") }
        compose.onAllNodesWithTag("new-group-bot").assertCountEquals(2)
        pick("Atlas")
        compose.onNodeWithTag("new-group-create").performClick()
        reach("The new chat did not open") { compose.onAllNodesWithText("Opened group-1") }
        assertEquals(JsonValue.obj("sessionId" to JsonValue.Str("bot-atlas")), JsonValue.parse(writes.last().third))
    }

    @Test fun aFailedCreateKeepsTheNameAndPicksForAnotherTry() {
        createFailures = 1
        render()
        openSheet()
        pick("Lena Park")
        field("new-group-name").performTextInput("Launch room")
        compose.onNodeWithTag("new-group-create").performClick()
        reach("No failure was shown") { compose.onAllNodesWithText(text(R.string.chats_new_group_failed_title)) }
        compose.onNodeWithText("Chat limit reached", substring = true).assertIsDisplayed()
        shot("failed")
        compose.onNodeWithText(text(R.string.chat_ok)).performClick()
        // Compare the plain text, and wait for it. A failed CI run showed "Launch room" in the field's dump while
        // the whole-AnnotatedString match failed, so the check does not depend on the field's spans or timing.
        val keptName = SemanticsMatcher("name is Launch room") { it.config.getOrElseNullable(SemanticsProperties.EditableText) { null }?.text == "Launch room" }
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag("new-group-name") and keptName).fetchSemanticsNodes().isNotEmpty() }
        inSheet("Lena Park").assertExists()
        assertEquals(listOf("POST /agent/channels"), writePaths())

        compose.onNodeWithTag("new-group-create").performClick()
        reach("The retry did not open the chat") { compose.onAllNodesWithText("Opened group-1") }
        assertEquals("u-lena", JsonValue.parse(writes.last().third)?.get("userIds")?.let { (it as JsonValue.Arr).value.single().stringValue })
    }

    @Test fun someoneNotAddedStillOpensTheChatAndSaysSo() {
        inviteRefused = true
        render()
        openSheet()
        pick("Lena Park")
        pick("Atlas")
        compose.onNodeWithTag("new-group-create").performClick()
        reach("The chat did not open") { compose.onAllNodesWithText("Opened group-1") }
        // The Bot is still added after the people could not be.
        assertEquals("POST /agent/conversations/group-1/agents", writePaths().last())
        compose.runOnIdle { assertEquals(text(R.string.chats_new_group_partial), agent.channelSession("group-1")?.notice) }
    }

    @Test fun aNameStopsAt200Characters() {
        render()
        openSheet()
        compose.onNodeWithTag("new-group-name").performTextInput("n".repeat(230))
        compose.onNodeWithTag("new-group-name").assert(SemanticsMatcher.expectValue(SemanticsProperties.EditableText,
            androidx.compose.ui.text.AnnotatedString("n".repeat(200))))
    }

    @Test fun aloneInTheTeamSaysWhoCanBeAddedLater() {
        botsJson = """[{"sessionId":"bot-shared","teamId":"507f1f77bcf86cd799439021","title":"Shared Helper","avatar":"05-rembrandt","agentRuntime":"codex","isOwner":false,"lastActiveAt":"2026-01-01T00:00:00Z"}]"""
        membersJson = """[{"id":"${NuphosUser.preview.id}","name":"${NuphosUser.preview.name}","email":"${NuphosUser.preview.email}"}]"""
        render()
        openSheet()
        reach("No empty state") { compose.onAllNodesWithTag("new-group-alone") }
        compose.onNodeWithText(text(R.string.chats_new_group_alone_title)).assertIsDisplayed()
        compose.onNodeWithText(text(R.string.chats_new_group_alone_body, a.name)).assertIsDisplayed()
        shot("alone")
        compose.onNodeWithTag("new-group-create").performClick()
        reach("A chat with only the viewer did not open") { compose.onAllNodesWithText("Opened group-1") }
        assertEquals(listOf("POST /agent/channels"), writePaths())
        assertEquals(JsonValue.obj("group" to JsonValue.Bool(true)), JsonValue.parse(writes.single().third))
    }

    private companion object {
        const val BOTS = """[
            {"sessionId":"bot-atlas","teamId":"507f1f77bcf86cd799439021","title":"Atlas","avatar":"05-rembrandt","agentRuntime":"codex","isOwner":true,"lastActiveAt":"2026-01-02T00:00:00Z"},
            {"sessionId":"bot-orbit","teamId":"507f1f77bcf86cd799439021","title":"Orbit","avatar":"05-rembrandt","agentRuntime":"claude","isOwner":true,"lastActiveAt":"2026-01-01T00:00:00Z"},
            {"sessionId":"bot-shared","teamId":"507f1f77bcf86cd799439021","title":"Shared Helper","avatar":"05-rembrandt","agentRuntime":"codex","isOwner":false,"lastActiveAt":"2025-12-31T00:00:00Z"}
        ]"""
        val DIRECTORY = """{"members":[
            {"id":"${NuphosUser.preview.id}","name":"${NuphosUser.preview.name}","email":"${NuphosUser.preview.email}","avatarURL":"","bots":[
                {"sessionId":"bot-atlas","name":"Atlas","avatar":"05-rembrandt","public":true}]},
            {"id":"u-lena","name":"Lena Park","email":"lena@example.com","avatarURL":"","bots":[
                {"sessionId":"bot-mira","name":"Mira","avatar":"07-ada","public":true},
                {"sessionId":"bot-secret","name":"Secret","avatar":"09-frida","public":false}]},
            {"id":"u-omar","name":"Omar Diaz","email":"omar@example.com","avatarURL":"","bots":[]}
        ]}"""
        val MEMBERS = """[
            {"id":"${NuphosUser.preview.id}","name":"${NuphosUser.preview.name}","email":"${NuphosUser.preview.email}"},
            {"id":"u-lena","name":"Lena Park","email":"lena@example.com"},
            {"id":"u-omar","name":"Omar Diaz","email":"omar@example.com"},
            {"id":"u-gone","name":"Ex Teammate","email":"ex@example.com","removedAt":"2026-01-01T00:00:00Z"}
        ]"""
    }
}
