package ai.nuphos.android

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Inbox's question page and its Snoozed section, laid out with iOS `InboxQuestionView.swift` and `InboxPage.swift`'s
 * numbers on iPhone: 20 at the sides, the source row, the 22 title 10 under it, the body 18 under that, a one-tap
 * question's answers pinned at the bottom (12 above them, 16 under) and a form's footer likewise.
 * Synthetic questions only; no account, network or preference. `-e darkTheme true` runs the dark theme.
 */
@RunWith(AndroidJUnit4::class)
class InboxDetailParityFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"

    private class Source(val asked: List<AgentConversation>) : ChannelSession.Transport {
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString("""{"kind":"channel","messages":[]}""")
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String): TransferDownloadGroup = error("No files in this fixture")
        override suspend fun upload(attachments: List<ai.nuphos.android.model.ComposerAttachment>): String = error("Not posting in this fixture")
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) = error("Not posting in this fixture")
        override suspend fun pending() = asked
    }

    private fun yesNo(id: String, text: String, at: String, body: String? = null) =
        InputRequest(id, "preference", text, listOf("Yes", "No"), at, body)

    private val asked = listOf(
        AgentConversation(sessionId = "docs", title = "Docs deploy", isOwner = true, parentSessionId = "bot-1",
            inputRequests = listOf(InputRequest("q-region", "preference", "Which region should the docs site deploy to?",
                listOf("us-east", "eu-west"), "2026-12-04T09:00:00Z",
                "The docs site is ready to ship.\n\n- Staging passed every check\n- The CDN cache is warm\n\nPick the region for the first rollout."))),
        AgentConversation(sessionId = "bot-1", title = "Release Lead", isOwner = true, avatar = "05"),
        AgentConversation(sessionId = "task-1", title = "Rotate staging certificates", isOwner = true, agentRuntime = "codex",
            inputRequests = listOf(yesNo("q-cert", "Rotate the staging certificate tonight?", "2026-12-04T09:05:00Z"))),
        AgentConversation(sessionId = "plan", title = "Plan the quarterly offsite", isOwner = true, agentRuntime = "codex",
            inputRequests = listOf(InputRequest("q-plan", "preference", "Plan the quarterly offsite", askedAt = "2026-12-04T09:06:00Z",
                questions = listOf(
                    DecisionQuestion("Which days work?", listOf("Mon", "Tue", "Wed"), multiSelect = true),
                    DecisionQuestion("Which venue?", listOf("Office", "Offsite")),
                )))),
    )

    private fun show(questions: List<AgentConversation> = asked, chrome: PaddingValues = PaddingValues(0.dp)) {
        val inbox = OpenQuestions(Source(questions))
        runBlocking { inbox.refresh() }
        val store = ai.nuphos.android.session.AgentStore("synthetic-no-credentials", inst.targetContext)
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalNuphosChromeInsets provides chrome) {
                    InboxPage(inbox, rememberNavController(), allowed = { true })
                }
            }
        }
        compose.waitForIdle()
    }

    private fun px(value: Dp) = with(compose.density) { value.toPx() }
    private fun SemanticsNodeInteraction.bounds(): Rect = fetchSemanticsNode().boundsInRoot
    private fun SemanticsNodeInteraction.layout(): TextLayoutResult {
        val results = mutableListOf<TextLayoutResult>()
        fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!.invoke(results)
        return results.single()
    }
    private fun SemanticsNodeInteraction.style(): TextStyle = layout().layoutInput.style
    private fun tag(name: String) = compose.onNodeWithTag(name, useUnmergedTree = true)
    private fun all(name: String) = compose.onAllNodesWithTag(name, useUnmergedTree = true).fetchSemanticsNodes().map { it.boundsInRoot }

    @Test fun aOneTapQuestionIsLaidOutAsOnIos() {
        show()
        compose.onNodeWithText("Which region should the docs site deploy to?", substring = true).performClick()
        val page = compose.onNodeWithTag("inbox-detail").bounds()

        // The bar: back at the leading edge, the arrow that opens the conversation at the other; 44 high.
        assertTrue("A 44 high bar", tag("inbox-back").bounds().height >= px(44.dp) - 1f)
        assertTrue(tag("inbox-open").bounds().right <= page.right + 1f)

        // 20 at the sides; the title 10 under the source row, the body 18 under the title.
        val from = tag("bot-question-from").bounds()
        assertEquals("20 from the leading edge", px(20.dp), from.left - page.left, 1f)
        val title = tag("bot-question-title")
        assertEquals("10 under the source", px(10.dp), title.bounds().top - from.bottom, 2f)
        assertEquals(22.sp, title.style().fontSize)
        assertEquals(FontWeight.SemiBold, title.style().fontWeight)
        assertEquals((-0.2).sp, title.style().letterSpacing)
        assertEquals(px(20.dp), title.bounds().left - page.left, 1f)
        val body = tag("bot-question-body").bounds()
        assertEquals("18 under the title", px(18.dp), body.top - title.bounds().bottom, 2f)
        assertTrue("The whole body, not cut", all("bot-question-more").isEmpty())

        // The answers rest on the canvas at the bottom: 20 in from the side, 16 above the screen's edge, pills 44 high, 8 apart.
        val options = all("bot-question-option")
        assertEquals(2, options.size)
        assertEquals(px(20.dp), options[0].left - page.left, 1f)
        assertTrue("44 high", options[0].height >= px(44.dp) - 1f)
        assertEquals("8 between pills", px(8.dp), options[1].left - options[0].right, 1f)
        val dismiss = tag("bot-question-dismiss").bounds()
        assertEquals("16 above the edge", px(16.dp), page.bottom - dismiss.bottom, 2f)
        assertTrue("The body ends above the answers", body.bottom < options[0].top)
        capture("detail-instant")

        // Dismiss opens its reason 10 under the row, 4 wider than the margins, and fills its pill.
        tag("bot-question-dismiss").performClick()
        compose.waitForIdle()
        val reason = tag("bot-question-dismiss-reason").bounds()
        val field = all("bot-question-dismiss-send").single()
        assertTrue("A 44 circle", kotlin.math.abs(field.width - px(44.dp)) <= 1f)
        assertTrue("The reason is a field", reason.height > 0)
        capture("detail-dismiss")
    }

    @Test fun theQuestionRestsBetweenTheStatusBarAndHomesTabBar() {
        // Home as it shows a question: no top bar, so the status bar's height on top, and its floating tab bar below.
        val bars = PaddingValues(top = 24.dp, bottom = 84.dp)
        show(chrome = bars)
        val root = compose.onRoot().fetchSemanticsNode().boundsInRoot
        val top = px(bars.calculateTopPadding())
        val bottom = root.bottom - px(bars.calculateBottomPadding())

        compose.onNodeWithText("Which region should the docs site deploy to?", substring = true).performClick()
        assertTrue("Back starts at ${tag("inbox-back").bounds().top}px, under the status bar that ends at ${top}px",
            tag("inbox-back").bounds().top >= top - 0.5f)
        assertTrue("Open starts under the status bar", tag("inbox-open").bounds().top >= top - 0.5f)
        all("bot-question-option").forEach { assertTrue("An answer ends at ${it.bottom}px, under the tab bar at ${bottom}px", it.bottom <= bottom + 0.5f) }
        assertEquals("16 above the tab bar", px(16.dp), bottom - tag("bot-question-dismiss").bounds().bottom, 2f)
        capture("detail-instant-bars")

        tag("inbox-back").performClick()
        compose.onNode(hasTestTag("inbox-question-text") and hasText("Plan the quarterly offsite", substring = true), useUnmergedTree = true).performClick()
        assertEquals("The form's footer 16 above the tab bar", px(16.dp), bottom - compose.onNodeWithTag("bot-question-send").bounds().bottom, 2f)
        capture("detail-form-bars")
    }

    @Test fun aLongTitleWrapsInFull() {
        // As long as the server lets a question be: 64 wide.
        val text = "Delete the idle staging cluster that nobody has used in a month?"
        show(listOf(AgentConversation(sessionId = "ops", title = "Staging cleanup", isOwner = true,
            inputRequests = listOf(InputRequest("q-long", "approval", text, listOf("Delete", "Keep"), "2026-12-04T09:10:00Z",
                "It has been idle for thirty days.")))))
        compose.onNode(hasTestTag("inbox-question-text") and hasText(text, substring = true), useUnmergedTree = true).performClick()

        // The whole question over several lines, spaced by 3 (28 a line), with no tap to open it; the body still 18 under it.
        val title = tag("bot-question-title")
        val wrapped = title.layout()
        assertEquals(text, wrapped.layoutInput.text.text)
        assertTrue("Wraps onto more than one line", wrapped.lineCount > 1)
        assertFalse("Shows the whole question", wrapped.hasVisualOverflow)
        assertFalse("No ellipsis on its last line", wrapped.isLineEllipsized(wrapped.lineCount - 1))
        assertEquals(28.sp, title.style().lineHeight)
        assertFalse("No tap to open it", title.fetchSemanticsNode().config.contains(SemanticsActions.OnClick))
        val body = tag("bot-question-body").bounds()
        assertEquals("18 under the title", px(18.dp), body.top - title.bounds().bottom, 2f)
        capture("detail-long-title")
    }

    @Test fun aFormScrollsAndItsFooterStaysAtTheBottom() {
        show()
        compose.onNode(hasTestTag("inbox-question-text") and hasText("Plan the quarterly offsite", substring = true), useUnmergedTree = true).performClick()
        val page = compose.onNodeWithTag("inbox-detail").bounds()
        val send = compose.onNodeWithTag("bot-question-send")
        assertEquals("Answer 2 more", send.fetchSemanticsNode().config[SemanticsProperties.Text].joinToString("") { it.text })
        assertEquals("16 above the edge", px(16.dp), page.bottom - send.bounds().bottom, 2f)
        assertEquals("20 from the trailing edge", px(20.dp), page.right - send.bounds().right, 1f)
        assertTrue("44 high", send.bounds().height >= px(44.dp) - 1f)
        val markers = all("bot-question-marker")
        assertEquals(2, markers.size)
        capture("detail-form")
    }

    @Test fun theSnoozedSectionIsAGroupedCard() {
        val later = java.time.Instant.now().plus(java.time.Duration.ofDays(1)).toString()
        show(asked + AgentConversation(sessionId = "task-2", title = "Archive old logs", isOwner = true, agentRuntime = "codex",
            inputRequests = listOf(yesNo("q-later", "Archive logs older than 90 days?", "2026-12-04T09:10:00Z").copy(snoozedUntil = later))))
        compose.onNodeWithTag("inbox-list").performScrollToNode(hasTestTag("inbox-snoozed"))
        val page = compose.onNodeWithTag("inbox").bounds()
        val header = compose.onNodeWithText(inst.targetContext.getString(R.string.shell_inbox_snoozed))
        assertEquals(13.sp, header.style().fontSize)
        assertEquals(FontWeight.SemiBold, header.style().fontWeight)
        assertEquals("The header's face lines with a group's, 20 in", px(20.dp), header.bounds().left - page.left, 1f)
        val row = tag("inbox-snoozed-question")
        assertEquals(15.sp, row.style().fontSize)
        assertEquals("14 inside a card 16 from the edge", px(30.dp), row.bounds().left - page.left, 1f)
        val unsnooze = tag("inbox-unsnooze")
        assertEquals(13.sp, unsnooze.style().fontSize)
        assertEquals(FontWeight.SemiBold, unsnooze.style().fontWeight)
        assertTrue("44 high", unsnooze.bounds().height >= px(44.dp) - 1f)
        assertEquals("14 inside the card", px(30.dp), page.right - unsnooze.bounds().right, 1f)
        capture("snoozed")
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val dir = inst.targetContext.getExternalFilesDir(null)!!.apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        try { File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) } }
        finally { bitmap.recycle() }
    }
}
