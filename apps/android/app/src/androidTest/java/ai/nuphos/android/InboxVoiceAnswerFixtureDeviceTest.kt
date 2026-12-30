package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chats.BotQuestionCard
import ai.nuphos.android.ui.inbox.InboxPage
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.voice.LocalVoiceServices
import ai.nuphos.android.voice.Transcript
import ai.nuphos.android.voice.VoiceFailure
import ai.nuphos.android.voice.VoiceServices
import ai.nuphos.android.voice.VoiceSettings
import ai.nuphos.android.voice.VoiceTake
import ai.nuphos.android.voice.WhisperTransport
import android.graphics.Bitmap
import android.view.View
import android.view.WindowInsets
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * #8633: an answer in the Inbox can be dictated, as in the composer: the words go after what is typed, and only Send
 * or the recording bar's arrow sends them. Synthetic questions, audio and transcripts; no account, microphone or network.
 */
@RunWith(AndroidJUnit4::class)
class InboxVoiceAnswerFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val rollout = InputRequest("q-rollout", "preference", "When should 1.4 go to everyone?", listOf("Today", "Monday"))
    private val region = InputRequest("q-region", "preference", "Which region should the docs site use?", listOf("Oregon", "Tokyo"))
    private val signIn = InputRequest("q-sign-in", "credential", "Sign in to the build server again?", listOf("Sign in", "Not now"))
    private val plan = InputRequest("q-plan", "preference", "Two choices for the launch", questions = listOf(
        DecisionQuestion("Who writes the release notes?", listOf("Ada", "Grace")),
        DecisionQuestion("Where do we announce it?", listOf("Blog", "Email")),
    ))

    private val sent = mutableListOf<Pair<String, String>>()
    private val takes = mutableListOf<Take>()
    private var reply = CompletableDeferred<Transcript>()
    private var refusal: VoiceFailure? = null
    private var permissionReads = 0
    private var permissionRequests = 0
    private var granted = true
    private lateinit var savedAccess: Any
    private lateinit var view: View
    private var fixtureStore: AgentStore? = null
    private var fixtureAuth: AuthSession? = null

    private class Take(private val file: File) : VoiceTake {
        var recording = false
        override fun start() { file.writeText("synthetic audio"); recording = true }
        override fun level() = .6f
        override fun stop(): File { recording = false; return file }
        override fun cancel() { recording = false; file.delete() }
    }
    private val transport = object : WhisperTransport {
        override suspend fun checkAccess(token: String, teamId: String) { refusal?.let { throw it } }
        override suspend fun transcribe(file: File, token: String, teamId: String, prompt: String): Transcript {
            assertEquals("synthetic-no-credentials", token)
            assertEquals("fixture-team", teamId)
            return reply.await()
        }
    }
    /** Answers the permission request with a refusal, without the system's dialog. */
    private val refusing = object : ActivityResultRegistryOwner {
        override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                assertEquals(android.Manifest.permission.RECORD_AUDIO, input)
                permissionRequests++
                dispatchResult(requestCode, false)
            }
        }
    }

    @Suppress("UNCHECKED_CAST") private fun accessState() =
        AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField("$name\$delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }
    @Before fun isolate() { savedAccess = accessState().value }
    @After fun restore() {
        fixtureStore?.disposeForConsent()
        fixtureAuth?.let { (AuthSession::class.java.getDeclaredField("scope").also { f -> f.isAccessible = true }.get(it) as CoroutineScope).cancel() }
        accessState().value = savedAccess
    }

    private var dark by mutableStateOf(InstrumentationRegistry.getArguments().getString("fixtureDark") == "true")
    private val large get() = InstrumentationRegistry.getArguments().getString("fixtureLarge") == "true"

    private fun screen(largeText: Boolean = large, content: @Composable () -> Unit) {
        compose.runOnIdle {
            compose.activity.enableEdgeToEdge()
            compose.activity.window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        }
        compose.setContent {
            view = LocalView.current
            val context = LocalContext.current
            val services = remember {
                VoiceServices(object : VoiceSettings { override var prompt = "" }, transport,
                    { Take(File.createTempFile("inbox-voice", ".m4a", context.cacheDir)).also { takes += it } },
                    microphonePermissionGranted = { permissionReads++; granted })
            }
            val store = remember {
                AgentStore("synthetic-no-credentials", context).also {
                    fixtureStore = it
                    state(it, "selectedTeam", Team("fixture-team", "Synthetic workspace"))
                    it.acceptMemberships(listOf(Team("fixture-team", "Synthetic workspace")))
                }
            }
            val auth = remember {
                val app = context.applicationContext as NuphosApplication
                AuthSession(app, app.tokenStore).also {
                    fixtureAuth = it
                    AuthSession::class.java.getDeclaredField("token").also { f -> f.isAccessible = true }.set(it, "synthetic-no-credentials")
                    state(it, "state", AuthSession.State.SignedIn(NuphosUser.preview))
                    AiAccess.activate("synthetic-no-credentials"); AiAccess.grant("synthetic-no-credentials")
                }
            }
            val density = LocalDensity.current
            val results = if (granted) LocalActivityResultRegistryOwner.current!! else refusing
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalDensity provides Density(density.density, if (largeText) 2f else density.fontScale),
                    LocalAgentStore provides store, LocalAuthSession provides auth, LocalVoiceServices provides services,
                    LocalActivityResultRegistryOwner provides results) {
                    Surface(Modifier.fillMaxSize()) { Column(Modifier.systemBarsPadding()) { content() } }
                }
            }
        }
    }

    private fun inbox(vararg requests: InputRequest, largeText: Boolean = large) {
        val inbox = OpenQuestions(object : OpenQuestions.Source {
            override suspend fun pending() = listOf(AgentConversation("bot-release", title = "Release Lead",
                avatar = "05-rembrandt", isOwner = true, inputRequests = requests.toList()))
            override suspend fun answer(sessionId: String, requestId: String, answer: JsonValue) { sent += requestId to answer.toString() }
            override suspend fun dismiss(sessionId: String, requestId: String, reason: String?) { sent += requestId to "dismissed" }
        })
        screen(largeText) {
            LaunchedEffect(inbox) { inbox.refresh() }
            InboxPage(inbox, rememberNavController(), allowed = { true })
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("inbox-question").fetchSemanticsNodes().isNotEmpty() }
    }
    private fun open(request: InputRequest) {
        compose.onNodeWithText(request.question, substring = true).performClick()
        compose.onNodeWithTag("inbox-detail").assertExists()
    }
    private fun openOther(request: InputRequest) {
        open(request)
        compose.onNodeWithTag("bot-question-other").performClick()
        compose.onNodeWithTag("bot-question-answer").assertExists()
    }
    private fun answer() = compose.onNodeWithTag("bot-question-answer")
    private fun microphones() = compose.onAllNodesWithContentDescription(MICROPHONE)
    private fun assertMicrophones(expected: Int) =
        assertEquals("Microphones on the page", expected, microphones().fetchSemanticsNodes().size)
    private fun record() {
        assertMicrophones(1)
        microphones()[0].performClick()
        compose.waitUntil(5_000) { takes.lastOrNull()?.recording == true }
    }
    private fun transcribe(words: String) {
        compose.onNodeWithContentDescription("Transcribe and edit").performClick()
        compose.runOnIdle { reply.complete(Transcript(words, "english")) }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-voice-bar").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun dictatedWordsFollowTheTypedOnesAndOnlySendSendsThem() {
        inbox(rollout, region)
        openOther(rollout)
        assertMicrophones(1)
        answer().performTextInput("Wait")
        capture("idle")
        record()
        compose.onNodeWithTag("composer-voice-bar").assertIsDisplayed()
        compose.onNodeWithContentDescription("Transcribe and send").assertIsDisplayed().assertIsEnabled()
        compose.onNodeWithTag("bot-question-send").assertDoesNotExist()
        capture("recording")
        transcribe("until QA signs off")
        answer().assertTextContains("Wait until QA signs off")
        assertTrue("Sent without Send", sent.isEmpty())
        capture("transcribed")
        answer().performTextReplacement("Wait until QA signs off on Friday")
        compose.onNodeWithTag("bot-question-send").performClick()
        compose.waitUntil(5_000) { sent.isNotEmpty() }
        assertEquals(listOf("q-rollout"), sent.map { it.first })
        assertTrue(sent.single().second, "Wait until QA signs off on Friday" in sent.single().second)
    }

    /** The arrow sends what was typed and said, once, when it is transcribed. */
    @Test fun theArrowSendsOnceTranscribed() {
        inbox(rollout, region)
        openOther(rollout)
        answer().performTextInput("Wait")
        record()
        compose.onNodeWithContentDescription("Transcribe and send").performClick()
        compose.waitForIdle()
        assertTrue("Sent before it was transcribed", sent.isEmpty())
        compose.runOnIdle { reply.complete(Transcript("until QA signs off", "english")) }
        compose.waitUntil(5_000) { sent.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf("q-rollout"), sent.map { it.first })
        assertTrue(sent.single().second, "Wait until QA signs off" in sent.single().second)
    }

    /** With another question of the form unanswered, the arrow only fills the field. */
    @Test fun theArrowWaitsForTheRestOfAForm() {
        inbox(plan)
        open(plan)
        compose.onAllNodesWithTag("bot-question-other")[0].performScrollTo().performClick()
        record()
        compose.onNodeWithContentDescription("Transcribe and send").performClick()
        compose.runOnIdle { reply.complete(Transcript("Not Ada", "english")) }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("bot-question-answer").fetchSemanticsNodes().isNotEmpty() }
        answer().assertTextContains("Not Ada")
        assertTrue(sent.isEmpty())
    }

    /** With the others answered, it sends the whole form, once. */
    @Test fun theArrowSendsAFormWhoseOtherQuestionsAreAnswered() {
        inbox(plan)
        open(plan)
        compose.onNodeWithText("Blog").performScrollTo().performClick()
        compose.onAllNodesWithTag("bot-question-other")[0].performScrollTo().performClick()
        record()
        compose.onNodeWithContentDescription("Transcribe and send").performClick()
        compose.runOnIdle { reply.complete(Transcript("Not Ada", "english")) }
        compose.waitUntil(5_000) { sent.isNotEmpty() }
        compose.waitForIdle()
        assertEquals(listOf("q-plan"), sent.map { it.first })
        assertTrue(sent.single().second, "Not Ada" in sent.single().second && "Blog" in sent.single().second)
    }

    /** The arrow, with a transcription that fails, one without words, and one cancelled on its way. */
    @Test fun theArrowSendsNothingWithoutATranscript() {
        inbox(rollout)
        openOther(rollout)
        answer().performTextInput("Wait")
        fun arrow() {
            reply = CompletableDeferred()
            record()
            compose.onNodeWithContentDescription("Transcribe and send").performClick()
        }
        fun assertKept() {
            compose.waitForIdle()
            answer().assertTextContains("Wait")
            assertTrue("Sent without a transcript", sent.isEmpty())
        }
        arrow()
        compose.runOnIdle { reply.completeExceptionally(VoiceFailure(0)) }
        compose.waitUntil(5_000) { shown("Voice input failed. Check your connection and try again.") }
        compose.onNodeWithText("OK").performClick()
        assertKept()
        arrow()
        compose.runOnIdle { reply.complete(Transcript("  ", "english")) }
        compose.waitUntil(5_000) { shown("No speech was detected. Your draft has not been sent.") }
        compose.onNodeWithText("OK").performClick()
        assertKept()
        arrow()
        compose.onNodeWithContentDescription("Cancel voice input").performClick()
        compose.runOnIdle { reply.complete(Transcript("private late words", "english")) }
        assertKept()
    }

    @Test fun cancelingKeepsTheTypedWords() {
        inbox(rollout)
        openOther(rollout)
        answer().performTextInput("Wait")
        record()
        compose.onNodeWithContentDescription("Cancel voice input").performClick()
        answer().assertTextContains("Wait")
        assertFalse(takes.single().recording)
        assertMicrophones(1)
        assertTrue(sent.isEmpty())
    }

    @Test fun aFailedTranscriptionKeepsTheTypedWordsAndCanBeTriedAgain() {
        inbox(rollout)
        openOther(rollout)
        answer().performTextInput("Wait")
        record()
        compose.onNodeWithContentDescription("Transcribe and edit").performClick()
        compose.runOnIdle { reply.completeExceptionally(VoiceFailure(0)) }
        compose.waitUntil(5_000) { shown("Voice input failed. Check your connection and try again.") }
        compose.onNodeWithText("OK").performClick()
        answer().assertTextContains("Wait")
        reply = CompletableDeferred()
        record()
        transcribe("for QA")
        answer().assertTextContains("Wait for QA")
        assertTrue(sent.isEmpty())
    }

    @Test fun aTeamWithoutASubscriptionHearsWhyBeforeTheMicrophoneIsTouched() =
        refused(VoiceFailure(402, "subscription_required"), "Voice input is included with a Nuphos subscription.")

    @Test fun aServerWithoutVoiceInputSaysSoBeforeTheMicrophoneIsTouched() =
        refused(VoiceFailure(503, "voice_unavailable"), "Voice input is not available on this server.")

    private fun refused(failure: VoiceFailure, explanation: String) {
        refusal = failure
        inbox(rollout)
        openOther(rollout)
        answer().performTextInput("Wait")
        assertMicrophones(1)
        microphones()[0].performClick()
        compose.waitUntil(5_000) { shown(explanation) }
        assertTrue("The microphone started recording", takes.isEmpty())
        assertEquals("Microphone access was looked up", 0, permissionReads)
        compose.onNodeWithText("OK").performClick()
        answer().assertTextContains("Wait")
        assertTrue(sent.isEmpty())
    }

    @Test fun aRefusedMicrophonePermissionIsExplained() {
        granted = false
        inbox(rollout)
        openOther(rollout)
        answer().performTextInput("Wait")
        assertMicrophones(1)
        microphones()[0].performClick()
        compose.waitUntil(5_000) { shown("Allow microphone access for Nuphos in Android Settings to use voice input.") }
        assertEquals(1, permissionRequests)
        assertTrue(takes.isEmpty())
        compose.onNodeWithText("OK").performClick()
        answer().assertTextContains("Wait")
        assertMicrophones(1)
    }

    @Test fun leavingTheQuestionStopsRecording() {
        inbox(rollout, region)
        openOther(rollout)
        record()
        compose.onNodeWithTag("inbox-back").performClick()
        compose.onNodeWithTag("inbox-detail").assertDoesNotExist()
        assertFalse("Still recording", takes.single().recording)
    }

    @Test fun closingTheTextBoxStopsRecording() {
        inbox(rollout)
        openOther(rollout)
        record()
        compose.onNodeWithTag("bot-question-other").performClick()
        answer().assertDoesNotExist()
        compose.onNodeWithTag("composer-voice-bar").assertDoesNotExist()
        assertFalse("Still recording", takes.single().recording)
    }

    /** #8843: the dismiss reason takes the text box's place, so the take ends there and its words go nowhere. */
    @Test fun dismissWhileRecordingCancelsTheTake() {
        inbox(rollout)
        openOther(rollout)
        answer().performTextInput("Wait")
        additionalOutput("other-open-light")
        compose.runOnIdle { dark = true }
        additionalOutput("other-open-dark")
        record()
        compose.onNodeWithTag("bot-question-dismiss").performClick()
        compose.onNodeWithTag("composer-voice-bar").assertDoesNotExist()
        assertFalse("Still recording", takes.single().recording)
        compose.runOnIdle { reply.complete(Transcript("private late words", "english")) }
        compose.waitForIdle()
        compose.onNodeWithTag("bot-question-dismiss-reason")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.EditableText, AnnotatedString("")))
        assertTrue("Sent by switching: $sent", sent.isEmpty())
        compose.onNodeWithTag("bot-question-other").performClick()
        answer().assertTextContains("Wait")
        compose.onNodeWithText("private late words", substring = true).assertDoesNotExist()
    }

    /** Answered with an option while the words were on their way: the next question opens, and never gets them. */
    @Test fun aLateTranscriptNeverReachesTheNextQuestion() {
        inbox(rollout, region)
        openOther(rollout)
        record()
        compose.onNodeWithContentDescription("Transcribe and edit").performClick()
        compose.onNodeWithText("Transcribing…").assertExists()
        compose.onNodeWithText("Today").performClick()
        compose.onNodeWithText("Oregon").assertExists()
        compose.onNodeWithTag("bot-question-other").performClick()
        compose.runOnIdle { reply.complete(Transcript("private late words", "english")) }
        compose.waitForIdle()
        compose.onNodeWithText("private late words", substring = true).assertDoesNotExist()
        answer().assertTextContains("")
        assertEquals(listOf("q-rollout"), sent.map { it.first })
        assertFalse("private late words" in sent.single().second)
    }

    /** A form's Send waits for the take, while it records and while it is transcribed. */
    @Test fun aFormsSendWaitsForTheTake() {
        inbox(plan)
        open(plan)
        compose.onNodeWithText("Blog").performScrollTo().performClick()
        compose.onAllNodesWithTag("bot-question-other")[0].performScrollTo().performClick()
        answer().performTextInput("Wait")
        record()
        fun send() = compose.onNodeWithTag("bot-question-send")
        send().performClick()
        compose.waitForIdle()
        assertTrue("Send left out what was being said: $sent", sent.isEmpty())
        send().assertIsNotEnabled()
        capture("form-send-held")
        compose.onNodeWithContentDescription("Transcribe and edit").performClick()
        send().performClick()
        compose.waitForIdle()
        assertTrue("Send left out what was being transcribed: $sent", sent.isEmpty())
        send().assertIsNotEnabled()
        compose.runOnIdle { reply.complete(Transcript("for QA", "english")) }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-voice-bar").fetchSemanticsNodes().isEmpty() }
        send().assertIsEnabled()
        capture("form-send-ready")
        send().performClick()
        compose.waitUntil(5_000) { sent.isNotEmpty() }
        assertEquals(listOf("q-plan"), sent.map { it.first })
        assertTrue(sent.single().second, "Wait for QA" in sent.single().second)
    }

    /** Return in another question's text box waits for the take, as Send does. */
    @Test fun returnInAnotherQuestionWaitsForTheTake() {
        inbox(plan)
        open(plan)
        repeat(2) { compose.onAllNodesWithTag("bot-question-other")[it].performScrollTo().performClick() }
        val fields = compose.onAllNodesWithTag("bot-question-answer")
        fields[0].performTextInput("Wait")
        fields[1].performTextInput("Blog")
        microphones()[0].performScrollTo().performClick()
        compose.waitUntil(5_000) { takes.lastOrNull()?.recording == true }
        // The take's bar covers the first box, so the second is the only one there.
        answer().performScrollTo().performImeAction()
        compose.waitForIdle()
        assertTrue("Return left out what was being said: $sent", sent.isEmpty())
        compose.onNodeWithContentDescription("Transcribe and edit").performScrollTo().performClick()
        answer().performScrollTo().performImeAction()
        compose.waitForIdle()
        assertTrue("Return left out what was being transcribed: $sent", sent.isEmpty())
        compose.runOnIdle { reply.complete(Transcript("for QA", "english")) }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-voice-bar").fetchSemanticsNodes().isEmpty() }
        fields[1].performScrollTo().performImeAction()
        compose.waitUntil(5_000) { sent.isNotEmpty() }
        assertEquals(listOf("q-plan"), sent.map { it.first })
        assertTrue(sent.single().second, "Wait for QA" in sent.single().second)
    }

    @Test fun eachQuestionOfAFormIsDictatedOnItsOwn() {
        inbox(plan)
        open(plan)
        repeat(2) { compose.onAllNodesWithTag("bot-question-other")[it].performScrollTo().performClick() }
        assertMicrophones(2)
        val fields = compose.onAllNodesWithTag("bot-question-answer")
        fields[0].performTextInput("Not Ada")
        fields[1].performTextInput("Our")
        microphones()[1].performScrollTo().performClick()
        compose.waitUntil(5_000) { takes.lastOrNull()?.recording == true }
        // One at a time: the other question's microphone waits.
        assertMicrophones(1)
        microphones()[0].assertIsNotEnabled()
        transcribe("forum")
        fields[0].assertTextContains("Not Ada")
        fields[1].assertTextContains("Our forum")
        assertMicrophones(2)
        microphones()[0].assertIsEnabled()
        assertEquals(1, takes.size)
        assertTrue(sent.isEmpty())
        capture("form")
    }

    /** The questions of a form share the view: only a recording keeps the screen on, whichever fields open or close. */
    @Test fun aFormLetsTheScreenTurnOffAfterRecording() {
        inbox(plan)
        open(plan)
        fun other(index: Int) = compose.onAllNodesWithTag("bot-question-other")[index].performScrollTo().performClick()
        fun screenStaysOn() = compose.runOnIdle { view.keepScreenOn }
        fun cancel() = compose.onNodeWithContentDescription("Cancel voice input").performScrollTo().performClick()
        other(0)
        record()
        assertTrue("The screen may turn off while recording", screenStaysOn())
        other(1)
        answer().assertExists()
        cancel()
        assertFalse("The screen stays on after recording", screenStaysOn())
        other(1)
        assertFalse("The screen stays on after closing the other field", screenStaysOn())
        // One field after the other.
        other(1)
        for (index in 0..1) {
            assertMicrophones(2)
            microphones()[index].performScrollTo().performClick()
            compose.waitUntil(5_000) { takes.last().recording }
            assertEquals(index + 2, takes.size)
            assertTrue("The screen may turn off while field $index records", screenStaysOn())
            cancel()
            assertFalse("The screen stays on after field $index", screenStaysOn())
        }
    }

    @Test fun microphoneAndSendFitWithLargeTextAboveTheKeyboard() {
        inbox(rollout, largeText = true)
        openOther(rollout)
        answer().performClick()
        answer().performTextInput("Wait until everyone in the team has signed off")
        compose.waitUntil(8_000) {
            compose.activity.window.decorView.rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == true
        }
        capture("large-keyboard")
        assertMicrophones(1)
        val decor = compose.activity.window.decorView
        val top = decor.height - decor.rootWindowInsets!!.getInsets(WindowInsets.Type.ime()).bottom
        val microphone = microphones()[0].assertIsDisplayed().assertHasClickAction().fetchSemanticsNode().boundsInRoot
        val send = compose.onNodeWithTag("bot-question-send").assertIsDisplayed().assertHasClickAction().fetchSemanticsNode().boundsInRoot
        assertTrue("Microphone $microphone overlaps Send $send", microphone.right <= send.left)
        assertTrue("Under the keyboard at $top: $microphone, $send", microphone.bottom <= top && send.bottom <= top)
        with(compose.density) { assertTrue("Microphone $microphone is cut off", microphone.width >= 34.dp.toPx() - 1 && microphone.height >= 34.dp.toPx() - 1) }
        record()
        for (name in listOf("Cancel voice input", "Transcribe and edit", "Transcribe and send")) compose.onNodeWithContentDescription(name).assertIsDisplayed().assertHasClickAction()
        capture("large-recording")
    }

    @Test fun aChatsQuestionCardHasNoMicrophone() {
        screen {
            Column(Modifier.padding(16.dp)) {
                BotQuestionCard(BotQuestion("bot-release", "Release Lead", rollout), onOpen = {}, onConnect = {}, onAnswer = {}, showsFrom = false)
            }
        }
        compose.onNodeWithTag("bot-question-other").performClick()
        answer().assertExists()
        assertMicrophones(0)
        compose.onNodeWithTag("bot-question-send").assertExists()
        capture("chat-card")
    }

    @Test fun credentialsAndTheDismissReasonHaveNoMicrophone() {
        inbox(signIn, rollout)
        openOther(signIn)
        assertMicrophones(0)
        compose.onNodeWithTag("inbox-back").performClick()
        open(rollout)
        compose.onNodeWithTag("bot-question-dismiss").performClick()
        compose.onNodeWithTag("bot-question-dismiss-reason").assertExists()
        assertMicrophones(0)
    }

    private fun shown(text: String) = compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()

    /** Saved to the additional test output, which CI uploads with the device test report. */
    private fun additionalOutput(name: String) {
        compose.waitForIdle()
        Thread.sleep(500)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val directory = File(instrumentation.targetContext.externalMediaDirs.first(), "additional_test_output").apply { mkdirs() }
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "inbox-voice-8843-$name.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    /** Saved under the app's files, `inbox-voice-8633/`, for the PR's screenshots. */
    private fun capture(name: String) {
        compose.waitForIdle()
        // Compose idle does not include the platform's keyboard and window transitions.
        Thread.sleep(500)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val directory = File(instrumentation.targetContext.getExternalFilesDir(null), "inbox-voice-8633").apply { mkdirs() }
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        val file = "${if (dark) "dark" else "light"}${if (large) "-large" else ""}-$name.png"
        File(directory, file).outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }

    private companion object { const val MICROPHONE = "Voice input" }
}
