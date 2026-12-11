package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.AgentCommand
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The composer's `/` menu with a synthetic command list: no account, data or network. */
@RunWith(AndroidJUnit4::class)
class SlashCommandFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private lateinit var store: AgentStore
    private var sends = 0
    private val commands = listOf(
        AgentCommand("review", "Review the current diff", "[effort]"),
        AgentCommand("compact", "Summarize the conversation so far"),
        AgentCommand("team:release-notes", "Draft notes for the next release"),
    )

    @Before fun isolate() {
        val app = instrumentation.targetContext.applicationContext as NuphosApplication
        assertNull("Fixture must not have credentials", app.tokenStore.read())
        store = AgentStore("synthetic-no-credentials", instrumentation.targetContext)
    }
    @After fun cleanup() { if (::store.isInitialized) store.disposeForConsent() }

    private fun field() = compose.onNodeWithContentDescription("Ask Nuphos anything")
    private fun rows() = compose.onAllNodesWithTag("composer-slash-row")
    private fun typed() = field().fetchSemanticsNode().config
        .getOrElse(androidx.compose.ui.semantics.SemanticsProperties.EditableText) { androidx.compose.ui.text.AnnotatedString("") }.text

    private fun render(offered: List<AgentCommand> = commands) {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, ai.nuphos.android.ui.LocalAuthSession provides (instrumentation.targetContext.applicationContext as NuphosApplication).authSession) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxSize()) {
                            Spacer(Modifier.weight(1f))
                            ChatComposer(isStreaming = false, showControls = false, slashCommands = offered, onSend = { sends++; true })
                        }
                    }
                }
            }
        }
    }

    @Test fun aSlashListsTheAgentsCommandsAndThePickIsWrittenIn() {
        render()
        field().performClick().performTextInput("/")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 3 }
        rows().assertAll(hasHeightAtLeast(48))
        field().performTextInput("re")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 2 }
        // A prefix match comes before a match on the name past its scope.
        rows()[0].assert(hasText("/review"))
        rows()[1].assert(hasText("/team:release-notes"))
        compose.onNodeWithText("/review").assertIsDisplayed()
        compose.onNodeWithText("[effort]").assertIsDisplayed()
        compose.onNodeWithText("/compact").assertDoesNotExist()
        rows()[0].performClick()
        field().assertTextEquals("/review ")
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
        assertEquals(0, sends)
    }

    @Test fun onlyASlashThatStartsAWordOpensTheMenuAndBackClosesIt() {
        render()
        field().performClick().performTextInput("see a/b")
        compose.waitForIdle()
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
        field().performTextReplacement("then /co")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 1 }
        compose.onNodeWithText("/compact").assertIsDisplayed()
        // The first Back may only put the keyboard away; the menu goes on the next.
        repeat(2) {
            if (compose.onAllNodesWithTag("composer-slash").fetchSemanticsNodes().isNotEmpty()) {
                androidx.test.espresso.Espresso.pressBackUnconditionally()
                compose.waitForIdle()
            }
        }
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
        field().assertTextEquals("then /co")
        // Still dismissed while the same word grows; a fresh slash opens it again.
        field().performClick().performTextInput("m")
        compose.waitForIdle()
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
        field().performTextInput(" /")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 3 }
        compose.onNodeWithText("/zzz").assertDoesNotExist()
        field().performTextInput("zzz")
        compose.waitUntil(5000) { compose.onAllNodesWithTag("composer-slash").fetchSemanticsNodes().isEmpty() }
        assertEquals(0, sends)
    }

    @Test fun aMenuClosedWithBackOpensAgainForTheNextMessage() {
        render()
        field().performClick().performTextInput("/review")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 1 }
        repeat(2) {
            if (compose.onAllNodesWithTag("composer-slash").fetchSemanticsNodes().isNotEmpty()) {
                androidx.test.espresso.Espresso.pressBackUnconditionally()
                compose.waitForIdle()
            }
        }
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
        compose.onNodeWithTag("composer-send").performClick()
        compose.waitUntil(5000) { sends == 1 && typed().isEmpty() }
        field().performClick().performTextInput("/")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 3 }
    }

    @Test fun anAgentWithoutCommandsShowsNoMenu() {
        render(emptyList())
        field().performClick().performTextInput("/")
        compose.waitForIdle()
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
        field().assertTextEquals("/")
    }

    private fun hasHeightAtLeast(dp: Int) = SemanticsMatcher("height >= ${dp}dp") { node ->
        with(compose.density) { node.size.height >= dp.dp.toPx() - 0.5f }
    }
}
