package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.text.AnnotatedString
import androidx.test.espresso.Espresso
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.AgentCommand
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.*
import org.junit.Assert.*

/** The `/` menu on a saved draft, as in a real chat. Synthetic identity and drafts; no network Send. */
class SlashCommandDraftFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private lateinit var auth: AuthSession
    private lateinit var store: AgentStore
    private lateinit var app: NuphosApplication
    private lateinit var lease: ComposerDrafts.Lease
    private lateinit var savedAccess: Any
    private val drafts = ComposerDrafts()
    private val token = "synthetic-slash-draft"
    private val team = Team("slash-team", "Synthetic team")
    private val commands = listOf(
        AgentCommand("review", "Review the current diff", "[effort]"),
        AgentCommand("compact", "Summarize the conversation so far"),
        AgentCommand("team:release-notes", "Draft notes for the next release"),
    )
    private var sends = 0
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }

    @Before fun setup() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        app = context.applicationContext as NuphosApplication
        savedAccess = accessState().value
        auth = AuthSession(app, app.tokenStore)
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        state(auth, "state", AuthSession.State.SignedIn(NuphosUser.preview))
        AiAccess.activate(token); AiAccess.grant(token)
        store = AgentStore(token, context)
        state(store, "selectedTeam", team)
        store.acceptMemberships(listOf(team))
        runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        lease = drafts.bind(NuphosUser.preview.id, team.id, ComposerDrafts.Destination.Chat("slash"),
            allowed = { AiAccess.allows(token) && auth.user?.id == NuphosUser.preview.id && store.selectedTeam?.id == team.id })!!
    }
    @After fun cleanup() {
        store.disposeForConsent()
        (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
        accessState().value = savedAccess
    }

    private fun field() = compose.onNodeWithContentDescription("Ask Nuphos anything")
    private fun rows() = compose.onAllNodesWithTag("composer-slash-row")
    private fun typed() = field().fetchSemanticsNode().config.getOrElse(SemanticsProperties.EditableText) { AnnotatedString("") }.text
    private fun render() {
        compose.setContent {
            CompositionLocalProvider(LocalAuthSession provides auth, LocalAgentStore provides store) {
                NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.systemBarsPadding()) {
                            Spacer(Modifier.weight(1f))
                            ChatComposer(isStreaming = false, showControls = false, draft = lease, slashCommands = commands, onSend = { sends++; true })
                        }
                    }
                }
            }
        }
    }
    private fun typeAndDismiss(value: String) {
        field().performClick().performTextInput(value)
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().isNotEmpty() }
        // The first Back may only put the keyboard away; the menu goes on the next.
        repeat(2) {
            if (compose.onAllNodesWithTag("composer-slash").fetchSemanticsNodes().isNotEmpty()) {
                Espresso.pressBackUnconditionally()
                compose.waitForIdle()
            }
        }
        compose.onNodeWithTag("composer-slash").assertDoesNotExist()
    }

    @Test fun aDraftEmptiedFromOutsideOpensTheMenuAgain() {
        render()
        typeAndDismiss("/review")
        // A send can empty the saved draft before the composer hears back; this is that clear on its own.
        compose.runOnIdle { assertTrue(lease.write("")) }
        compose.waitUntil(5000) { typed().isEmpty() }
        field().performClick().performTextInput("/")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 3 }
        assertEquals(0, sends)
    }

    @Test fun aMenuClosedWithBackOpensAgainAfterTheDraftIsSent() {
        render()
        typeAndDismiss("/review")
        compose.onNodeWithTag("composer-send").performClick()
        compose.waitUntil(5000) { sends == 1 && typed().isEmpty() }
        field().performClick().performTextInput("/")
        compose.waitUntil(5000) { rows().fetchSemanticsNodes().size == 3 }
    }
}
