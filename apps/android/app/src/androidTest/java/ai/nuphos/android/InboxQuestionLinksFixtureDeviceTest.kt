package ai.nuphos.android

import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.session.ConversationLink
import ai.nuphos.android.ui.*
import ai.nuphos.android.ui.chat.TaskSummarySheet
import ai.nuphos.android.ui.chat.ToolCardView
import ai.nuphos.android.ui.chats.EntitySheet
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import android.view.accessibility.AccessibilityEvent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * A link in an Inbox question's body goes through the app's link handler, as a link in a chat message does:
 * a Nuphos conversation opens in the app, and a link no installed app can open says so. A question opened from
 * a chat's object card or a Task's summary, and a Markdown page, hand their links to the chat's handler too.
 * Synthetic data only.
 */
@RunWith(AndroidJUnit4::class)
class InboxQuestionLinksFixtureDeviceTest {
    private val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val token = "inbox-question-links-fixture-no-credentials"
    private val team = "0123456789abcdef0123abcd"
    private val chat = "0123456789abcdef0123abce"
    private val app get() = inst.targetContext.applicationContext as NuphosApplication
    private var savedAccess: Any? = null
    private lateinit var store: AgentStore
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>
    private val network = object : ExternalResource() {
        override fun before() {
            inst.runOnMainSync { savedAccess = state(AiAccess, "state", false).value; AiAccess.activate(token); app.conversationLinks.clear() }
            // Only the open questions, what a link names and an answer are served; any other request gets an error
            // rather than reaching a network.
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                val asked = request.url.encodedPath.endsWith("/agent/conversations") && request.url.queryParameter("pendingDecision") == "true"
                val path = request.url.encodedPath
                if (path.endsWith("/answer")) {
                    answered += path
                    sentBodies += okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
                }
                val reply = when {
                    asked -> listing
                    path.endsWith("/entity-refs/resolve") -> resolved
                    path.endsWith("/answer") -> "{}".takeUnless { refuses }
                    else -> null
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (reply != null) 200 else 500)
                    .message("fixture").body((reply ?: "{}").toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
            }
        }
        override fun after() {
            inst.runOnMainSync {
                app.conversationLinks.clear()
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

    private val link = ConversationLink(team, chat).url
    private val body = "The release notes are drafted in [the docs chat]($link). Questions: [call the desk](x-nuphos-unhandled:+1-555-0100)."
    private val pending = """{"conversations":[{"sessionId":"notes","teamId":"$team","title":"Release notes","messageCount":2,
        "createdAt":"2026-12-04T08:00:00Z","lastActiveAt":"2026-12-04T09:00:00Z","isOwner":true,"readOnly":false,
        "inputRequests":[{"id":"q-links","category":"preference","question":"Publish the release notes?","options":["Publish","Wait"],
        "askedAt":"2026-12-04T09:00:00Z","body":"$body","status":"open"}]}],"parents":[],"hasMore":false}"""
    private var listing = pending
    private var resolved = """{"refs":[]}"""
    private val answered = CopyOnWriteArrayList<String>()
    private val sentBodies = CopyOnWriteArrayList<String>()
    private var refuses = false
    private var dark by mutableStateOf(false)

    @Test fun aDecisionLinkOpensThatCardAndReturnsToTheQuestion() {
        openLinkedCards(accessible = true)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-question").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("bot-question-heading").assertTextEquals("Publish the release notes?")
        shot("inbox-decision-link-sheet")
        dark = true
        shot("inbox-decision-link-sheet-dark")
        compose.onNodeWithTag("entity.sheet.done").performClick()
        compose.onNodeWithTag("decision-sheet").assertIsDisplayed()
        compose.onNodeWithTag("decision-title").assertTextEquals("Which day should it go out?").assertIsDisplayed()
        assertEquals("Nothing is handed to the system", emptyList<String>(), leftTheApp.toList())
    }

    @Test fun aCardOpenedByALinkSendsItsAnswer() {
        openLinkedCards(accessible = true)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-question").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Publish").performClick()
        runCatching { compose.waitUntil(5_000) { answered.isNotEmpty() } }
        assertEquals(1, answered.size)
        assertTrue(answered.single(), answered.single().endsWith("/conversations/notes/decisions/q-links/answer"))
        assertTrue(sentBodies.single(), sentBodies.single().contains("\"answeredIn\":\"inbox\""))
        compose.onNodeWithContentDescription("Close question").performClick()
        compose.onNodeWithText("Which day should it go out?").assertIsDisplayed()
        compose.onAllNodesWithText("Publish the release notes?").assertCountEquals(0)
    }

    @Test fun aRefusedAnswerFromALinkedCardSaysSoInTheInbox() {
        refuses = true
        openLinkedCards(accessible = true)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-question").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Publish").performClick()
        compose.onNodeWithContentDescription("Close question").performClick()
        val failed = inst.targetContext.getString(R.string.chats_question_send_failed, "").trim()
        compose.waitUntil(5_000) { compose.onAllNodesWithText(failed, substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Publish the release notes?").assertIsDisplayed()
    }

    @Test fun aLinkToAHiddenCardShowsNothingOfIt() {
        openLinkedCards(accessible = false)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("entity.sheet.done").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("Publish the release notes?").assertCountEquals(0)
        compose.onAllNodesWithTag("entity.openTask").assertCountEquals(0)
        shot("inbox-decision-link-unavailable")
        dark = true
        shot("inbox-decision-link-unavailable-dark")
        compose.onNodeWithTag("entity.sheet.done").performClick()
        compose.onNodeWithTag("decision-title").assertTextEquals("Which day should it go out?").assertIsDisplayed()
    }

    /** Opens a question whose body links to the card q-links, listed only when the viewer may see it, and taps the link. */
    private fun openLinkedCards(accessible: Boolean) {
        val second = """{"sessionId":"schedule","teamId":"$team","title":"Release date","messageCount":2,
            "createdAt":"2026-12-04T08:00:00Z","lastActiveAt":"2026-12-04T09:00:00Z","isOwner":true,"readOnly":false,
            "inputRequests":[{"id":"q-day","category":"preference","question":"Which day should it go out?","options":["Monday","Friday"],
            "askedAt":"2026-12-04T09:00:00Z","body":"Decide [the release notes](nuphos://decision/q-links) first.","status":"open"}]}"""
        val first = if (accessible) pending.substringAfter('[').substringBefore("],\"parents\"") + "," else ""
        listing = """{"conversations":[$first$second],"parents":[],"hasMore":false}"""
        resolved = if (!accessible) """{"refs":[{"kind":"decision","id":"q-links","accessible":false}]}"""
        else """{"refs":[{"kind":"decision","id":"q-links","accessible":true,"title":"Publish the release notes?","status":"pending",
            "target":{"sessionId":"notes"}}]}"""
        signIn()
        val inbox = OpenQuestions(OpenQuestions.Api(token, team))
        runBlocking { inbox.refresh() }
        val signedIn = auth!!
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides signedIn, LocalUriHandler provides system) {
                    InboxPage(inbox, rememberNavController(), allowed = { true })
                }
            }
        }
        compose.onNodeWithText("Which day should it go out?").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("the release notes", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithText("Background").performScrollTo().performClick()
        tap("the release notes", inSheet = true)
    }

    /** What the chat's handler and the system's were each given. */
    private val handled = CopyOnWriteArrayList<String>()
    private val leftTheApp = CopyOnWriteArrayList<String>()
    private val system = object : UriHandler { override fun openUri(uri: String) { leftTheApp += uri } }

    @Test fun aConversationLinkInTheBodyOpensInTheApp() {
        open(dark = false, shot = "inbox-question-links-light")
        tap("the docs chat", inSheet = true)
        // Fails with the URL it expected, not a timeout, when the link left the app instead.
        runCatching { compose.waitUntil(5_000) { app.conversationLinks.value.value != null } }
        assertEquals("The conversation opens in the app", link, app.conversationLinks.value.value?.destination?.url)
    }

    @Test fun aLinkNoAppCanOpenSaysSo() {
        open(dark = true, shot = "inbox-question-links-dark")
        val message = inst.targetContext.getString(R.string.chat_link_unopenable)
        // Throws TimeoutException, failing the test, when no Toast with the message is announced.
        inst.uiAutomation.executeAndWaitForEvent(
            { tap("call the desk", inSheet = true) },
            { it.eventType == AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED && it.text.any { text -> text.toString() == message } },
            5_000,
        )
        assertNull("No conversation opens", app.conversationLinks.value.value)
    }

    @Test fun aQuestionOpenedFromAChatCardHandsItsLinksToTheChat() {
        signIn()
        show { EntitySheet(ResolvedEntity(EntityRef(EntityRef.Kind.decision, "q-links"), accessible = true, status = "pending", sessionId = "notes"),
            token, team, onOpenTask = {}, onLink = { handled += it }, onDismiss = {}) }
        awaitBody()
        tap("the docs chat")
        assertLinkStayedInTheChat()
    }

    @Test fun aQuestionOpenedFromATaskSummaryHandsItsLinksToTheChat() {
        signIn()
        val session = ChatSession(token, team, sessionId = "notes", title = "Release notes")
        show { TaskSummarySheet(session, token, emptyList(), allowed = { true }, onOpen = {}, onDismiss = {}, onLink = { handled += it }) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Publish the release notes?").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Publish the release notes?").performClick()
        awaitBody()
        tap("the docs chat")
        assertLinkStayedInTheChat()
    }

    @Test fun aTaskSummaryListsItsOwnCardForAScreenAnotherTaskAskedForFirst() {
        fun ask(task: String, hour: Int, more: String = "") = """{"sessionId":"$task","teamId":"$team","title":"Check the $task","messageCount":2,
            "createdAt":"2026-12-04T07:00:00Z","lastActiveAt":"2026-12-04T09:00:00Z","isOwner":true,"readOnly":false,
            "inputRequests":[{"id":"q-$task","category":"computer","question":"Sign in to the example $task","askedAt":"2026-12-04T0$hour:00:00Z",
            "desktop":{"deviceId":"mac","display":1,"title":"Northwind Mac"},"status":"open"$more}]}"""
        listing = """{"conversations":[${ask("mail", 8)},${ask("calendar", 9)},
            ${ask("files", 9, more = ""","snoozedUntil":"2099-01-01T00:00:00Z"""")}],"parents":[],"hasMore":false}"""
        signIn()
        val files = AgentConversation(sessionId = "files", title = "Check the files", isOwner = true, parentSessionId = "calendar")
        val session = ChatSession(token, team, sessionId = "calendar", title = "Check the calendar")
        show { TaskSummarySheet(session, token, listOf(files), allowed = { true }, onOpen = {}, onDismiss = {}, onLink = {}) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Sign in to the example calendar").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Sign in to the example mail").assertDoesNotExist()
        compose.onNodeWithText("Sign in to the example files").assertDoesNotExist()
    }

    @Test fun aMarkdownPageHandsItsLinksToTheChat() {
        val card = ToolCard.Artifact("notes-page", "Release notes", "markdown", "# Release notes\n\nDrafted in [the docs chat]($link).")
        show { ToolCardView(card, onLink = { handled += it }) }
        compose.onNodeWithText("Release notes").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("the docs chat", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        tap("the docs chat")
        assertLinkStayedInTheChat()
    }

    /** Fails with what the chat's handler was given, not a timeout, when the link went to the system instead. */
    private fun assertLinkStayedInTheChat() {
        runCatching { compose.waitUntil(5_000) { handled.isNotEmpty() || leftTheApp.isNotEmpty() } }
        assertEquals("The chat's link handler opens the link", listOf(link), handled.toList())
        assertEquals("Nothing is handed to the system", emptyList<String>(), leftTheApp.toList())
    }

    private fun awaitBody() {
        compose.waitUntil(10_000) { compose.onAllNodesWithText("the docs chat", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    /** Shows [content] where a tap on a link the screen does not handle is recorded rather than opened. */
    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        val signedIn = auth
        compose.setContent { NuphosTheme(darkTheme = false) {
            if (signedIn == null) CompositionLocalProvider(LocalUriHandler provides system) { content() }
            else CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides signedIn, LocalUriHandler provides system) { content() }
        } }
    }

    private var auth: AuthSession? = null
    /** Signs in as the fixture token with the fixture team selected, as the screens under test expect. */
    private fun signIn() = inst.runOnMainSync {
        AiAccess.grant(token)
        store = AgentStore(token, inst.targetContext)
        state(store, "selectedTeam").value = Team(team, "Fixture")
        auth = AuthSession(app, app.tokenStore).also { AuthSession::class.java.getDeclaredField("token").also { f -> f.isAccessible = true }.set(it, token) }
    }

    /** Taps the first character of [literal] in the question body. */
    private fun tap(literal: String, inSheet: Boolean = false) {
        val match = hasText(literal, substring = true)
        val node = if (inSheet) {
            compose.onNode(match and (hasTestTag("bot-question-body") or hasAnyAncestor(hasTestTag("bot-question-body"))), useUnmergedTree = true).performScrollTo()
        } else compose.onAllNodes(match, useUnmergedTree = true).onFirst()
        val layouts = mutableListOf<TextLayoutResult>()
        node.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val text = layouts.single().layoutInput.text.text
        val glyph = layouts.single().getBoundingBox(text.indexOf(literal).also { assertTrue("$literal not in $text", it >= 0) })
        node.performTouchInput { click(Offset(glyph.center.x, glyph.center.y)) }
        compose.waitForIdle()
    }

    /** Opens the fixture question in the Inbox and keeps a screenshot named [shot]. */
    private fun open(dark: Boolean, shot: String) {
        val request = InputRequest("q-links", "preference", "Publish the release notes?", listOf("Publish", "Wait"), "2026-12-04T09:00:00Z", body)
        val inbox = OpenQuestions(Source(listOf(AgentConversation(sessionId = "notes", title = "Release notes", isOwner = true,
            inputRequests = listOf(request)))))
        runBlocking { inbox.refresh() }
        signIn()
        val signedIn = auth!!
        compose.setContent {
            NuphosTheme(darkTheme = dark) { CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides signedIn) {
                InboxPage(inbox, rememberNavController(), allowed = { true })
            } }
        }
        compose.onNodeWithText(request.question).performClick()
        compose.onNodeWithText("Background").performScrollTo().performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("the docs chat", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        this.shot(shot)
    }

    /** Uploaded with the device test report, as review evidence. */
    private fun shot(name: String) {
        compose.waitForIdle()
        // Idle is not yet drawn: a slow emulator can still show the previous frame.
        Thread.sleep(1_500)
        val dir = File(inst.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        inst.uiAutomation.takeScreenshot()?.let { bitmap ->
            File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
            bitmap.recycle()
        }
    }
}
