package ai.nuphos.android

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.SessionConfigState
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.PermissionMode
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ModelSettingsStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.voice.DEFAULT_WHISPER_PROMPT
import ai.nuphos.android.voice.LocalVoiceServices
import ai.nuphos.android.voice.Transcript
import ai.nuphos.android.voice.VoiceServices
import ai.nuphos.android.voice.VoiceSettings
import ai.nuphos.android.voice.VoiceTake
import ai.nuphos.android.voice.WhisperTransport
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * Verifies Task Composer iOS parity: the one settings chip and its popover (#7494), Capsule (`CircleShape`) controls,
 * hiding controls & bottom bar during voice recording, active input/attachments layout, and
 * `followsBot` / `unsupported` gating. Synthetic fixture only — no production data or network.
 */
@RunWith(AndroidJUnit4::class)
class TaskComposerParityDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val dark get() = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true"
    private val captureEnabled get() = InstrumentationRegistry.getArguments().getString("captureWave2c") == "true"
    private lateinit var savedAccess: Any
    private var fixtureStore: AgentStore? = null
    private var fixtureAuth: AuthSession? = null

    @Suppress("UNCHECKED_CAST")
    private fun accessState() =
        AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>

    @Suppress("UNCHECKED_CAST")
    private fun setState(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField(name + "$" + "delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }

    @Before fun isolate() { savedAccess = accessState().value }

    @After fun restore() {
        fixtureStore?.disposeForConsent()
        fixtureAuth?.let { (AuthSession::class.java.getDeclaredField("scope").also { f -> f.isAccessible = true }.get(it) as CoroutineScope).cancel() }
        accessState().value = savedAccess
    }

    private fun sampleJpeg(): ByteArray {
        val bmp = Bitmap.createBitmap(160, 160, Bitmap.Config.ARGB_8888)
        bmp.eraseColor(android.graphics.Color.rgb(47, 79, 127))
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.JPEG, 85, out)
        bmp.recycle()
        return out.toByteArray()
    }

    private fun modelConfig(fast: String = "off", status: String = "ready") = SessionConfigState(
        status = status,
        options = if (status == "unsupported") emptyList() else listOf(
            SessionConfigState.Option(
                "model",
                "Model",
                "model",
                "claude-sonnet-4-6",
                listOf(SessionConfigState.Choice("claude-sonnet-4-6", "Sonnet 4.6")),
            ),
            SessionConfigState.Option(
                "fast",
                "Fast",
                "fast",
                fast,
                listOf(
                    SessionConfigState.Choice("off", "Off"),
                    SessionConfigState.Choice("on", "On"),
                ),
            ),
        ),
    )

    private fun renderComposer(
        suggestion: String? = null,
        isStreaming: Boolean = false,
        followsBot: Boolean = false,
        agentEnabled: Boolean = true,
        onChooseAgent: (() -> Unit)? = {},
        onStop: (() -> Unit)? = null,
        fast: String = "off",
        modelStatus: String = "ready",
        recalledFiles: List<ComposerAttachment> = emptyList(),
    ) {
        compose.setContent {
            val context = LocalContext.current
            val view = LocalView.current
            val isDark = dark
            SideEffect {
                val window = (view.context as? android.app.Activity)?.window ?: return@SideEffect
                WindowCompat.getInsetsController(window, view).apply {
                    isAppearanceLightStatusBars = !isDark
                    isAppearanceLightNavigationBars = !isDark
                }
            }
            val store = remember {
                AgentStore("synthetic-no-credentials", context).also {
                    fixtureStore = it
                    setState(it, "selectedTeam", Team("fixture-team", "Synthetic workspace"))
                    it.acceptMemberships(listOf(Team("fixture-team", "Synthetic workspace")))
                }
            }
            val auth = remember {
                val app = context.applicationContext as NuphosApplication
                AuthSession(app, app.tokenStore).also {
                    fixtureAuth = it
                    AuthSession::class.java.getDeclaredField("token").also { f -> f.isAccessible = true }.set(it, "synthetic-no-credentials")
                    setState(it, "state", AuthSession.State.SignedIn(NuphosUser.preview))
                    AiAccess.activate("synthetic-no-credentials")
                    AiAccess.grant("synthetic-no-credentials")
                }
            }
            val settings = remember(fast, modelStatus) {
                ModelSettingsStore(
                    isCurrent = { true },
                    writable = { true },
                    streaming = { false },
                    read = { modelConfig(fast = fast, status = modelStatus) },
                    write = { _, _ -> modelConfig(fast = fast, status = modelStatus) },
                )
            }
            LaunchedEffect(settings) { settings.refresh() }
            val voiceServices = remember {
                VoiceServices(
                    settings = object : VoiceSettings { override var prompt = DEFAULT_WHISPER_PROMPT },
                    transport = object : WhisperTransport {
                        override suspend fun transcribe(file: File, token: String, teamId: String, prompt: String) =
                            CompletableDeferred<Transcript>().await()
                    },
                    newTake = {
                        object : VoiceTake {
                            private var file: File? = null
                            override fun start() { file = File.createTempFile("wave2c-voice", ".m4a", context.cacheDir).apply { writeText("audio") } }
                            override fun level() = 0.65f
                            override fun stop() = requireNotNull(file)
                            override fun cancel() { file?.delete() }
                        }
                    },
                    microphonePermissionGranted = { true },
                )
            }
            val selection = remember {
                CredentialSelection(ids = mapOf("awsRoleIds" to setOf("aws-1"), "deviceIds" to setOf("mac-1")))
            }
            NuphosTheme(darkTheme = isDark) {
                CompositionLocalProvider(
                    LocalAgentStore provides store,
                    LocalAuthSession provides auth,
                    LocalVoiceServices provides voiceServices,
                ) {
                    Surface(Modifier.fillMaxSize(), color = LocalChatCanvas.current) {
                        Column(Modifier.fillMaxSize().systemBarsPadding()) {
                            Spacer(Modifier.weight(1f))
                            ChatComposer(
                                isStreaming = isStreaming,
                                onSend = { false },
                                onStop = onStop,
                                showControls = true,
                                taskComposer = true,
                                followsBot = followsBot,
                                agentProvider = "claude-code",
                                agentLabel = "Claude Code · MacBook Pro",
                                agentDescription = "Switch runtime, Claude Code · MacBook Pro",
                                agentEnabled = agentEnabled,
                                onChooseAgent = onChooseAgent,
                                modelSettings = settings,
                                selection = selection,
                                mode = PermissionMode.Auto,
                                promptSuggestion = { suggestion },
                                recalledFiles = recalledFiles,
                            )
                        }
                    }
                }
            }
        }
    }

    private fun capture(name: String) {
        if (!captureEnabled) return
        compose.waitForIdle()
        Thread.sleep(450)
        instrumentation.waitForIdleSync()
        val dir = File(instrumentation.targetContext.getExternalFilesDir(null), "wave2c-after").apply { mkdirs() }
        val bitmap = instrumentation.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        val mode = if (dark) "dark" else "light"
        File(dir, "$mode-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    private fun waitForModel() = compose.waitUntil(5_000) {
        compose.onAllNodesWithText("Sonnet 4.6", substring = true).fetchSemanticsNodes().isNotEmpty()
    }

    @Test fun openTaskSettingsChipAndPopoverAndSuggestion() {
        var runtimeTaps = 0
        renderComposer(
            suggestion = "Run the unit tests and summarize failures",
            onChooseAgent = { runtimeTaps++ },
        )
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        waitForModel()
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.waitForIdle()

        // iOS #7494: one chip for the runtime and the model, in place of a chip per setting.
        val chip = compose.onNodeWithTag("composer-settings").assertIsDisplayed()
            .assert(hasContentDescription("Composer settings"))
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Claude Code · MacBook Pro · Sonnet 4.6"))
        val maxPillHeightPx = with(compose.density) { 36.dp.toPx() }
        assertTrue("Settings pill stays compact like iOS ComposerChip", chip.fetchSemanticsNode().boundsInRoot.height <= maxPillHeightPx)
        listOf("composer-chip-runtime", "composer-chip-model", "composer-chip-credentials", "composer-chip-computers", "composer-chip-mode")
            .forEach { compose.onNodeWithTag(it).assertDoesNotExist() }
        compose.onNodeWithTag("composer-suggestion-chip").assertIsDisplayed()
        capture("01-chips")

        compose.openComposerSettings()
        val order = listOf("runtime", "model", "fast", "permissions", "credentials", "computers").map {
            compose.onNodeWithTag("composer-setting-$it").assertIsDisplayed().fetchSemanticsNode().boundsInRoot.top
        }
        assertEquals("Rows follow iOS: Runtime, Model, Fast, Permissions, Credentials, Computers", order.sorted(), order)
        compose.onNodeWithTag("composer-setting-credentials").assertTextContains("1")
        compose.onNodeWithTag("composer-setting-computers").assertTextContains("1")
        compose.onNodeWithTag("composer-setting-permissions").assertTextContains(PermissionMode.Auto.title)
        compose.onNodeWithContentDescription("Switch runtime, Claude Code · MacBook Pro").assertIsDisplayed()
        capture("01b-settings")

        // A row that opens something closes the popover first.
        compose.onNodeWithTag("composer-setting-runtime").performClick()
        // It opens once the sheet has slid away.
        compose.waitUntil(5_000) { runtimeTaps == 1 }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-setting-runtime").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun activeDraftAttachmentsAndStreamingControlsSpacing() {
        val attachments = listOf(
            ComposerAttachment(id = "att-img", name = "screenshot.jpg", kind = ComposerAttachment.Kind.Image(sampleJpeg())),
            ComposerAttachment(id = "att-pdf", name = "deploy-notes.pdf", kind = ComposerAttachment.Kind.File("pdf".toByteArray(), "application/pdf")),
        )
        renderComposer(
            isStreaming = true,
            agentEnabled = false,
            fast = "on",
            onStop = {},
            recalledFiles = attachments,
        )
        compose.onNodeWithContentDescription("Queue a message")
            .performClick()
            .performTextInput("Check the rollout logs\nand compare with iOS composer.")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        waitForModel()
        compose.waitForIdle()

        // As on iOS, the chip still opens while a turn runs; only its Runtime row is disabled.
        compose.openComposerSettings()
        compose.onNodeWithTag("composer-setting-runtime").assertIsDisplayed().assertIsNotEnabled()
        compose.onNodeWithTag("composer-setting-fast").assertTextContains("On")
        androidx.test.espresso.Espresso.pressBack()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-setting-runtime").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithText("PDF").assertIsDisplayed()
        val stopBounds = compose.onNodeWithContentDescription("Stop").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val queueBounds = compose.onNodeWithContentDescription("Queue message").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val minGapPx = with(compose.density) { 4.dp.toPx() }
        assertTrue("Stop and Queue keep iOS 6dp gap", queueBounds.left - stopBounds.right >= minGapPx)
        capture("02-active")
    }

    @Test fun voiceRecordingHidesBottomBarAndControlsAndRestoresOnCancel() {
        renderComposer()
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick().performTextInput("Existing draft")
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.waitForIdle()
        compose.onNodeWithTag("composer-controls-row").assertIsDisplayed()
        compose.onNodeWithTag("composer-bottom-bar").assertIsDisplayed()

        compose.onNodeWithContentDescription("Voice input").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Cancel voice input").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()

        compose.onNodeWithTag("composer-voice-bar").assertIsDisplayed()
        compose.onNodeWithTag("composer-controls-row").assertDoesNotExist()
        compose.onNodeWithTag("composer-bottom-bar").assertDoesNotExist()
        compose.onNodeWithContentDescription("Photos").assertDoesNotExist()
        compose.onNodeWithContentDescription("Files").assertDoesNotExist()
        compose.onNodeWithContentDescription("Paste").assertDoesNotExist()
        compose.onNodeWithContentDescription("Voice input").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
        Thread.sleep(500)
        capture("03-recording")

        compose.onNodeWithContentDescription("Cancel voice input").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Ask Nuphos anything").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Ask Nuphos anything").assertTextContains("Existing draft")
        compose.onNodeWithTag("composer-controls-row").assertIsDisplayed()
        compose.onNodeWithTag("composer-bottom-bar").assertIsDisplayed()
    }

    @Test fun collapsedVoiceRecordingHidesTrailingMicAndSend() {
        renderComposer()
        compose.onNodeWithContentDescription("Voice input").assertIsDisplayed().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Cancel voice input").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-voice-bar").assertIsDisplayed()
        compose.onNodeWithContentDescription("Voice input").assertDoesNotExist()
        compose.onNodeWithContentDescription("Send").assertDoesNotExist()
    }

    @Test fun followsBotKeepsRuntimeAndModelRowsAndHidesOwnSelection() {
        renderComposer(followsBot = true)
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        waitForModel()
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.openComposerSettings()
        compose.onNodeWithTag("composer-setting-runtime").assertIsDisplayed().assertIsEnabled()
        compose.onNodeWithTag("composer-setting-model").assertIsDisplayed()
        compose.onNodeWithTag("composer-setting-permissions").assertDoesNotExist()
        compose.onNodeWithTag("composer-setting-credentials").assertDoesNotExist()
        compose.onNodeWithTag("composer-setting-computers").assertDoesNotExist()
    }

    @Test fun unsupportedModelConfigHidesModelRow() {
        renderComposer(modelStatus = "unsupported")
        compose.onNodeWithContentDescription("Ask Nuphos anything").performClick()
        androidx.test.espresso.Espresso.closeSoftKeyboard()
        compose.waitForIdle()
        compose.onNodeWithTag("composer-settings")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Claude Code · MacBook Pro"))
        compose.openComposerSettings()
        compose.onNodeWithTag("composer-setting-runtime").assertIsDisplayed()
        compose.onNodeWithTag("composer-setting-model").assertDoesNotExist()
        compose.onNodeWithTag("composer-setting-fast").assertDoesNotExist()
    }
}
