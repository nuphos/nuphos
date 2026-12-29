package ai.nuphos.android.desktop

import android.view.KeyEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.width
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import androidx.compose.ui.platform.InterceptPlatformTextInput
import kotlinx.coroutines.awaitCancellation
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.R
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.*

@RunWith(AndroidJUnit4::class)
class QuestionDesktopFlowDeviceTest {
    @get:Rule val compose=createAndroidComposeRule<ComponentActivity>()
    @Suppress("UNCHECKED_CAST")
    private fun state(target:Any,name:String,value:Any?) {
        val field=target.javaClass.getDeclaredField(name+"\$delegate").also { it.isAccessible=true }
        (field.get(target) as MutableState<Any?>).value=value
    }
    @Test fun dockBrowserTabFitsThePhoneAndTapsTheDisplayedPage() = verifyDockBrowserTab()

    @Test fun dockBrowserTabMapsTapsToTheMacFrameWhenTheTabIsVisibleThere() =
        verifyDockBrowserTab(browserFrame = IntSize(640, 360))

    private fun verifyDockBrowserTab(browserFrame: IntSize? = null) = withDesktopFixture(browserFrame = browserFrame) { relay, auth, store ->
        val chat = store.session("dock-chat", "Fixture conversation")
        compose.runOnIdle { state(chat, "loaded", true) }
        var viewport = IntSize.Zero
        compose.setContent {
            val size = androidx.compose.ui.platform.LocalWindowInfo.current.containerSize
            val density = androidx.compose.ui.platform.LocalDensity.current.density
            SideEffect {
                viewport = IntSize(
                    (size.width / density).roundToInt(),
                    (size.height / density).roundToInt(),
                )
            }
            NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
                BrowserTabDesktop(chat, "page", store) {}
            } }
        }
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5_000) { take.isDisplayed() }
        val request = relay.requests.first()
        assertEquals("GET /teams/team/browser-tabs/dock-chat/page/view?w=${viewport.width}&h=${viewport.height}&binary=1 HTTP/1.1", request)
        val frame = compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_desktop_frame))
        compose.waitUntil(5_000) { frame.isDisplayed() }
        val picture = compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_desktop_picture))
        val bounds = picture.fetchSemanticsNode().boundsInRoot
        val remoteFrame = browserFrame ?: viewport
        assertEquals(remoteFrame.width.toFloat() / remoteFrame.height, bounds.width / bounds.height, 0.01f)
        take.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_trackpad)).assertDoesNotExist()

        picture.performTouchInput {
            click(androidx.compose.ui.geometry.Offset(width * 0.75f, height * 0.25f))
        }
        fun clicks() = relay.messages.mapNotNull { message ->
            val bytes = runCatching { Base64.getDecoder().decode(message) }.getOrNull()
            if (bytes?.size == 6 && bytes[0] == 5.toByte() && bytes[1] == 1.toByte()) {
                val buffer = java.nio.ByteBuffer.wrap(bytes)
                buffer.getShort(2).toInt() to buffer.getShort(4).toInt()
            } else null
        }
        compose.waitUntil(3_000) { clicks().isNotEmpty() }
        val (x, y) = clicks().single()
        assertEquals(remoteFrame.width * 0.75, x.toDouble(), 1.5)
        assertEquals(remoteFrame.height * 0.25, y.toDouble(), 1.5)

        if (browserFrame == null && androidx.test.platform.app.InstrumentationRegistry.getArguments()
                .getString("dockViewportShot") == "true"
        ) {
            val inst = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
            val file = java.io.File(checkNotNull(inst.targetContext.getExternalFilesDir(null)), "dock-mobile-viewport.png")
            val bitmap = checkNotNull(inst.uiAutomation.takeScreenshot())
            file.outputStream().use { assertTrue(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)) }
            bitmap.recycle()
        }
    }

    @Test fun fitIsLimitedToControlAndSwitchesBackToWholeDesktop() = withDesktopFixture("Nuphos Mac") { relay, auth, store ->
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            ComputerDesktopScreen("team", "computer", store, { true }) {}
        } } }
        fun resizePackets() = relay.messages.mapNotNull { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }
            .filter { it.size == 24 && it[0] == 251.toByte() }
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled(); true }.getOrDefault(false) }
        assertTrue(resizePackets().isEmpty())
        take.performClick()
        compose.waitUntil(5000) { resizePackets().isNotEmpty() }
        val packet = java.nio.ByteBuffer.wrap(resizePackets().last())
        val width = packet.getShort(2).toInt()
        val height = packet.getShort(4).toInt()
        assertTrue(width >= 64 && height >= 64)
        assertEquals(1, packet.getInt(8))
        assertEquals(width, packet.getShort(16).toInt())
        assertEquals(height, packet.getShort(18).toInt())
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.desktop_show_whole)).performClick()
        compose.waitUntil(5000) { resizePackets().any { java.nio.ByteBuffer.wrap(it).getInt(8) == 0 } }
    }

    @Test fun toolbarModifiersApplyToOnlyTheNextKeyOrClick() = withDesktopFixture { relay, auth, store ->
        openControllingDesktop(auth, store)
        val command = compose.onNodeWithText("⌘")
        val left = compose.onNodeWithText("←")
        val right = compose.onNodeWithText("→")
        command.performClick()
        left.performClick()
        right.performClick()
        compose.waitUntil(3000) { relay.inputPackets().any { it == "key:65363:up" } }
        assertEquals(listOf(
            "key:65515:down", "key:65361:down", "key:65361:up", "key:65515:up",
            "key:65363:down", "key:65363:up",
        ), relay.inputPackets().filter { it.startsWith("key:") })

        val picture = compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_desktop_picture))
        command.performClick()
        picture.performTouchInput { click(center) }
        picture.performTouchInput { click(center) }
        compose.waitUntil(3000) { relay.inputPackets().count { it == "pointer:1" } == 2 }
        compose.waitUntil(3000) { relay.inputPackets().lastOrNull() == "pointer:0" }
        assertEquals(
            listOf("key:65515:down", "pointer:1", "pointer:0", "key:65515:up", "pointer:1", "pointer:0"),
            relay.inputPackets().drop(6),
        )
    }

    @Test fun physicalKeyboardSendsKeyDownAndUpWithSoftwareKeyboardClosed() = withDesktopFixture { relay, auth, store ->
        openControllingDesktop(auth, store)
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        val instrumentation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation()
        fun send(action: Int, key: Int, modifiers: Int = 0) {
            val now = android.os.SystemClock.uptimeMillis()
            instrumentation.sendKeySync(KeyEvent(now, now, action, key, 0, modifiers))
        }
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ESCAPE)
        // Observe the press independently of its release.
        compose.waitUntil(3000) { relay.inputPackets().contains("key:65307:down") }
        assertFalse(relay.inputPackets().contains("key:65307:up"))
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ESCAPE)
        compose.onNodeWithText("⌘").performClick()
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_DPAD_LEFT)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_DPAD_LEFT)
        // The system normally intercepts Meta combinations. Exercise the
        // viewer's translation separately with a key delivered to its view.
        compose.runOnIdle {
            val view = focusedDesktopView()
            val now = android.os.SystemClock.uptimeMillis()
            assertTrue(view.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_F8, 0, KeyEvent.META_META_ON)))
            assertTrue(view.dispatchKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, KeyEvent.KEYCODE_F8, 0, 0)))
        }
        send(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_A, KeyEvent.META_CTRL_ON or KeyEvent.META_ALT_ON)
        send(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_A)
        compose.waitUntil(3000) { relay.inputPackets().contains("key:65507:up") }
        assertEquals(listOf(
            "key:65307:down", "key:65307:up",
            "key:65515:down", "key:65361:down", "key:65361:up", "key:65515:up",
            "key:65515:down", "key:65477:down", "key:65477:up", "key:65515:up",
            "key:65507:down", "key:65513:down", "key:97:down", "key:97:up", "key:65513:up", "key:65507:up",
        ), relay.inputPackets().filter { it.startsWith("key:") })
    }

    private fun focusedDesktopView(): View = WindowInspector.getGlobalWindowViews()
        .firstNotNullOf { window -> window.takeIf { it.hasWindowFocus() }?.findFocus() }

    private fun openControllingDesktop(auth: AuthSession, store: AgentStore) {
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            ComputerDesktopScreen("team", "computer", store, { true }) {}
        } } }
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled(); true }.getOrDefault(false) }
        take.performClick()
        compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_hand_back)).assertExists()
    }

    private fun QuestionRelay.inputPackets() = messages.toList().mapNotNull { message ->
        val bytes = runCatching { Base64.getDecoder().decode(message) }.getOrNull() ?: return@mapNotNull null
        when {
            bytes.size == 8 && bytes[0].toInt() == 4 -> {
                val code = java.nio.ByteBuffer.wrap(bytes).getInt(4)
                val action = if (bytes[1].toInt() == 1) "down" else "up"
                "key:$code:$action"
            }
            bytes.size == 6 && bytes[0].toInt() == 5 -> "pointer:${bytes[1]}"
            else -> null
        }
    }

    @Test fun committedTextReachesRelayWithoutTypeButton() = withDesktopFixture { relay, auth, store ->
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            ComputerDesktopScreen("team", "computer", store, { true }) {}
        } } }
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled(); true }.getOrDefault(false) }
        take.performClick()
        val keyboard = compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_desktop_type_on))
        keyboard.performClick()
        val field = compose.onNode(hasSetTextAction())
        field.performTextInput("ab")
        field.performTextInput("中文")
        fun received() = relay.messages.toList().mapNotNull { message ->
            val bytes = runCatching { Base64.getDecoder().decode(message) }.getOrNull()
            if (bytes?.size == 8 && bytes[0].toInt() == 4 && bytes[1].toInt() == 1)
                java.nio.ByteBuffer.wrap(bytes).getInt(4) else null
        }
        compose.waitUntil(3000) { received().size >= 4 }
        assertEquals(listOf(97, 98, 0x01004e2d, 0x01006587), received())
        // Inject consecutive hardware events without waiting for Compose between keys.
        val burst = "M5LiveWindow29".repeat(3)
        val automation = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation
        android.os.ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand("input text $burst")).use {
            it.readBytes()
        }
        compose.waitUntil(5000) { received().size >= 4 + burst.length }
        assertEquals(burst.map { it.code }, received().drop(4))
        field.performTextInput("x".repeat(100))
        compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_hand_back)).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
        compose.waitUntil(3000) { relay.messages.any { it.contains("agent") } }
        field.assertDoesNotExist()
        take.performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.OnClick)
        keyboard.performClick()
        compose.onNode(hasSetTextAction()).performTextInput("z")
        compose.waitUntil(3000) { received().lastOrNull() == 122 }
        assertTrue(received().count { it == 120 } < 100)
    }

    @Test fun imeCompositionStaysLocalUntilTextIsCommitted() = withDesktopFixture { relay, auth, store ->
        var editor by mutableStateOf<InputConnection?>(null)
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            // Drive the actual editor connection without competing with the system IME.
            InterceptPlatformTextInput(
                interceptor = remember {
                    androidx.compose.ui.platform.PlatformTextInputInterceptor { request, _ ->
                        editor = request.createInputConnection(EditorInfo())
                        try { awaitCancellation() } finally { editor = null }
                    }
                },
            ) {
                ComputerDesktopScreen("team", "computer", store, { true }) {}
            }
        } } }
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled(); true }.getOrDefault(false) }
        take.performClick()
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_desktop_type_on)).performClick()
        compose.waitUntil(3000) { editor != null }
        val field = compose.onNode(hasSetTextAction())
        fun keyDowns() = relay.inputPackets().filter { it.endsWith(":down") }
        var expected = emptyList<String>()
        for ((draft, committed) in listOf("zhong" to "中文", "にほん" to "日本")) {
            compose.runOnIdle { assertTrue(checkNotNull(editor).setComposingText(draft, 1)) }
            field.assertTextContains(draft)
            assertEquals(expected, keyDowns())
            compose.runOnIdle { assertTrue(checkNotNull(editor).commitText(committed, 1)) }
            expected = expected + committed.map { "key:${0x01000000 or it.code}:down" }
            compose.waitUntil(3000) { keyDowns().size >= expected.size }
            assertEquals(expected, keyDowns())
        }
        val phrase = "Voice fixture"
        compose.runOnIdle { assertTrue(checkNotNull(editor).commitText(phrase, 1)) }
        expected = expected + phrase.map { "key:${it.code}:down" }
        compose.waitUntil(3000) { keyDowns().size >= expected.size }
        assertEquals(expected, keyDowns())
    }

    @Test fun computerDesktopControlsStayVisibleInLandscape() = withDesktopFixture { relay, auth, store ->
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            ComputerDesktopScreen("team", "computer", store, { true }) {}
        } } }
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled(); true }.getOrDefault(false) }
        take.assertIsDisplayed().performTouchInput { click(center) }
        val back = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_hand_back))
        compose.waitUntil(3000) { relay.messages.any { it.contains("human") } }
        back.assertIsDisplayed().performTouchInput { click(center) }
        compose.waitUntil(3000) { relay.messages.any { it.contains("agent") } }
        take.assertIsDisplayed()
    }

    @Test fun previewIsReadOnlyThenTakeoverAndCloseReturnToPreview() = withDesktopFixture { relay, auth, store ->
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            Column { QuestionDesktop(teamId="team",sessionId="chat",display=0,device="mac-2",store=store) }
        } } }
        val take=compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled();true }.getOrDefault(false) }
        assertEquals(1,relay.requests.size)
        assertTrue(relay.requests.first().startsWith("GET /teams/team/runtime-desktop/chat/0?device=mac-2&binary=1 "))
        val picture=compose.activity.getString(R.string.shell_desktop_picture)
        compose.onNodeWithContentDescription(picture).performTouchInput { click(center) }
        fun pointer(text:String)=runCatching { Base64.getDecoder().decode(text) }.getOrNull()?.let { it.size==6 && it[0].toInt()==5 }==true
        assertFalse(relay.messages.any(::pointer))
        take.performClick()
        val handback=compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_hand_back))
        compose.waitUntil(5000) { runCatching { handback.assertExists();true }.getOrDefault(false) }
        compose.waitUntil(3000) { relay.messages.any { it.contains("human") } }
        assertTrue(relay.requests.all { it.startsWith("GET /teams/team/runtime-desktop/chat/0?device=mac-2&binary=1 ") })
        compose.onNodeWithContentDescription(picture).performTouchInput { click(center) }
        compose.waitUntil(3000) { relay.messages.any(::pointer) }
        compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_close)).performClick()
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled();true }.getOrDefault(false) }
        compose.waitUntil(3000) { relay.messages.any { it.contains("agent") } }
        val sent=relay.messages.toList()
        val returned=sent.indexOfFirst { it.contains("agent") }
        assertTrue("Closing releases the pointer before handing back",returned>0 && pointer(sent[returned-1]) && Base64.getDecoder().decode(sent[returned-1])[1].toInt()==0)
        assertTrue(relay.requests.size>=3)
    }

    /** The card's own computer, not the display number alone: display numbers are per computer. */
    @Test fun aComputerCardWatchesTheComputerItNames() = withDesktopFixture { relay, auth, store ->
        val question = BotQuestion(
            sessionId = "chat",
            title = "Staging sign-in",
            request = InputRequest(
                id = "ask-1",
                category = "computer",
                question = "Sign in on the staging dashboard, then hand it back.",
                desktop = ComputerDesktop(deviceId = "mac-2", display = 0, title = "Studio MacBook"),
            ),
        )
        compose.setContent { NuphosTheme { CompositionLocalProvider(
            LocalAuthSession provides auth,
            ai.nuphos.android.ui.LocalAgentStore provides store,
        ) {
            Column {
                ai.nuphos.android.ui.chats.BotQuestionCard(question, onOpen = {}, onAnswer = {}, onConnect = {})
            }
        } } }
        compose.onNodeWithText("Studio MacBook").assertIsDisplayed()
        compose.waitUntil(5000) { relay.requests.isNotEmpty() }
        val first = relay.requests.first()
        assertTrue(first, first.startsWith("GET /teams/team/runtime-desktop/chat/0?device=mac-2&binary=1 "))
    }

    /** #8815: the card itself says why the computer refused, and Try again asks it once more. */
    @Test fun aComputerCardSaysWhyTheComputerRefused() = withDesktopFixture { relay, auth, store ->
        relay.refusal = "Screen%20Recording%20isn%E2%80%99t%20allowed%20for%20Nuphos%20yet."
        compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) {
            Column { QuestionDesktop(teamId="team",sessionId="chat",display=0,device="mac-2",store=store) }
        } } }
        val retry = compose.onNodeWithText(compose.activity.getString(R.string.try_again))
        compose.waitUntil(5000) { runCatching { retry.assertIsDisplayed();true }.getOrDefault(false) }
        val reason = compose.onNodeWithText("Screen Recording isn’t allowed for Nuphos yet.")
        reason.assertIsDisplayed()
        relay.refusal = null
        retry.performClick()
        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        compose.waitUntil(5000) { runCatching { take.assertIsEnabled();true }.getOrDefault(false) }
        reason.assertDoesNotExist()
    }

    @Test fun conversationDesktopMovesBesideChatWithoutReconnecting() = withDesktopFixture { relay, auth, store ->
        val chat = store.session("wide-chat", "Fixture conversation")
        compose.runOnIdle {
            state(chat, "loaded", true)
            state(chat, "runtimeObservation", RuntimeObservation(
                JsonValue.Obj(mapOf("canOpenDesktop" to JsonValue.Bool(true))), RuntimeObservation.now(),
            ))
        }
        val expanded = mutableStateOf(false)
        val opened = mutableStateOf(true)
        compose.setContent {
            val actual = androidx.compose.ui.platform.LocalDensity.current
            val screen = androidx.compose.ui.platform.LocalConfiguration.current.screenWidthDp
            // Give the small CI emulator enough logical space to exercise both window widths.
            val testDensity = androidx.compose.ui.unit.Density(actual.density * minOf(1f, screen / 700f))
            CompositionLocalProvider(androidx.compose.ui.platform.LocalDensity provides testDensity, LocalAuthSession provides auth) {
                NuphosTheme {
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.width(if (expanded.value) 680.dp else 400.dp)) {
                        ConversationDesktopLayout(chat, store, opened.value, onClose = { opened.value = false }) {
                            androidx.compose.material3.Text("Fixture conversation")
                        }
                    }
                }
            }
        }

        val take = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_take_over))
        val handBack = compose.onNodeWithText(compose.activity.getString(R.string.shell_desktop_hand_back))
        val close = compose.onNodeWithContentDescription(compose.activity.getString(R.string.shell_close))
        compose.waitUntilExactlyOneExists(hasText(compose.activity.getString(R.string.shell_desktop_take_over)), timeoutMillis = 5_000)
        compose.onAllNodes(isDialog()).assertCountEquals(1)
        take.performClick()
        compose.waitUntil(3_000) { relay.messages.any { it.contains("human") } }
        val requests = relay.requests.toList()
        assertEquals(2, requests.size)

        compose.runOnIdle { expanded.value = true }
        compose.onAllNodes(isDialog()).assertCountEquals(0)
        compose.onNodeWithText("Fixture conversation").assertIsDisplayed()
        handBack.assertIsDisplayed()
        assertEquals(requests, relay.requests.toList())

        compose.runOnIdle { expanded.value = false }
        compose.onAllNodes(isDialog()).assertCountEquals(1)
        handBack.assertIsDisplayed()
        assertEquals(requests, relay.requests.toList())

        compose.runOnIdle { expanded.value = true }
        close.performClick()
        compose.waitUntil(3_000) { relay.messages.any { it.contains("agent") } }
        close.assertDoesNotExist()
        compose.onNodeWithText("Fixture conversation").assertIsDisplayed()
    }

    private fun withDesktopFixture(
        name: String = "",
        browserFrame: IntSize? = null,
        test: (QuestionRelay, AuthSession, AgentStore) -> Unit,
    ) {
        QuestionRelay(name, browserFrame).use { relay ->
            val token="desktop-flow-"+System.nanoTime()
            val app=compose.activity.application as NuphosApplication
            val auth=AuthSession(app,app.tokenStore)
            val store=AgentStore(token,compose.activity)
            val access=AiAccess::class.java.getDeclaredField("state").also { it.isAccessible=true }.get(AiAccess) as MutableState<*>
            val previous=access.value
            BackendOrigin.bind(token,relay.url)
            try {
                compose.runOnIdle {
                    AiAccess.activate(token); AiAccess.grant(token)
                    AuthSession::class.java.getDeclaredField("token").also { it.isAccessible=true }.set(auth,token)
                    state(auth,"state",AuthSession.State.SignedIn(NuphosUser("fixture","fixture@example.invalid","Fixture")))
                    state(store,"selectedTeam",Team("team","Fixture"))
                }
                test(relay, auth, store)
            } catch (failure: Throwable) {
                println("Fixture requests: "+relay.requests.toList())
                println(compose.onAllNodes(isRoot()).printToString())
                throw failure
            } finally {
                compose.runOnIdle {
                    compose.activity.setContent { }
                    @Suppress("UNCHECKED_CAST")
                    (access as MutableState<Any?>).value=previous
                }
            }
        }
    }
}

private class QuestionRelay(private val name: String, private val browserFrame: IntSize?) : AutoCloseable {
    private val server = ServerSocket(0, 4, InetAddress.getByName("127.0.0.1"))
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    private val pool = Executors.newFixedThreadPool(2) { r -> Thread(r, "desktop-input-fixture").apply { isDaemon = true } }
    val messages = LinkedBlockingQueue<String>()
    val requests = LinkedBlockingQueue<String>()
    /** Why connections are refused while set, percent-encoded as the backend sends it. */
    @Volatile var refusal: String? = null
    val url = "http://127.0.0.1:${server.localPort}"
    init { pool.execute { while (!server.isClosed) {
        val socket = try { server.accept() } catch (_: Exception) { break }
        sockets += socket
        pool.execute { handle(socket) }
    } } }
    private fun handle(socket: Socket) {
        try { socket.use {
            val input = socket.getInputStream(); val output = socket.getOutputStream()
            fun line(): String {
                val bytes = java.io.ByteArrayOutputStream()
                while (true) { val b = input.read(); if (b < 0) throw java.io.EOFException(); if (b == 10) break; bytes.write(b) }
                return bytes.toString("US-ASCII").trimEnd('\r')
            }
            val request = line(); requests.add(request); val headers = mutableMapOf<String, String>()
            while (true) { val l = line(); if (l.isEmpty()) break; headers[l.substringBefore(':').lowercase()] = l.substringAfter(':').trim() }
            if (request.startsWith("POST")) {
                repeat(headers["content-length"]?.toInt() ?: 0) { input.read() }
                val body = "{\"display\":1}"
                output.write("HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray()); output.flush()
            } else if (refusal != null) {
                output.write("HTTP/1.1 409 Conflict\r\nX-Nuphos-Refusal: $refusal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray()); output.flush()
            } else {
                val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((headers.getValue("sec-websocket-key") + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray()))
                output.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
                val browser = request.contains("/browser-tabs/")
                val uri = android.net.Uri.parse(request.substringAfter(' ').substringBefore(' '))
                val width = if (browser) browserFrame?.width ?: uri.getQueryParameter("w")?.toIntOrNull() ?: 390 else 2
                val height = if (browser) browserFrame?.height ?: uri.getQueryParameter("h")?.toIntOrNull() ?: 844 else 1
                val pixels = if (browser) {
                    // Four solid sections make the fitted page and tap quadrant visible.
                    ByteArray(width * height * 4) { offset ->
                        val pixel = offset / 4
                        val x = pixel % width
                        val y = pixel / width
                        when (offset % 4) {
                            0 -> if (x < width / 2) 180.toByte() else 237.toByte()
                            1 -> if (y < height / 2) 207.toByte() else 145.toByte()
                            2 -> if (x < width / 2) 220.toByte() else 101.toByte()
                            else -> 0
                        }
                    }
                } else byteArrayOf(0, 0, (-1).toByte(), 0, 0, (-1).toByte(), 0, 0)
                val data = "RFB 003.008\n".toByteArray() + byteArrayOf(1, 1) + RfbProtocol.be32(0) +
                    RfbProtocol.be16(width) + RfbProtocol.be16(height) + ByteArray(16) + RfbProtocol.be32(name.toByteArray().size) + name.toByteArray() +
                    byteArrayOf(0, 0, 0, 1) + RfbProtocol.be16(0) + RfbProtocol.be16(0) +
                    RfbProtocol.be16(width) + RfbProtocol.be16(height) + RfbProtocol.be32(0) + pixels
                // Like the backend: a viewer that asks for binary gets the bytes as they are.
                val binary = uri.getQueryParameter("binary") == "1"
                val frame = if (binary) data else Base64.getEncoder().encode(data)
                val length = when {
                    frame.size < 126 -> byteArrayOf(frame.size.toByte())
                    frame.size <= 65535 -> byteArrayOf(126) + RfbProtocol.be16(frame.size)
                    else -> byteArrayOf(127) + ByteArray(4) + RfbProtocol.be32(frame.size)
                }
                output.write(byteArrayOf((if (binary) 0x82 else 0x81).toByte()) + length + frame); output.flush()
                fun byte(): Int = input.read().also { if (it < 0) throw java.io.EOFException() }
                while (true) {
                    val opcode = byte() and 15; val header = byte(); var length = header and 127
                    if (length == 126) length = (byte() shl 8) or byte()
                    require(length <= 65535)
                    val mask = if (header and 128 != 0) ByteArray(4) { byte().toByte() } else ByteArray(0)
                    val body = ByteArray(length) { index -> (byte() xor if (mask.isEmpty()) 0 else mask[index % 4].toInt()).toByte() }
                    if (opcode == 8) break
                    if (opcode == 1) messages.put(body.toString(Charsets.UTF_8))
                }
            }
        } } catch (_: Exception) { } finally { sockets -= socket }
    }
    override fun close() { server.close(); sockets.forEach { runCatching { it.close() } }; pool.shutdownNow() }
}
