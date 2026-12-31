package ai.nuphos.android

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ComputerDesktop
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.inbox.InboxNoTeam
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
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
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Inbox list and its empty pages, laid out with iOS `InboxPage.swift`'s numbers: one card per Bot or
 * Task, one line per question, the header's face and name, the Snoozed section's inset, and `PageEmptyState` /
 * `SetupEmptyState`.
 * Synthetic questions only; no account, network or preference. `-e darkTheme true` runs the dark theme.
 */
@RunWith(AndroidJUnit4::class)
class InboxListParityFixtureDeviceTest {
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

    private fun question(id: String, text: String, at: String) =
        InputRequest(id, "preference", text, listOf("Yes", "No"), at)

    /** A Bot that asked twice through two Tasks, and a Task of its own that asked once, last: its group leads. */
    private val asked = listOf(
        AgentConversation(sessionId = "docs", title = "Docs deploy", isOwner = true, parentSessionId = "bot-1",
            inputRequests = listOf(question("q-region", "Which region should the docs site deploy to?", "2026-11-17T09:00:00Z"))),
        AgentConversation(sessionId = "notes", title = "Release notes", isOwner = true, parentSessionId = "bot-1",
            inputRequests = listOf(question("q-notes", "Publish the 4.2 release notes now?", "2026-11-17T09:02:00Z"))),
        AgentConversation(sessionId = "bot-1", title = "Release Lead", isOwner = true, avatar = "05"),
        AgentConversation(sessionId = "task-1", title = "Rotate staging certificates", isOwner = true, agentRuntime = "codex",
            inputRequests = listOf(question("q-cert", "Rotate the staging certificate tonight?", "2026-11-17T09:05:00Z"))),
    )

    private fun show(questions: List<AgentConversation>): OpenQuestions {
        val inbox = OpenQuestions(Source(questions))
        runBlocking { inbox.refresh() }
        val store = ai.nuphos.android.session.AgentStore("synthetic-no-credentials", inst.targetContext)
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store) {
                    InboxPage(inbox, rememberNavController(), allowed = { true })
                }
            }
        }
        compose.waitForIdle()
        return inbox
    }

    private fun px(value: Dp) = with(compose.density) { value.toPx() }
    private fun SemanticsNodeInteraction.bounds(): Rect = fetchSemanticsNode().boundsInRoot
    private fun SemanticsNodeInteraction.style(): TextStyle {
        val results = mutableListOf<TextLayoutResult>()
        fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!.invoke(results)
        return results.single().layoutInput.style
    }
    private fun all(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().map { it.boundsInRoot }
    /** iOS `Theme.surface`, `Theme.canvas` as Android draws it, `Theme.heading`, `Theme.body` and `Theme.muted`. */
    private val surface get() = if (dark) Color(0xFF1A1917) else Color(0xFFFCFBF9)
    private val canvas get() = if (dark) Color(0xFF141312) else Color(0xFFF5F4F2)
    private val body get() = if (dark) Color(0xFFB8B4AD) else Color(0xFF5C5852)
    private val muted get() = if (dark) Color(0xFFA09C95) else Color(0xFF69645D)

    @Test fun eachSourceHasRowsWithOptionalMetadata() {
        show(asked)
        val page = compose.onNodeWithTag("inbox").bounds()
        val headers = all("inbox-source")
        val rows = all("inbox-question")
        assertEquals("Two groups", 2, headers.size)
        assertEquals("Three questions", 3, rows.size)

        // 16 under the bar, 16 from each side; the header's face 4 further in.
        assertEquals("16 above the first header", px(16.dp), headers[0].top - page.top, 1f)
        for (row in rows) {
            assertEquals("16 from the leading edge", px(16.dp), row.left - page.left, 1f)
            assertEquals("16 from the trailing edge", px(16.dp), page.right - row.right, 1f)
            assertTrue("At least 46 tall", row.height >= px(46.dp) - 1f)
        }
        val faces = all("agent-identity-avatar")
        assertEquals(px(18.dp), faces[0].width, 1f)
        assertEquals("The face 20 from the edge", px(20.dp), faces[0].left - page.left, 1f)

        // 6 under a header, 18 between cards, the rows of a card touching.
        assertEquals("6 under the header", px(6.dp), rows[0].top - headers[0].bottom, 1f)
        assertEquals("18 between groups", px(18.dp), headers[1].top - rows[0].bottom, 1f)
        assertEquals("6 under the second header", px(6.dp), rows[1].top - headers[1].bottom, 1f)
        assertEquals("Rows touch inside a card", rows[1].bottom, rows[2].top, 1f)

        // One hairline per card, under every row but the last, 14 in from the card's edge.
        val separators = all("inbox-separator")
        assertEquals(1, separators.size)
        assertEquals(px(0.5.dp), separators[0].height, 1f)
        assertEquals(px(30.dp), separators[0].left - page.left, 1f)
        assertEquals(rows[1].bottom, separators[0].bottom, 1f)

        // The header: 13 semibold in the body colour.
        val header = compose.onNodeWithText("Release Lead")
        assertEquals(13.sp, header.style().fontSize)
        assertEquals(FontWeight.SemiBold, header.style().fontWeight)
        assertEquals(body, header.style().color)

        // Task metadata appears below the title.
        val line = compose.onAllNodesWithTag("inbox-question-text", useUnmergedTree = true)
        val first = line[1]
        assertEquals(16.sp, first.style().fontSize)
        val text = first.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.Text].single()
        assertEquals("Which region should the docs site deploy to?", text.text)
        assertEquals(muted, compose.onNodeWithText("Docs deploy", useUnmergedTree = true).style().color)
        val task = line[0].fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.Text].single()
        assertEquals("A Task's own question has no suffix", "Rotate the staging certificate tonight?", task.text)
        assertTrue("At most two lines", first.bounds().height <= px(43.dp))
        val chevrons = all("inbox-chevron")
        assertEquals(3, chevrons.size)
        assertEquals(px(16.dp), chevrons[0].width, 1f)
        assertEquals("The chevron ends 14 inside the card", px(30.dp), page.right - chevrons[0].right, 1f)

        // The card is `Theme.surface` on the canvas, with round outer corners and square inner ones.
        val firstRow = compose.onAllNodesWithTag("inbox-question")[1].captureToImage().toPixelMap()
        assertEquals(surface.toArgb(), firstRow[firstRow.width / 2, px(4.dp).toInt()].toArgb())
        assertEquals("A round top corner", canvas.toArgb(), firstRow[0, 0].toArgb())
        assertEquals("A square bottom corner inside the card", surface.toArgb(), firstRow[0, firstRow.height - 1].toArgb())
        val lastRow = compose.onAllNodesWithTag("inbox-question")[2].captureToImage().toPixelMap()
        assertEquals("A square top corner inside the card", surface.toArgb(), lastRow[0, 0].toArgb())
        assertEquals("A round bottom corner", canvas.toArgb(), lastRow[0, lastRow.height - 1].toArgb())
        capture("inbox-list")

        // Picking a row still opens its question.
        compose.onNodeWithText("Which region should the docs site deploy to?", substring = true).performClick()
        compose.onNodeWithTag("decision-sheet").assertIsDisplayed()
    }

    @Test fun theSnoozedSectionSitsInTheSameCards() {
        val later = java.time.Instant.now().plus(java.time.Duration.ofDays(1)).toString()
        show(asked + AgentConversation(sessionId = "task-2", title = "Tag the release", isOwner = true, agentRuntime = "codex",
            inputRequests = listOf(question("q-later", "Tag the release now?", "2026-11-17T09:10:00Z").copy(snoozedUntil = later))))
        val page = compose.onNodeWithTag("inbox").bounds()
        compose.onNodeWithTag("inbox-list").performScrollToNode(hasTestTag("inbox-snoozed"))
        val row = compose.onNodeWithTag("inbox-snoozed-question").bounds()
        assertEquals("14 inside a card 16 from the edge", px(30.dp), row.left - page.left, 1f)
        compose.onNodeWithText("Tag the release now?").assertIsDisplayed()
        compose.onNodeWithTag("inbox-unsnooze").assertIsDisplayed()
    }

    @Test fun tasksAskingForOneScreenListOneCard() {
        fun ask(task: String, at: String) = AgentConversation(sessionId = task, title = "Check the $task", isOwner = true, agentRuntime = "codex",
            inputRequests = listOf(InputRequest("q-$task", "computer", "Sign in to the example $task", askedAt = at,
                desktop = ComputerDesktop("mac", 1, "Northwind Mac"))))
        val inbox = show(listOf(ask("calendar", "2026-11-17T09:05:00Z"), ask("mail", "2026-11-17T09:00:00Z")))
        assertEquals("Rows for the one screen", 1, all("inbox-question").size)
        compose.onNodeWithText("Sign in to the example mail").assertIsDisplayed()
        val scope = MainScope()
        try {
            compose.runOnIdle { inbox.answer(inbox.waiting.single(), "Done.", scope, inInbox = true) }
            compose.waitForIdle()
            compose.onNodeWithText("Sign in to the example calendar").assertDoesNotExist()
            compose.onNodeWithTag("inbox.empty").assertIsDisplayed()
        } finally { scope.cancel() }
    }

    @Test fun anEmptyInboxIsThePageEmptyState() {
        show(emptyList())
        compose.onNodeWithTag("inbox.empty").assertIsDisplayed()
        val title = compose.onNodeWithText(inst.targetContext.getString(R.string.shell_inbox_empty_title))
        assertEquals(20.sp, title.style().fontSize)
        assertEquals(FontWeight.SemiBold, title.style().fontWeight)
        val message = compose.onNodeWithText(inst.targetContext.getString(R.string.shell_inbox_empty_body))
        assertEquals(16.sp, message.style().fontSize)
        assertEquals(body, message.style().color)
        assertEquals("16 between the title and the message", px(16.dp), message.bounds().top - title.bounds().bottom, 1f)
        compose.onNodeWithTag("inbox-list").assertDoesNotExist()
        capture("inbox-empty")
    }

    @Test fun withoutATeamTheInboxOffersSetup() {
        var asked = 0
        compose.setContent { NuphosTheme(darkTheme = dark) { InboxNoTeam(onSetup = { asked++ }) } }
        val words = inst.targetContext
        compose.onNodeWithText(words.getString(R.string.shell_inbox_no_team_title)).assertIsDisplayed()
        compose.onNodeWithText(words.getString(R.string.shell_inbox_no_team_body)).assertIsDisplayed()
        val button = compose.onNodeWithTag("inbox.no-team.action")
        assertTrue("48 tall", button.bounds().height >= px(48.dp) - 1f)
        capture("inbox-no-team")
        button.performClick()
        compose.runOnIdle { assertEquals(1, asked) }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val dir = File(inst.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        try { File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) } }
        finally { bitmap.recycle() }
    }
}
