package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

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
}
