package ai.nuphos.android

import androidx.compose.foundation.layout.*
import androidx.compose.material3.Surface
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AttachmentRetention
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ChatComposer
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import org.junit.*
import java.io.File

/** Actual composer, synthetic identity and the repository's own two-second clip. No network Send or real account. */
class ComposerVideoAttachmentFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private lateinit var auth: AuthSession
    private lateinit var store: AgentStore
    private lateinit var savedAccess: Any
    private lateinit var directory: File
    private val token = "synthetic-composer-video"
    private val team = Team("video-team", "Synthetic workspace")
    private val clip: ByteArray = inst.context.assets.open("clip.mp4").use { it.readBytes() }
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any>
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, value: Any) {
        (target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }.get(target) as MutableState<Any>).value = value
    }

    @Before fun setup() {
        val context = inst.targetContext
        val app = context.applicationContext as NuphosApplication
        savedAccess = accessState().value
        auth = AuthSession(app, app.tokenStore)
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        state(auth, "state", AuthSession.State.SignedIn(NuphosUser.preview))
        AiAccess.activate(token); AiAccess.grant(token)
        store = AgentStore(token, context)
        state(store, "selectedTeam", team)
        store.acceptMemberships(listOf(team))
        directory = File(context.cacheDir, "composer-video-fixture").apply { deleteRecursively(); mkdirs() }
    }
    @After fun cleanup() {
        store.disposeForConsent()
        (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
        accessState().value = savedAccess
        directory.deleteRecursively()
    }

    /** A picked file as the composer retains it: an app-owned copy with the picker's type. */
    private fun retained(name: String, mime: String, bytes: ByteArray) =
        AttachmentRetention(directory).retain(emptyList(), listOf(AttachmentRetention.Input(name, mime, bytes.size.toLong()) { bytes.inputStream() })).single()

    private fun render(files: List<ComposerAttachment>) {
        compose.setContent {
            CompositionLocalProvider(LocalAuthSession provides auth, LocalAgentStore provides store) {
                NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.systemBarsPadding()) {
                            Spacer(Modifier.weight(1f))
                            ChatComposer(isStreaming = false, recalledFiles = files, onSend = { false })
                        }
                    }
                }
            }
        }
    }

    @Test fun pickedVideoShowsItsFirstFrameInsteadOfAFileCard() {
        render(listOf(retained("Beach walk.mp4", "video/mp4", clip)))
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-video-frame").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-video-frame").assertIsDisplayed()
        compose.onNodeWithText("MP4").assertDoesNotExist()
    }

    @Test fun unreadableVideoKeepsTheVideoTileWithoutAFrame() {
        render(listOf(retained("Broken clip.mp4", "video/mp4", "not a video".toByteArray())))
        compose.onNodeWithTag("composer-video").assertIsDisplayed()
        // The frame read finishes off the main thread; when it fails the tile stays black, as on iOS.
        Thread.sleep(1_000)
        compose.onNodeWithTag("composer-video").assertIsDisplayed()
        compose.onNodeWithTag("composer-video-frame").assertDoesNotExist()
        compose.onNodeWithText("MP4").assertDoesNotExist()
    }
}
