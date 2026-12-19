package ai.nuphos.android

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.*
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assume.assumeTrue

/** Actual Compose controls with synthetic sessions, blocked HTTP, and deferred acknowledgements. */
@RunWith(AndroidJUnit4::class)
class RuntimeSheetFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private data class Recorded(val method: String, val path: String, val body: JsonValue)
    private val requests = CopyOnWriteArrayList<Recorded>()
    private lateinit var session: ChatSession
    private var savedAccess: Any? = null
    private val fixtureToken = "synthetic-no-credentials"
    @Suppress("UNCHECKED_CAST") private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    private val assistant = ChatMessage(id = "ui-assistant", role = ChatMessage.Role.Assistant,
        parts = listOf(ChatPart.Text(text = "Synthetic runtime history")))
    private val chats get() = requests.filter { it.path == "/agent/chat" && it.method == "POST" }

    private var gate = java.util.concurrent.CountDownLatch(1)
    @Volatile private var catalogStatus = 200
    @Volatile private var catalogBody = """{"runtimes":[{"id":"cloud","provider":"codex","label":"Synthetic Cloud","status":"active","kind":"external"},{"id":"local","provider":"codex","label":"Synthetic Computer","status":"active","kind":"local","local":{"online":true}}]}"""

    /** Served for `/agent/devices` when set; otherwise that read fails like other polling. */
    @Volatile private var devicesBody: String? = null
    /** Served for the Task's `/model-config` when set; otherwise that read fails like other polling. */
    @Volatile private var modelConfigBody: String? = null

    @Before fun blockNetwork() {
        compose.runOnIdle {
            savedAccess = accessState().value
            AiAccess.activate(fixtureToken)
            AiAccess.grant(fixtureToken)
        }
        val mock = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val buffer = okio.Buffer()
            request.body?.writeTo(buffer)
            requests += Recorded(request.method, request.url.encodedPath, JsonValue.parse(buffer.readUtf8()) ?: JsonValue.Null)
            if (request.url.encodedPath.endsWith("/agent-runtimes")) {
                check(gate.await(10, java.util.concurrent.TimeUnit.SECONDS)) { "Synthetic catalog gate timed out" }
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(catalogStatus).message("fixture").body(catalogBody.toResponseBody(Http.jsonMedia)).build()
            }
            devicesBody?.takeIf { request.url.encodedPath == "/agent/devices" }?.let {
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture").body(it.toResponseBody(Http.jsonMedia)).build()
            }
            modelConfigBody?.takeIf { request.url.encodedPath.endsWith("/model-config") }?.let {
                return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture").body(it.toResponseBody(Http.jsonMedia)).build()
            }
            val chat = request.url.encodedPath == "/agent/chat"
            val cancel = request.url.encodedPath.endsWith("/cancel-runtime")
            val media = if (chat) "text/event-stream".toMediaType() else Http.jsonMedia
            val text = when {
                chat -> listOf(
                    "{\"type\":\"start\",\"messageId\":\"ui-response\"}",
                    "{\"type\":\"atlas-turn-complete\"}",
                    "{\"type\":\"atlas-stream-done\"}"
                ).joinToString("") { "data: $it\n\n" }
                cancel -> "{\"ok\":true,\"status\":\"requested\"}"
                else -> "{\"error\":{\"message\":\"Fixture polling unavailable\"}}"
            }
            // Failed synthetic reads keep the explicitly seeded status from being refreshed by polling.
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (chat || cancel) 200 else 503)
                .message("fixture").header("Content-Type", media.toString()).body(text.toResponseBody(media)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, mock)
        }
    }
    @After fun restoreNetwork() {
        gate.countDown()
        compose.runOnIdle {
            compose.activity.setContent { }
            accessState().value = savedAccess
            if (::session.isInitialized) {
                (ChatSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(session) as CoroutineScope).cancel()
            }
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }
    @Suppress("UNCHECKED_CAST")
    private fun state(target: Any, name: String, value: Any?) {
        val field = target.javaClass.getDeclaredField(name + "\$delegate").also { it.isAccessible = true }
        (field.get(target) as MutableState<Any?>).value = value
    }
    private fun snapshot(phase: String = "running", label: String = "Running fixture", schema: Int = 2,
        send: Boolean = false, reply: Boolean = false, steer: Boolean = false, cancel: Boolean = false): JsonValue = JsonValue.parse(
        """{"schemaVersion":$schema,"epoch":"ui-epoch","revision":1,"state":"$phase","phase":"$phase","label":"$label","actions":{"send":$send,"reply":$reply,"steer":$steer,"cancel":$cancel},"requests":[{"waitId":"ui-wait","toolCallId":"ui-tool"}]}"""
    )!!
    private fun metadata(snapshot: JsonValue?, native: Boolean = true, readOnly: Boolean = false,
        owner: Boolean = false, actor: Boolean = true, observedAt: Double = RuntimeObservation.now()) {
        val detail = AgentConversationDetail(agentRuntime = if (native) "openab" else null,
            readOnly = readOnly, isOwner = owner, canManage = owner, runtimeLabel = "Synthetic Current Computer", runtimeId = "local", canCancelRun = actor, canRespondToRun = actor, runtimeState = snapshot)
        ChatSession::class.java.getDeclaredMethod("refreshMetadata", AgentConversationDetail::class.java, Double::class.javaPrimitiveType, Long::class.javaPrimitiveType)
            .also { it.isAccessible = true }.invoke(session, detail, observedAt, 0L)
    }
    private fun render(snapshot: JsonValue? = snapshot(send = true), native: Boolean = true, owner: Boolean = false, rtl: Boolean = false,
        readOnly: Boolean = false, parts: List<ChatPart> = assistant.parts,
        transfers: AttachmentTransfers = AttachmentTransfers(),
        steer: suspend (String, String, String, String) -> String = RuntimeApi::steer,
        retained: ComposerSubmission? = null) {
        val store = AgentStore("synthetic-no-credentials", compose.activity)
        session = ChatSession("synthetic-no-credentials", "507f1f77bcf86cd799439011", "fixture", transfers = transfers, steerRuntime = steer)
        compose.runOnIdle {
            state(store, "selectedTeam", Team("507f1f77bcf86cd799439011", "UI fixture"))
            state(session, "loaded", true)
            state(session, "messages", listOf(assistant.copy(parts = parts)))
            metadata(snapshot, native, readOnly, owner=owner)
            if (retained != null) {
                state(session, "uploadDraft", retained)
                state(session, "uploadError", "Fixture upload failed. Retry the retained message.")
            }
            @Suppress("UNCHECKED_CAST")
            val sessions = AgentStore::class.java.getDeclaredField("sessions").also { it.isAccessible = true }.get(store) as MutableMap<Any, ChatSession>
            val keyType = Class.forName("ai.nuphos.android.session.AgentStore\$SessionKey")
            val key = keyType.getDeclaredConstructor(String::class.java, String::class.java).also { it.isAccessible = true }.newInstance("507f1f77bcf86cd799439011", "fixture")
            sessions[key] = session
            val app = compose.activity.application as NuphosApplication
            val auth = AuthSession(app, app.tokenStore)
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, fixtureToken)
            state(auth, "state", AuthSession.State.SignedIn(NuphosUser("runtime-fixture", "runtime@example.invalid", "Runtime fixture")))
            compose.activity.setContent {
                NuphosTheme {
                    CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth,
                        androidx.compose.ui.platform.LocalLayoutDirection provides if (rtl) androidx.compose.ui.unit.LayoutDirection.Rtl else androidx.compose.ui.unit.LayoutDirection.Ltr,
                        androidx.compose.ui.platform.LocalDensity provides androidx.compose.ui.unit.Density(androidx.compose.ui.platform.LocalDensity.current.density, if (rtl) 2f else 1f)) {
                        ConversationScreen("fixture", false, {}, rememberNavController())
                    }
                }
            }
        }
        compose.onNodeWithContentDescription("Back").assertIsDisplayed()
    }
    /** The runtime picker is opened from the agent menu. */
    private fun openMenuItem() {
        compose.onNodeWithContentDescription("Task actions").performClick()
        compose.onNodeWithText("Switch runtime").performClick()
    }
    private fun open() {
        openMenuItem()
        compose.onNodeWithText("Choose runtime", useUnmergedTree = true).assertExists()
    }
    private fun box() = compose.onNodeWithTag("conversation-runtime-sheet").fetchSemanticsNode().boundsInWindow
    private fun shot(name: String) {
        val c = androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext
        java.io.File(c.getExternalFilesDir(null), name).outputStream().use {
            androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG,100,it)
        }
    }
    @Test fun loadingToCatalogKeepsOneHeightAcrossOpeningAndReopen() {
        render(snapshot(phase="completed",send=true), native=false, owner=true)
        open()
        val loading = box()
        shot("runtime-sheet-loading.png")
        gate.countDown()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Synthetic Cloud").fetchSemanticsNodes().isNotEmpty() }
        val loaded = box()
        shot("runtime-sheet-loaded.png")
        Assert.assertEquals("Catalog changed the sheet height", loading.height, loaded.height, 2f)
        Assert.assertEquals("Catalog changed the settled sheet anchor", loading.top, loaded.top, 2f)
        val row = { compose.onAllNodesWithContentDescription("Use Synthetic Cloud").fetchSemanticsNodes().isNotEmpty() }
        val shown = row()
        compose.onAllNodesWithText("Synthetic Cloud")[0].performClick()
        compose.waitUntil(5_000) { row() != shown }
        compose.onAllNodesWithText("Synthetic Cloud")[0].performClick()
        compose.waitUntil(5_000) { row() == shown }
        compose.onNodeWithContentDescription("Close runtime picker").performClick()
        compose.onNodeWithTag("conversation-runtime-sheet").assertDoesNotExist()
        open()
        Assert.assertEquals(loaded.top,box().top,2f)
        androidx.test.espresso.Espresso.pressBack()
        compose.onNodeWithTag("conversation-runtime-sheet").assertDoesNotExist()
        Assert.assertTrue(requests.none { it.method != "GET" })
    }
    @Test fun errorEmptyRetryKeepTheSameHeight() {
        catalogStatus=503
        render(snapshot(phase="completed",send=true), native=false, owner=true)
        open()
        val loading=box()
        gate.countDown()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Runtime request was rejected (503).").fetchSemanticsNodes().isNotEmpty() }
        Assert.assertEquals(loading.height,box().height,2f)
        catalogStatus=200; catalogBody="""{"runtimes":[]}"""
        compose.onNodeWithText("Refresh runtimes").performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("No available runtimes.").fetchSemanticsNodes().isNotEmpty() }
        Assert.assertEquals(loading.top,box().top,2f)
        shot("runtime-sheet-empty.png")
        Assert.assertTrue(requests.none { it.method != "GET" })
    }
    @Test fun everyOpeningFrameAndLateCatalogHaveOneSettledAnchor() {
        render(snapshot(phase="completed",send=true), native=false, owner=true)
        compose.onNodeWithContentDescription("Task actions").performClick()
        compose.waitForIdle()
        compose.mainClock.autoAdvance=false
        compose.onNodeWithText("Switch runtime").performClick()
        val trace=mutableListOf("phase,timeMs,topPx,heightPx")
        fun frames(phase: String) {
            repeat(50) {
                compose.mainClock.advanceTimeByFrame()
                Thread.sleep(5)
                compose.onAllNodesWithTag("conversation-runtime-sheet").fetchSemanticsNodes().firstOrNull()?.let {
                    val b=it.boundsInWindow
                    trace += "$phase,${compose.mainClock.currentTime},${b.top},${b.height}"
                }
            }
        }
        frames("opening-loading")
        val before=box()
        gate.countDown()
        frames("catalog-released")
        compose.mainClock.autoAdvance=true
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Synthetic Cloud").fetchSemanticsNodes().isNotEmpty() }
        val after=box()
        val c=androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext
        java.io.File(c.getExternalFilesDir(null),"runtime-sheet-frames.csv").writeText(trace.joinToString("\n"))
        Assert.assertEquals("Late catalog moved the expanded anchor",before.top,after.top,2f)
        Assert.assertEquals("Late catalog resized the viewport",before.height,after.height,2f)
        Assert.assertTrue("A catalog frame moved the anchor", trace.drop(1).filter { it.startsWith("catalog-released,") }.all { kotlin.math.abs(it.split(',')[2].toFloat()-before.top)<=2f })
        val openingTops=trace.drop(1).filter { it.startsWith("opening-loading,") && it.split(',')[3].toFloat()>0f }.map { it.split(',')[2].toFloat() }
        // Material's native spring may overshoot by a few pixels; reject a second
        // half-screen transition, rather than requiring a linear animation.
        val rebound = openingTops.indices.maxOf { i -> openingTops.drop(i).maxOrNull()!! - openingTops[i] }
        Assert.assertTrue("Opening made a second large downward transition: $rebound", rebound < before.height * 0.05f)
    }
    /** #3167: said before the message goes, with the way on. Its screenshot goes where the build collects test output. */
    @Test fun anOfflineComputerOffersAnotherRuntimeBeforeSending() {
        catalogBody = catalogBody.replace("\"online\":true", "\"online\":false")
        gate.countDown()
        render(snapshot(phase="completed",send=true), native=false, owner=true)
        val offline = "The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime."
        compose.waitUntil(10_000) { compose.onAllNodesWithText(offline).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Switch runtime").assertIsDisplayed()
        compose.waitForIdle()
        InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { dir ->
            java.io.File(dir, "runtime-offline-3167-android.png").outputStream().use {
                InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        compose.onNodeWithText("Switch runtime").performClick()
        compose.onNodeWithText("Choose runtime", useUnmergedTree = true).assertExists()
    }
    /** #3296: a paused Box resumes when the message goes, so nothing offers another runtime. */
    @Test fun aPausedBoxSaysItResumesOnSendWithoutOfferingAnotherRuntime() {
        catalogBody = catalogBody.replace("\"online\":true", "\"deviceId\":\"box\",\"online\":false")
        devicesBody = """{"devices":[{"deviceId":"box","label":"Synthetic Box","online":false,"box":{"state":"paused"},"metricsStatus":"offline"}]}"""
        gate.countDown()
        render(snapshot(phase="completed",send=true), native=false, owner=true)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic Box is paused. It resumes when you send.").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithText("The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.").assertDoesNotExist()
        compose.onNodeWithText("Switch runtime").assertDoesNotExist()
        InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { dir ->
            java.io.File(dir, "runtime-paused-3296-android.png").outputStream().use {
                InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        }
    }
    /** #4192: a Box still starting comes online by itself, so it says so instead of offline, and offers nothing else. */
    @Test fun aStartingBoxSaysItIsStartingWithoutOfferingAnotherRuntime() {
        catalogBody = catalogBody.replace("\"online\":true", "\"deviceId\":\"box\",\"online\":false")
        devicesBody = """{"devices":[{"deviceId":"box","label":"Synthetic Box","online":false,"box":{"state":"creating"},"metricsStatus":"offline"}]}"""
        gate.countDown()
        render(snapshot(phase="completed",send=true), native=false, owner=true)
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Synthetic Box is starting. It will be ready in a few seconds.").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        compose.onNodeWithText("The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.").assertDoesNotExist()
        compose.onNodeWithText("Switch runtime").assertDoesNotExist()
        InstrumentationRegistry.getArguments().getString("additionalTestOutputDir")?.let { dir ->
            java.io.File(dir, "runtime-starting-4192-android.png").outputStream().use {
                InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        }
    }
    @Test fun readOnlyDoesNotExposeMoves() {
        render(snapshot(phase="completed",send=true), native=false, owner=false, readOnly=true)
        // Without manage rights the menu doesn't offer the move, so the sheet can't open.
        compose.onNodeWithContentDescription("Task actions").performClick()
        compose.onNodeWithText("Switch runtime").assertDoesNotExist()
        gate.countDown()
        Assert.assertTrue(requests.none { it.method != "GET" })
    }

    @Test fun rtlLargeTextLocalConsentAndCancelStayInsideTheSheet() {
        catalogBody=catalogBody.replace("\"id\":\"local\"", "\"id\":\"other-local\"")
        render(snapshot(phase="completed",send=true), native=false, owner=true, rtl=true)
        open()
        val loading=box()
        gate.countDown()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Synthetic Computer").fetchSemanticsNodes().isNotEmpty() }
        Assert.assertEquals(loading.top,box().top,2f)
        // The computer's group folds its runtimes under the same name: open it, then choose the runtime.
        compose.onAllNodesWithText("Synthetic Computer")[0].performScrollTo().performClick()
        compose.onNodeWithContentDescription("Use Synthetic Computer").performScrollTo().performClick()
        compose.onNodeWithText("Move to Synthetic Computer?").assertIsDisplayed()
        compose.onNodeWithText("Cancel").performClick()
        compose.onNodeWithText("Move to Synthetic Computer?").assertDoesNotExist()
        shot("runtime-sheet-rtl-large.png")
        compose.onNodeWithContentDescription("Close runtime picker").performClick()
        Assert.assertTrue(requests.none { it.method != "GET" })
    }

    // A way into the product from a Task's chat (#4205), as HomeNavigationFixtureDeviceTest has for home.
    // Where an entry sits is not asserted, only that it is there and opens what it names.

    /** Waits for what [find] matches, failing with [missing] rather than a bare timeout. */
    private fun reach(missing: String, find: () -> SemanticsNodeInteractionCollection) =
        Assert.assertTrue(missing, runCatching { compose.waitUntil(8_000) { find().fetchSemanticsNodes().isNotEmpty() } }.isSuccess)

    @Test fun taskChatReachesRuntimeAndModel() {
        modelConfigBody = """{"status":"ready","options":[{"id":"model","name":"Model","kind":"model","currentValue":"sonnet","options":[{"value":"sonnet","name":"Sonnet"},{"value":"opus","name":"Opus"}]}]}"""
        gate.countDown()
        // The composer takes focus, and so shows its controls, only once drafts are bound to the account.
        val shares = (compose.activity.application as NuphosApplication).incomingShares
        kotlinx.coroutines.runBlocking { shares.identityReset(); shares.awaitIdle(); shares.bindAccount("runtime-fixture") }
        render(snapshot(phase = "completed", send = true), native = true, owner = true)
        val app = compose.activity

        // Runtime: Task actions → Switch runtime → the runtime picker, listing runtimes to choose from.
        val actions = app.getString(R.string.chat_task_actions)
        val switch = app.getString(R.string.chat_switch_runtime)
        reach("The Task's chat has no Task actions") { compose.onAllNodesWithContentDescription(actions) }
        compose.onNodeWithContentDescription(actions).performClick()
        reach("Task actions offer no Switch runtime") { compose.onAllNodesWithText(switch) }
        compose.onNodeWithText(switch).assertIsEnabled().performClick()
        reach("Switch runtime did not open the runtime picker") {
            compose.onAllNodes(hasTestTag("conversation-runtime-sheet") and
                hasAnyDescendant(hasText(app.getString(R.string.agent_choose_runtime))), useUnmergedTree = true)
        }
        reach("The runtime picker lists no runtime") { compose.onAllNodesWithText("Synthetic Cloud") }
        compose.onNodeWithContentDescription(app.getString(R.string.agent_close_runtime_picker)).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("conversation-runtime-sheet").fetchSemanticsNodes().isEmpty() }

        // Model: the composer's settings name the Task's model and open the model picker.
        reach("The Task's chat has no composer") { compose.onAllNodes(hasSetTextAction()) }
        compose.onNode(hasSetTextAction()).performClick()
        reach("The Task's composer has no settings chip") { compose.onAllNodesWithTag("composer-settings") }
        compose.openComposerSettings("composer-setting-model")
        reach("The Task's composer has no model picker naming its model") { compose.onAllNodes(hasTestTag("composer-setting-model") and hasText("Sonnet")) }
        compose.onNode(hasTestTag("composer-setting-model") and hasText("Sonnet")).performClick()
        reach("The model chip did not open the model picker") { compose.onAllNodesWithText("Opus") }
        Assert.assertTrue(requests.none { it.method != "GET" })
    }
}
