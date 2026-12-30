package ai.nuphos.android

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.LocalNuphosChromeInsets
import ai.nuphos.android.ui.home.AdaptiveHomePanes
import ai.nuphos.android.ui.inbox.InboxDecision
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.inbox.rememberInboxSelection
import ai.nuphos.android.ui.theme.NuphosTheme
import android.graphics.Bitmap
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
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
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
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
    private var dark = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"

    private class Source(val asked: List<AgentConversation>) : ChannelSession.Transport {
        override suspend fun detail(tail: Int): AgentConversationDetail = Http.json.decodeFromString("""{"kind":"channel","messages":[]}""")
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String): TransferDownloadGroup = error("No files in this fixture")
        override suspend fun upload(attachments: List<ai.nuphos.android.model.ComposerAttachment>): String = error("Not posting in this fixture")
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) = error("Not posting in this fixture")
        override suspend fun pending() = asked

        val answers = java.util.concurrent.LinkedBlockingQueue<Pair<String, JsonValue>>()
        override suspend fun answer(sessionId: String, requestId: String, answer: JsonValue) {
            answers.add(requestId to answer)
        }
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

    @Test fun aSingleDecisionWaitsForAnExplicitChoice() {
        show()
        compose.onNodeWithText("Which region should the docs site deploy to?", substring = true).performClick()
        compose.onNodeWithTag("decision-sheet").assertIsDisplayed()
        compose.onNodeWithTag("inbox-skip").assertDoesNotExist()
        val send = compose.onNodeWithTag("decision-forward")
        send.assertIsNotEnabled()
        val first = compose.onNodeWithText("us-east")
        val second = compose.onNodeWithText("eu-west")
        assertTrue(first.bounds().bottom <= second.bounds().top)
        first.performClick()
        first.assertIsSelected()
        second.performClick()
        first.assertIsNotSelected()
        second.assertIsSelected()
        send.assertIsEnabled()
        capture("decision")
    }

    @Test fun wideInboxSwitchesQuestionsAndKeepsSelectionWhenItBecomesCompact() {
        org.junit.Assume.assumeTrue(inst.targetContext.resources.configuration.screenWidthDp >= 600)
        val source = Source(asked)
        val inbox = OpenQuestions(source)
        runBlocking { inbox.refresh() }
        val store = ai.nuphos.android.session.AgentStore("synthetic-no-credentials", inst.targetContext)
        val wide = mutableStateOf(true)
        val auth = (inst.targetContext.applicationContext as NuphosApplication).authSession
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    val nav = rememberNavController()
                    val selection = rememberInboxSelection(inbox)
                    AdaptiveHomePanes(wide.value, showingDetail = false,
                        listPane = {
                            InboxPage(inbox, selection, { true }, inline = wide.value) {
                                if (wide.value) nav.popBackStack("inbox", false)
                            }
                        },
                        detailPane = {
                            NavHost(nav, "inbox") {
                                composable("inbox") {
                                    if (wide.value) InboxDecision(inbox, selection, nav, { true }, inline = true, connect = {})
                                }
                                composable("conversation/{id}") {
                                    androidx.compose.material3.Text("Opened ${it.arguments?.getString("id")}")
                                }
                            }
                        })
                    if (!wide.value) InboxDecision(inbox, selection, nav, { true }, inline = false, connect = {})
                }
            }
        }
        val region = "Which region should the docs site deploy to?"
        val rotation = "Rotate the staging certificate tonight?"
        compose.onNodeWithText("Select a question to answer").assertIsDisplayed()
        capture("inbox-wide-empty")
        compose.onNodeWithText(region).performClick()
        compose.onNodeWithTag("decision-title").assertTextEquals(region)
        val pane = compose.onNodeWithTag("inbox-decision-pane").assertIsDisplayed()
        assertTrue(compose.onNodeWithTag("inbox-list").bounds().right <= pane.bounds().left)
        compose.onNode(hasTestTag("inbox-question") and hasText(rotation)).performClick()
        compose.onNodeWithTag("decision-title").assertTextEquals(rotation)
        compose.onNodeWithText("Yes").performClick()
        compose.runOnIdle { wide.value = false }
        compose.onNodeWithTag("inbox-decision-pane").assertDoesNotExist()
        compose.onNodeWithTag("decision-title").assertTextEquals(rotation)
        compose.onNodeWithText("Yes").assertIsSelected()
        capture("inbox-compact")
        compose.runOnIdle { wide.value = true }
        compose.onNodeWithTag("inbox-decision-pane").assertIsDisplayed()
        compose.onNodeWithText("Yes").assertIsSelected()
        capture("inbox-wide")
        compose.onNodeWithTag("decision-forward").performClick()
        compose.waitUntil(5_000) { source.answers.isNotEmpty() }
        val (requestId, answer) = source.answers.remove()
        assertEquals("q-cert", requestId)
        assertEquals(JsonValue.obj("choices" to JsonValue.Arr(listOf(JsonValue.Str("Yes"))),
            "answeredIn" to JsonValue.Str("inbox")), answer)
        compose.onNodeWithText(rotation).assertDoesNotExist()
        compose.onNodeWithText(region).performClick()
        compose.onNodeWithTag("bot-question-from").performClick()
        compose.onNodeWithText("Opened docs").assertIsDisplayed()
        compose.onNodeWithTag("inbox-list").assertIsDisplayed()
        compose.onNode(hasTestTag("inbox-question") and hasText("Plan the quarterly offsite")).performClick()
        compose.onNodeWithTag("decision-title").assertTextEquals("Which days work?")
        compose.onNodeWithTag("bot-question-other").performClick()
        val answerField = compose.onNode(hasSetTextAction())
        answerField.performClick().performTextInput("Thursday after lunch")
        compose.runOnIdle { wide.value = false }
        answerField.assertTextContains("Thursday after lunch")
        compose.runOnIdle { wide.value = true }
        answerField.assertTextContains("Thursday after lunch")
        androidx.test.espresso.Espresso.pressBack()
        if (compose.onAllNodesWithTag("decision-title").fetchSemanticsNodes().isNotEmpty()) {
            // Back first hides the keyboard when it is showing.
            answerField.assertTextContains("Thursday after lunch")
            androidx.test.espresso.Espresso.pressBack()
        }
        compose.onNodeWithText("Select a question to answer").assertIsDisplayed()
    }

    @Test fun closingTheSheetReturnsToTheList() {
        show()
        compose.onNodeWithText("Which region should the docs site deploy to?", substring = true).performClick()
        compose.onNodeWithContentDescription("Close question").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("decision-sheet").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("inbox-list").assertIsDisplayed()
    }

    @Test fun aLongTitleWrapsInFull() {
        // As long as the server lets a question be: 64 wide.
        val text = "Delete the idle staging cluster that nobody has used in a month?"
        show(listOf(AgentConversation(sessionId = "ops", title = "Staging cleanup", isOwner = true,
            inputRequests = listOf(InputRequest("q-long", "approval", text, listOf("Delete", "Keep"), "2026-12-04T09:10:00Z",
                "It has been idle for thirty days.")))))
        compose.onNode(hasTestTag("inbox-question-text") and hasText(text, substring = true), useUnmergedTree = true).performClick()

        val wrapped = tag("decision-title").layout()
        assertEquals(text, wrapped.layoutInput.text.text)
        assertTrue(!wrapped.hasVisualOverflow)
        capture("long-title")
    }

    @Test fun aFormKeepsTheFooterWhileReviewingAnswers() {
        show()
        compose.onNode(hasTestTag("inbox-question-text") and hasText("Plan the quarterly offsite", substring = true), useUnmergedTree = true).performClick()
        val next = compose.onNodeWithTag("decision-forward")
        next.assertIsNotEnabled()
        compose.onNodeWithText("Mon").performClick()
        compose.onNodeWithText("Tue").performClick()
        capture("decision-multiple")
        next.assertIsDisplayed().performClick()
        next.assertIsNotEnabled()
        compose.onNodeWithText("Office").performClick()
        next.performClick()
        compose.onNodeWithText("Mon, Tue").assertExists()
        compose.onNodeWithText("Office").assertExists()
        next.assertIsDisplayed().assertTextEquals("Send 2 answers")
        assertTrue(next.bounds().bottom <= compose.onNodeWithTag("decision-sheet").bounds().bottom)
        capture("review")
    }

    @Test fun longComputerChoicesStackInDarkMode() {
        dark = true
        val title = "Sign in to the test workspace to check the deployment?"
        val first = "I signed in with the account that manages the release environment"
        val second = "Cancel sign-in and keep the current release unchanged"
        show(listOf(AgentConversation(sessionId = "demo", title = "Release", isOwner = true,
            inputRequests = listOf(InputRequest("q-computer", "computer", title, listOf(first, second),
                "2026-12-04T09:00:00Z", desktop = ai.nuphos.android.model.ComputerDesktop("sample", 1, "Demo"))))))
        compose.onNodeWithText(title, substring = true).performClick()
        val top = compose.onNodeWithText(first).assertIsDisplayed().bounds()
        val bottom = compose.onNodeWithText(second).assertIsDisplayed().bounds()
        assertTrue(top.bottom <= bottom.top)
        capture("decision-computer")
    }

    @Test fun longChoicesRemainReadableInDarkMode() {
        dark = true
        val title = "Choose how the release notes should be distributed to everyone who joined the preview"
        val option = "Share the release notes with the entire preview group after the final accessibility review (Recommended)"
        show(listOf(AgentConversation(sessionId = "release", title = "Release", isOwner = true,
            inputRequests = listOf(InputRequest("q-release", "preference", title, listOf("Wait", option),
                "2026-12-04T09:00:00Z")))))
        compose.onNodeWithText(title, substring = true).performClick()
        compose.onNodeWithTag("decision-forward").assertIsNotEnabled()
        compose.onNodeWithText(option).assertIsNotSelected().performClick()
        compose.onNodeWithTag("decision-forward").assertIsEnabled()
        capture("decision-long-choice")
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
        val dir = File(inst.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        try { File(dir, "$name-${if (dark) "dark" else "light"}.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) } }
        finally { bitmap.recycle() }
    }
}
