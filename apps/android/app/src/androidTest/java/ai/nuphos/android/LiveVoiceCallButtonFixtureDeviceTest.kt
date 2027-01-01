package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.chats.LiveVoiceCall
import ai.nuphos.android.ui.chats.rememberLiveVoiceCall
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

/**
 * Where the call button stands in a 1:1 Bot chat's composer, as iOS `primaryButton`: it takes the send button's
 * place only while nothing is typed or attached. Explicit separate install: no account, data or network.
 */
@RunWith(AndroidJUnit4::class)
class LiveVoiceCallButtonFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private lateinit var store: AgentStore
    private val canSubmit = mutableStateOf(true)
    private var calls = 0

    @Before fun isolate() {
        val app = instrumentation.targetContext.applicationContext as NuphosApplication
        assertNull("Fixture must not have credentials", app.tokenStore.read())
        store = AgentStore("synthetic-no-credentials", instrumentation.targetContext)
    }
    @After fun cleanup() { if (::store.isInitialized) store.disposeForConsent() }

    private fun render() {
        compose.setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAgentStore provides store, ai.nuphos.android.ui.LocalAuthSession provides (instrumentation.targetContext.applicationContext as NuphosApplication).authSession) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxSize()) {
                            Spacer(Modifier.weight(1f))
                            ChatComposer(isStreaming = false, canSubmit = canSubmit.value, placeholder = "Message Scribe",
                                onSend = { true }, onStartCall = { calls++ })
                        }
                    }
                }
            }
        }
    }

    @Test fun anEmptyComposerOffersTheCallAndTheTapStartsIt() {
        render()
        compose.onNodeWithTag("live-voice-call").assertIsDisplayed().assertIsEnabled().performClick()
        assertEquals(1, calls)
    }

    @Test fun typedTextTakesTheCallButtonsPlaceWithTheSendButton() {
        render()
        compose.onNodeWithContentDescription("Message Scribe").performTextInput("Hello")
        compose.onNodeWithTag("live-voice-call").assertDoesNotExist()
        compose.onNodeWithTag("composer-send").assertIsDisplayed().assertIsEnabled()
    }

    @Test fun typedTextThatCannotBeSentKeepsTheDisabledSendButtonNotTheCall() {
        render()
        compose.onNodeWithContentDescription("Message Scribe").performTextInput("Hello")
        // The Bot's Box is waking: the chat takes no post for now.
        canSubmit.value = false
        compose.waitForIdle()
        compose.onNodeWithTag("live-voice-call").assertDoesNotExist()
        compose.onNodeWithTag("composer-send").assertIsDisplayed().assertIsNotEnabled()
        assertEquals(0, calls)
    }

    /** The chat's lookup failed: it asks again when the app comes back, but not when a dialog over it closes. */
    @Test fun comingBackToTheAppBringsTheCall() {
        val asked = AtomicInteger()
        val app = instrumentation.targetContext.applicationContext as NuphosApplication
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("call_button_fixture_$name", mode)
        }
        val screen = object : LifecycleOwner { override val lifecycle = LifecycleRegistry(this) }
        lateinit var auth: AuthSession
        lateinit var call: LiveVoiceCall
        FakeBackend { _, _ -> (if (asked.getAndIncrement() == 0) 500 else 200) to """{"available":true,"subscribed":true}""" }.use { backend ->
            instrumentation.runOnMainSync {
                auth = AuthSession(app, TokenStore(context))
                auth.signOut()
                auth.adoptSynthetic(backend.token, NuphosUser("fixture", name = "Synthetic"))
                AiAccess.activate(backend.token); AiAccess.grant(backend.token)
                screen.lifecycle.currentState = Lifecycle.State.RESUMED
            }
            try {
                val session = ChannelSession("team", "chat-bot", "Scribe", ChannelSession.Api(backend.token, "team", "chat-bot"))
                session.botId = "scribe"
                compose.setContent {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth, LocalLifecycleOwner provides screen) {
                        call = rememberLiveVoiceCall(session)
                    }
                }
                compose.waitUntil(8_000) { backend.requests.size == 1 }
                move(screen, Lifecycle.State.STARTED, Lifecycle.State.RESUMED)
                assertFalse(call.offered)
                move(screen, Lifecycle.State.CREATED, Lifecycle.State.RESUMED)
                compose.waitUntil(8_000) { call.offered }
                assertEquals(List(2) { "GET teams/team/voice-usage" }, backend.requests.toList())
            } finally {
                instrumentation.runOnMainSync { auth.signOut(); AiAccess.clear() }
            }
        }
    }

    private fun move(screen: LifecycleOwner, vararg states: Lifecycle.State) {
        for (state in states) {
            compose.runOnUiThread { (screen.lifecycle as LifecycleRegistry).currentState = state }
            compose.waitForIdle()
        }
    }
}
