package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.chat.QueuedStrip
import ai.nuphos.android.ui.chat.QueuedStripItem
import ai.nuphos.android.ui.chat.UsageHoldNotice
import ai.nuphos.android.ui.chat.queuedStripItems
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The queued strip and the composer during a turn, in iOS measures and words
 * (ConversationView.swift `QueuedStrip`, ChatComposerBar.swift `prompt`, ComposerAction.swift).
 * Explicit separate install: no account, data or network.
 */
@RunWith(AndroidJUnit4::class)
class QueuedStripFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private lateinit var store: AgentStore
    private val edited = mutableListOf<String>()
    private val steered = mutableListOf<String>()
    private val removed = mutableListOf<String>()
    private var sends = 0

    @Before fun isolate() {
        val app = instrumentation.targetContext.applicationContext as NuphosApplication
        assertNull("Fixture must not have credentials", app.tokenStore.read())
        store = AgentStore("synthetic-no-credentials", instrumentation.targetContext)
    }
    @After fun cleanup() { if (::store.isInitialized) store.disposeForConsent() }

    private fun server(id: String, text: String) = AgentChatApi.QueuedMessage(id = id, mine = true, text = text)
    private val mixed = queuedStripItems(listOf("Held on this phone"), listOf(server("m1", "First on the server"), server("m2", "Second on the server")))

    private fun strip(
        items: List<QueuedStripItem> = mixed,
        hold: UsageHoldNotice? = null,
        canSteer: Boolean = true,
        enabled: Boolean = true,
        canEdit: Boolean = enabled,
    ) {
        compose.setContent {
            NuphosTheme {
                Surface(Modifier.fillMaxSize()) {
                    Column(Modifier.fillMaxSize()) {
                        Spacer(Modifier.weight(1f))
                        QueuedStrip(items = items, hold = hold, canSteer = canSteer, enabled = enabled, canEdit = canEdit,
                            onEdit = { edited += it.id }, onSteer = { steered += it.id }, onRemove = { removed += it.id })
                    }
                }
            }
        }
    }

    private fun composer(
        isStreaming: Boolean = false,
        sendQueues: Boolean = false,
        runtimeTurnActive: Boolean = false,
        sendsDuringTurn: Boolean = false,
        canSteer: Boolean = false,
    ) {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, ai.nuphos.android.ui.LocalAuthSession provides (instrumentation.targetContext.applicationContext as NuphosApplication).authSession) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxSize()) {
                            Spacer(Modifier.weight(1f))
                            ChatComposer(isStreaming = isStreaming, showControls = false, sendQueues = sendQueues,
                                runtimeTurnActive = runtimeTurnActive, sendsDuringTurn = sendsDuringTurn, canSteer = canSteer,
                                onSend = { sends++; true })
                        }
                    }
                }
            }
        }
    }

    @Test fun stripUsesTheIosMeasures() {
        strip()
        compose.onNodeWithTag("queued-strip-header").assertTextEquals("Queued messages · run after the turn ahead")
        val root = compose.onRoot().getUnclippedBoundsInRoot()
        for (id in listOf("local.0", "m1", "m2")) {
            // 28 buttons inside 4 of vertical padding make a 36 row, 16 from each edge. Each of the
            // three parts rounds to whole pixels, so the sum may be up to a pixel and a half over.
            val row = compose.onNodeWithTag("queued:$id").assertHeightIsEqualTo(36.dp, 1.dp).getUnclippedBoundsInRoot()
            assertEquals(16f, (row.left - root.left).value, 0.5f)
            assertEquals(16f, (root.right - row.right).value, 0.5f)
            compose.onNodeWithTag("queued-remove:$id").assertWidthIsEqualTo(28.dp).assertHeightIsEqualTo(28.dp)
            val remove = compose.onNodeWithTag("queued-remove:$id").getUnclippedBoundsInRoot()
            assertEquals(4f, (row.right - remove.right).value, 0.5f)
        }
        for (id in listOf("m1", "m2")) compose.onNodeWithTag("queued-steer:$id").assertWidthIsEqualTo(28.dp).assertHeightIsEqualTo(28.dp)
        // Rows sit 6 apart and the strip ends 6 above what follows it.
        val first = compose.onNodeWithTag("queued:local.0").getUnclippedBoundsInRoot()
        val second = compose.onNodeWithTag("queued:m1").getUnclippedBoundsInRoot()
        assertEquals(6f, (second.top - first.bottom).value, 0.5f)
        val last = compose.onNodeWithTag("queued:m2").getUnclippedBoundsInRoot()
        assertEquals(6f, (root.bottom - last.bottom).value, 0.5f)
    }

    @Test fun tappingARowEditsItAndThereIsNoEditButton() {
        strip()
        compose.onAllNodesWithText("Edit").assertCountEquals(0)
        compose.onAllNodesWithText("Remove").assertCountEquals(0)
        compose.onNodeWithContentDescription("Queued message 1: Held on this phone").assertHasClickAction().performClick()
        compose.onNodeWithContentDescription("Queued message 2: First on the server")
            .assert(SemanticsMatcher("row says it edits in the composer") {
                it.config.getOrNull(SemanticsActions.OnClick)?.label == "Edit in the composer"
            })
            .performClick()
        compose.runOnIdle { assertEquals(listOf("local.0", "m1"), edited) }
        compose.onNodeWithTag("queued-remove:m2").performClick()
        compose.onNodeWithTag("queued-steer:m1").performClick()
        compose.runOnIdle {
            assertEquals(listOf("m2"), removed)
            assertEquals(listOf("m1"), steered)
        }
        compose.onAllNodesWithContentDescription("Take back").assertCountEquals(3)
        compose.onAllNodesWithContentDescription("Send into the running turn").assertCountEquals(2)
    }

    @Test fun onlyServerMessagesCanBeSentIntoTheTurn() {
        strip()
        compose.onAllNodesWithTag("queued-steer:local.0").assertCountEquals(0)
        compose.onNodeWithTag("queued-steer:m1").assertIsEnabled()
    }

    @Test fun steerIsOffWhenTheTurnCannotTakeIt() {
        strip(canSteer = false)
        compose.onNodeWithTag("queued-steer:m1").assertIsNotEnabled().performClick()
        compose.runOnIdle { assertTrue(steered.isEmpty()) }
        // Taking a message back and editing it do not need a turn that steers.
        compose.onNodeWithTag("queued-edit:m1").assertIsEnabled()
        compose.onNodeWithTag("queued-remove:m1").assertIsEnabled()
    }

    @Test fun aMessageBeingSentShowsProgressAndCannotBeSentTwice() {
        strip(items = queuedStripItems(emptyList(), listOf(server("m1", "On its way"), server("m2", "Waiting")), steering = setOf("m1")))
        compose.onNodeWithTag("queued-steer:m1").assertIsNotEnabled()
        compose.onNodeWithTag("queued-steer:m2").assertIsEnabled()
    }

    @Test fun rowsHoldStillWhileTheQueueIsBusyOrLocked() {
        strip(items = queuedStripItems(listOf("Already leaving", "Still mine"), emptyList()) { it == 0 })
        compose.onNodeWithTag("queued-edit:local.0").assertIsNotEnabled()
        compose.onNodeWithTag("queued-remove:local.0").assertIsNotEnabled()
        compose.onNodeWithTag("queued-edit:local.1").assertIsEnabled()
        compose.onNodeWithTag("queued-remove:local.1").assertIsEnabled()
    }

    @Test fun aBusyQueueTurnsEveryRowOff() {
        strip(enabled = false)
        for (tag in listOf("queued-edit:m1", "queued-steer:m1", "queued-remove:m1", "queued-edit:local.0", "queued-remove:local.0")) {
            compose.onNodeWithTag(tag).assertIsNotEnabled()
        }
    }

    @Test fun aHoldNoticeTakesTheHeadersPlace() {
        strip(hold = UsageHoldNotice(R.string.composer_queue_usage_held))
        compose.onAllNodesWithTag("queued-strip-header").assertCountEquals(0)
        compose.onNodeWithTag("server-queue-held").assertIsDisplayed()
        compose.onNodeWithTag("queued:m1").assertIsDisplayed()
    }

    @Test fun aLongQueueScrollsInsideOneHundredThirtySix() {
        strip(items = queuedStripItems(emptyList(), (1..8).map { server("m$it", "Message $it") }))
        compose.onNodeWithTag("queued-strip-list").assertHeightIsEqualTo(136.dp)
        compose.onNodeWithTag("queued:m8").performScrollTo().assertIsDisplayed()
    }

    @Test fun aShortScreenShrinksTheListAndKeepsWhatFollowsWhole() {
        compose.setContent {
            NuphosTheme {
                Surface(Modifier.fillMaxSize()) {
                    // What a small phone leaves above its keyboard, laid out as the Task screen does:
                    // the strip is weighted and the composer under it is not.
                    Box(Modifier.fillMaxSize()) {
                        Column(Modifier.height(180.dp).testTag("short-screen")) {
                            QueuedStrip(items = queuedStripItems(emptyList(), (1..4).map { server("m$it", "Message $it") }), hold = null,
                                canSteer = true, onEdit = { edited += it.id }, onSteer = { steered += it.id }, onRemove = { removed += it.id },
                                modifier = Modifier.weight(1f, fill = false))
                            Box(Modifier.fillMaxWidth().height(110.dp).testTag("composer-stand-in"))
                        }
                    }
                }
            }
        }
        compose.onNodeWithTag("composer-stand-in").assertHeightIsEqualTo(110.dp).assertIsDisplayed()
        // 180 less the 110 under it leaves the strip 70: the header stays whole at the top, the strip
        // still ends 6 above what follows, and the list has what is left.
        val screen = compose.onNodeWithTag("short-screen").getUnclippedBoundsInRoot()
        val header = compose.onNodeWithTag("queued-strip-header").assertIsDisplayed().getUnclippedBoundsInRoot()
        assertEquals(0f, (header.top - screen.top).value, 0.5f)
        val list = compose.onNodeWithTag("queued-strip-list").getUnclippedBoundsInRoot()
        val under = compose.onNodeWithTag("composer-stand-in").getUnclippedBoundsInRoot()
        assertEquals(6f, (under.top - list.bottom).value, 0.5f)
        assertEquals(6f, (list.top - header.bottom).value, 0.5f)
        assertTrue("the list is shorter than its 136", (list.bottom - list.top).value in 20f..60f)
        compose.onNodeWithTag("queued-remove:m4").performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf("m4"), removed) }
    }

    @Test fun anEmptyQueueDrawsNothing() {
        strip(items = emptyList())
        compose.onAllNodesWithTag("queued-strip").assertCountEquals(0)
    }

    @Test fun aTurnThatTakesMessagesAsksForOneAndSends() {
        composer(runtimeTurnActive = true, sendsDuringTurn = true)
        compose.onNodeWithContentDescription("Send a message").assertIsDisplayed().performClick()
        compose.onNodeWithText("Send a message…").assertExists()
        compose.onNodeWithContentDescription("Send a message").performTextInput("now")
        compose.onNodeWithContentDescription("Send").assertWidthIsEqualTo(34.dp).assertHeightIsEqualTo(34.dp).assertIsEnabled()
        compose.onAllNodesWithContentDescription("Queue message").assertCountEquals(0)
    }

    @Test fun aTurnThatSteersSendsToTheCurrentReply() {
        composer(runtimeTurnActive = true, sendsDuringTurn = true, canSteer = true)
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        compose.onNodeWithContentDescription("Send a message").performClick()
        compose.onNodeWithContentDescription("Send a message").performTextInput("now")
        compose.onNodeWithContentDescription("Send to the current reply").assertWidthIsEqualTo(34.dp).assertIsEnabled().performClick()
        compose.runOnIdle { assertEquals(1, sends) }
    }

    @Test fun aTurnThatCannotTakeMessagesQueuesThem() {
        composer(runtimeTurnActive = true)
        compose.onNodeWithContentDescription("Queue a message").assertIsDisplayed().performClick()
        compose.onNodeWithText("Queue a message…").assertExists()
        compose.onNodeWithContentDescription("Queue a message").performTextInput("later")
        compose.onNodeWithContentDescription("Queue message").assertWidthIsEqualTo(34.dp).assertHeightIsEqualTo(34.dp).assertIsEnabled()
    }

    @Test fun withNoTurnAheadTheComposerAsksAndSends() {
        composer()
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertIsDisplayed()
        compose.onNodeWithContentDescription("Send").assertIsNotEnabled()
        compose.onAllNodesWithContentDescription("Queue message").assertCountEquals(0)
    }
}
