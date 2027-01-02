package ai.nuphos.android

import android.content.Context
import android.app.Instrumentation
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.content.pm.PackageManager
import androidx.compose.runtime.MutableState
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.printToLog
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.notifications.LocalNotifications
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ConnectorIntents
import ai.nuphos.android.session.ConversationLink
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Explicitly opted-in emulator or isolated app only. HTTP is synthetic and socket-free. */
@RunWith(AndroidJUnit4::class)
class ConversationLinksFixtureDeviceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private lateinit var app: NuphosApplication
    private lateinit var originalAuth: AuthSession
    private lateinit var auth: AuthSession
    private var activity: MainActivity? = null
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val requests = CopyOnWriteArrayList<Request>()
    private val unexpected = CopyOnWriteArrayList<String>()
    private val a = "507f1f77bcf86cd799439011"
    private val b = "507f1f77bcf86cd799439012"
    private val token = "conversation-link-synthetic-no-credentials"
    @Volatile private var detailStatus = 200
    @Volatile private var groupDetailDelay = 0L
    @Volatile private var adaptiveHistory = false
    @Volatile private var aiAccepted = true
    private var websiteEnvelope = false

    @Suppress("UNCHECKED_CAST")
    private fun setState(value: AuthSession.State) {
        val field = AuthSession::class.java.getDeclaredField("state\$delegate").also { it.isAccessible = true }
        (field.get(auth) as MutableState<AuthSession.State>).value = value
    }

    private fun identity() = instrumentation.runOnMainSync {
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        AiAccess.activate(token)
        AiAccess.grant(token)
        setState(AuthSession.State.SignedIn(NuphosUser.preview))
    }

    @Before fun setup() {
        val optedIn = InstrumentationRegistry.getArguments().getString("isolatedConversationLinks") == "true"
        assumeTrue("Disposable emulator fixture is disabled by default", optedIn)
        assertTrue("Physical devices require the isolated fixture package",
            Build.HARDWARE in setOf("ranchu", "goldfish") || instrumentation.targetContext.packageName == "ai.nuphos.android.adaptivefixture")
        // A fresh install would otherwise cover the first test with the notification prompt.
        InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(
            InstrumentationRegistry.getInstrumentation().targetContext.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        app = instrumentation.targetContext.applicationContext as NuphosApplication
        assertNull("Refuse to replace an installed account", app.tokenStore.read())
        originalAuth = app.authSession
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            requests += request
            val path = request.url.encodedPath
            var status = 200
            val body = when {
                // Opening a group chat marks it read.
                request.method == "POST" && path.startsWith("/agent/conversations/group-") && path.endsWith("/read") ->
                    """{"activitySeq":1,"readSeq":1,"unread":false}"""
                request.method == "POST" && path == "/auth/email/verify-code" -> """{"token":"$token"}"""
                request.method == "PUT" && path == "/auth/ai-consent" -> {
                    aiAccepted = true
                    """{"version":"2026-11-23","accepted":true}"""
                }
                // The screen a link opened asks for its session; that it asked is what the test checks.
                path.contains("/runtime-desktop/") -> {
                    status = 503
                    """{"error":{"message":"fixture has no screen"}}"""
                }
                request.method != "GET" -> {
                    unexpected += "${request.method} $path"
                    throw IOException("No link-triggered writes are allowed")
                }
                path == "/invitations" -> """{"invitations":[]}"""
                path == "/auth/ai-consent" -> """{"version":"2026-11-23","accepted":$aiAccepted}"""
                path == "/auth/me" -> Http.json.encodeToString(NuphosUser.serializer(), NuphosUser.preview)
                path == "/teams" -> """{"teams":[{"id":"$a","name":"Fixture Alpha"},{"id":"$b","name":"Fixture Beta"}]}"""
                path == "/agent/credential-options" -> """{"options":{}}"""
                path == "/agent/devices" -> """{"devices":[
                    {"deviceId":"mac-mini","label":"Mac mini","access":"owner","online":true,"metricsStatus":"offline","desktopRuntimeId":"local_fixture_mac-mini"},
                    {"deviceId":"old-mac","label":"Old Mac","access":"owner","online":false,"metricsStatus":"offline"}]}"""
                // The sign-in screen asks which providers to offer.
                path == "/auth/social/login" -> "{}"
                path.endsWith("/agent-runtimes/quota") -> """{"quotas":{}}"""
                path.endsWith("/agent-runtimes") -> if (adaptiveHistory)
                    """{"runtimes":[{"id":"r1","provider":"codex","label":"Synthetic runtime","status":"active","kind":"external"}]}"""
                    else """{"runtimes":[]}"""
                path == "/agent/conversations" -> if (adaptiveHistory)
                    """{"conversations":[{"sessionId":"fixture-chat","teamId":"$a","title":"Fixture first"},{"sessionId":"second-fixture-chat","teamId":"$a","title":"Fixture second"}],"nextCursor":null}"""
                    else """{"conversations":[],"nextCursor":null}"""
                path.endsWith("/resources") -> """{"resources":[]}"""
                path.startsWith("/agent/conversations/group-") -> {
                    // A group chat the list has not learned yet; its full transcript is slow to arrive.
                    if (request.url.queryParameter("tail") != "1") Thread.sleep(groupDetailDelay)
                    val id = request.url.pathSegments.last()
                    """{"kind":"channel","group":true,"title":"Fixture group","transcriptUpdatedAt":"t1","messageCount":1,"activitySeq":1,"readSeq":1,"messages":[{"id":"p1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"fixture-member","displayName":"Riley"},"sentAt":"2026-11-03T09:01:00Z"},"parts":[{"type":"text","text":"Fixture group post: $id"}]}]}"""
                }
                path == "/agent/conversations/links-chat" ->
                    """{"title":"Links","messages":[{"id":"links","role":"assistant","parts":[{"type":"text","text":"[Open computers](https://nuphos.ai/teams/$a/agents)"}]}]}"""
                path == "/agent/conversations/screen-chat" ->
                    """{"title":"Screen","messages":[{"id":"screen","role":"assistant","parts":[{"type":"text","text":"[Open the screen](https://nuphos.ai/teams/$a/desktop/mac-mini)"}]}]}"""
                path.startsWith("/agent/conversations/") -> {
                    status = detailStatus
                    if (status == 200) """{"title":"Linked fixture chat","messages":[{"id":"fixture-answer","role":"assistant","parts":[{"type":"text","text":"Fixture content: ${request.url.pathSegments.last()}"}]}],"isOwner":false,"readOnly":true}"""
                    else """{"error":{"message":"fixture unavailable"}}"""
                }
                path.endsWith("/file-transfers/downloads") -> """{"groups":[]}"""
                path.endsWith("/favorites") -> """{"entries":[],"revision":0}"""
                path.endsWith("/members") -> """{"members":[]}"""
                path.endsWith("/connectors") -> "{}"
                path == "/agent/channels/mentions" -> """{"mentions":[]}"""
                path == "/agent/plans" -> """{"plans":[],"hasMore":false}"""
                path == "/agent/auto-mode/bypass" -> """{"bypass":false}"""
                // An open chat follows the team's change feed; the fixture has none to offer.
                path.endsWith("/agent-changes") -> {
                    status = 404
                    """{"error":{"message":"fixture has no change feed"}}"""
                }
                path.endsWith("/boards") -> """{"boards":[{"id":"first-board","title":"Fixture first board"},{"id":"linked-board","title":"Fixture linked board"}]}"""
                path.endsWith("/board-folders") -> """{"folders":[]}"""
                path.endsWith("/items") -> """{"items":[]}"""
                path.endsWith("/runners") -> """{"runners":[]}"""
                path.endsWith("/boards/first-board") -> """{"id":"first-board","title":"Fixture first board","html":"<p>First</p>"}"""
                path.endsWith("/boards/linked-board") -> """{"id":"linked-board","title":"Fixture linked board","html":"<p>Linked</p>"}"""
                path.endsWith("/boards/deleted-board") -> {
                    status = 404
                    """{"error":{"code":"board_not_found","message":"fixture unavailable"}}"""
                }
                else -> {
                    unexpected += "${request.method} $path"
                    throw IOException("Unexpected synthetic request")
                }
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status)
                .message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, client)
        }
        instrumentation.runOnMainSync {
            app.conversationLinks.value.value?.let(app.conversationLinks::complete)
            ConnectorIntents.callback.value = null
            auth = AuthSession(app, app.tokenStore)
            NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit()
                .putString("nuphos.workspace.lastTeamId", a).commit()
        }
    }

    @After fun cleanup() {
        activity?.let { target ->
            val destroyed = CountDownLatch(1)
            val callback = androidx.test.runner.lifecycle.ActivityLifecycleCallback { current, stage ->
                if (current === target && stage == Stage.DESTROYED) destroyed.countDown()
            }
            instrumentation.runOnMainSync {
                val monitor = ActivityLifecycleMonitorRegistry.getInstance()
                monitor.addLifecycleCallback(callback)
                if (monitor.getLifecycleStageOf(target) == Stage.DESTROYED) destroyed.countDown()
                else target.finish()
            }
            assertTrue("Fixture Activity did not close", destroyed.await(5, TimeUnit.SECONDS))
            instrumentation.runOnMainSync { ActivityLifecycleMonitorRegistry.getInstance().removeLifecycleCallback(callback) }
        }
        if (::auth.isInitialized) instrumentation.runOnMainSync {
            (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
            AiAccess.revoke()
            NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, originalAuth)
            app.conversationLinks.value.value?.let(app.conversationLinks::complete)
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        if (::app.isInitialized) assertNull("Fixture persisted an account", app.tokenStore.read())
        assertTrue("Unexpected requests: $unexpected", unexpected.isEmpty())
    }

    private fun link(team: String = a, id: String = "fixture-chat"): String {
        val url = "https://nuphos.ai/teams/$team/agent/$id"
        return if (websiteEnvelope) "nuphos://open?url=${Uri.encode(url)}&path=${Uri.encode(Uri.parse(url).path)}" else url
    }
    private fun awaitActivity(start: () -> Unit): MainActivity {
        // Match the Activity class rather than the original URI: production consumes its intent.
        val monitor = Instrumentation.ActivityMonitor(MainActivity::class.java.name, null, false)
        instrumentation.addMonitor(monitor)
        try {
            start()
            return monitor.waitForActivityWithTimeout(10_000) as? MainActivity
                ?: throw AssertionError("MainActivity did not launch")
        } finally { instrumentation.removeMonitor(monitor) }
    }
    private fun incomingIntent(url: String): Intent = if (websiteEnvelope)
        Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(app.packageName)
            .addCategory(Intent.CATEGORY_BROWSABLE).addCategory(Intent.CATEGORY_DEFAULT)
    else Intent(app, MainActivity::class.java).setAction(Intent.ACTION_VIEW).setData(Uri.parse(url))

    private fun launch(url: String) {
        activity = awaitActivity {
            app.startActivity(incomingIntent(url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }
    private fun recreate() {
        val old = activity!!
        var replacement: MainActivity? = null
        val resumed = CountDownLatch(1)
        val callback = androidx.test.runner.lifecycle.ActivityLifecycleCallback { current, stage ->
            if (current is MainActivity && current !== old && stage == Stage.RESUMED) {
                replacement = current
                resumed.countDown()
            }
        }
        instrumentation.runOnMainSync {
            ActivityLifecycleMonitorRegistry.getInstance().addLifecycleCallback(callback)
            old.recreate()
        }
        try {
            assertTrue("Recreated Activity never resumed", resumed.await(10, TimeUnit.SECONDS))
            activity = replacement
        } finally {
            instrumentation.runOnMainSync { ActivityLifecycleMonitorRegistry.getInstance().removeLifecycleCallback(callback) }
        }
    }
    private fun warm(url: String) {
        app.startActivity(incomingIntent(url)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }
    private fun awaitText(text: String) {
        compose.waitUntil(10_000) {
            runCatching { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)
        }
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    /** Waits for [text]; the Task screen (its title or its composer) must not show at any point on the way. */
    private fun awaitWithoutTaskScreen(text: String) {
        val seen = mutableSetOf<String>()
        compose.waitUntil(20_000) {
            runCatching {
                if (compose.onAllNodesWithText("Task").fetchSemanticsNodes().isNotEmpty()) seen += "Task title"
                if (compose.onAllNodesWithText("Ask Nuphos anything", substring = true).fetchSemanticsNodes().isNotEmpty()) seen += "Task composer"
                compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
            }.getOrDefault(false)
        }
        assertEquals("The Task screen showed before the chat", emptySet<String>(), seen)
    }

    private fun snapshot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureSynthetic") != "true") return
        val file = java.io.File(app.getExternalFilesDir(null), "$name.png")
        file.outputStream().use {
            compose.onRoot().captureToImage().asAndroidBitmap().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
        val config = activity!!.resources.configuration
        java.io.File(app.getExternalFilesDir(null), "$name.json").writeText(
            """{"widthDp":${config.screenWidthDp},"heightDp":${config.screenHeightDp},"orientation":${config.orientation}}"""
        )
    }

    @Test fun adaptiveBackNewDraftAndReopenAfterRecreation() {
        adaptiveHistory = true
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        snapshot("selected-chat")
        val wide = activity!!.resources.configuration.screenWidthDp >= 600
        if (wide) compose.onNodeWithText("New task").performClick()
        else compose.onNodeWithContentDescription("Back").performClick()
        compose.waitUntil(8_000) {
            compose.onAllNodes(androidx.compose.ui.test.hasTestTag("home-tab-agent")).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("home-tab-agent").performClick()
        awaitText("Fixture first")
        if (wide) awaitText("Start a new task")
        // A new task is written in its own sheet (top bar '+' on compact, detail launcher on wide).
        if (wide) {
            compose.onNodeWithTag("new-task-open").performClick()
        } else {
            compose.waitUntil(8_000) {
                compose.onAllNodes(androidx.compose.ui.test.hasTestTag("home-create") and androidx.compose.ui.test.isEnabled()).fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithTag("home-create").performClick()
        }
        compose.onNode(hasSetTextAction()).performClick()
        compose.onNode(hasSetTextAction()).performTextReplacement("Synthetic new draft")
        snapshot("new-chat")
        recreate()
        awaitText("Synthetic new draft")
        // The sheet covers the history; closing it keeps the draft.
        compose.onNodeWithTag("new-task-cancel").performClick()
        compose.onNodeWithText("Fixture second").performClick()
        awaitText("Fixture content: second-fixture-chat")
        recreate()
        awaitText("Fixture content: second-fixture-chat")
        snapshot("recreated-chat")
        assertNull(app.conversationLinks.value.value)
    }

    @Test fun simulatedWindowResizeKeepsSelectionAndNextChatLoads() {
        val args = InstrumentationRegistry.getArguments()
        val size = args.getString("compactWindowSize")
        assumeTrue("Explicit simulated viewport size is required", size != null)
        check(size!!.matches(Regex("[0-9]{3,4}x[0-9]{3,4}")))
        val rotation = args.getString("expandedWindowRotation")?.toIntOrNull()
        assumeTrue("Explicit expanded viewport rotation is required", rotation != null)
        check(rotation!! in 0..3)
        fun shell(value: String): String = instrumentation.uiAutomation.executeShellCommand(value).use { fd ->
            android.os.ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.bufferedReader().readText() }
        }
        val originalRotation = shell("wm user-rotation").trim()
        check(originalRotation.matches(Regex("free|lock [0-3]")))
        fun command(value: String) {
            shell("wm size $value")
            shell("wm user-rotation lock $rotation")
        }
        fun awaitWidth(wide: Boolean) {
            compose.waitUntil(10_000) {
                var matches = false
                instrumentation.runOnMainSync {
                    val resumed = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                        .filterIsInstance<MainActivity>().singleOrNull()
                    if (resumed != null) {
                        activity = resumed
                        matches = (resumed.resources.configuration.screenWidthDp >= 600) == wide
                    }
                }
                matches
            }
        }
        shell("wm user-rotation lock $rotation")
        identity()
        adaptiveHistory = true
        launch(link())
        awaitText("Fixture content: fixture-chat")
        awaitWidth(true)
        try {
            command(size)
            awaitWidth(false)
            awaitText("Fixture content: fixture-chat")
            snapshot("collapse-selected-chat")
            warm(link(id = "second-fixture-chat"))
            awaitText("Fixture content: second-fixture-chat")
            snapshot("opened-after-collapse")
            command("reset")
            awaitWidth(true)
            awaitText("Fixture content: second-fixture-chat")
            snapshot("expanded-selected-chat")
        } finally {
            shell("wm size reset")
            shell("wm user-rotation $originalRotation")
        }
        assertNull(app.conversationLinks.value.value)
    }

    @Test fun coldAndWarmLaunchUseAuthorizedWorkspaceAndDoNotReplayOnRecreation() {
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        assertNull(app.conversationLinks.value.value)
        val originalActivity = activity
        warm(link(b, "other-fixture-chat"))
        compose.waitUntil(10_000) { requests.any { it.url.encodedPath.endsWith("/other-fixture-chat") } && app.conversationLinks.value.value == null }
        awaitText("Fixture content: other-fixture-chat")
        instrumentation.runOnMainSync {
            val resumed = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                .filterIsInstance<MainActivity>().single()
            assertSame("Warm intent created a second activity", originalActivity, resumed)
            assertNull("Intent was not consumed", resumed.intent.data)
        }
        assertEquals(b, requests.last { it.url.encodedPath.endsWith("/other-fixture-chat") }.url.queryParameter("teamId"))
        val membershipReads = requests.count { it.url.encodedPath == "/teams" }
        recreate()
        awaitText("Fixture content: other-fixture-chat")
        // A restored host reads memberships once; replaying the consumed intent would add another read.
        assertEquals(membershipReads + 1, requests.count { it.url.encodedPath == "/teams" })
        assertNull(app.conversationLinks.value.value)
    }

    private fun page(team: String, rest: String) = "https://nuphos.ai/teams/$team/$rest"
    private fun awaitComputers(team: String) {
        compose.waitUntil(10_000) {
            runCatching { compose.onAllNodesWithText("Mac mini", substring = true).fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)
        }
        compose.onNodeWithText(app.getString(R.string.home_toolbar_runtimes)).assertIsDisplayed()
        assertTrue(requests.any { it.url.toString().contains(team) })
    }
    private fun screenAsked(team: String) = requests.any {
        it.url.encodedPath == "/teams/$team/runtime-desktop/runtime/local_fixture_mac-mini"
    }

    @Test fun aComputersLinkInAChatOpensComputers() {
        identity()
        launch(link(id = "links-chat"))
        awaitText("Open computers")
        compose.onNodeWithText("Open computers").performTouchInput { click(Offset(10f, height / 2f)) }
        awaitComputers(a)
    }

    @Test fun aScreenLinkOfAnotherTeamSwitchesToItAndOpensTheScreen() {
        identity()
        launch(page(b, "desktop/mac-mini"))
        compose.waitUntil(10_000) { screenAsked(b) }
        snapshot("linked-screen")
    }

    @Test fun aScreenLinkOfAnOfflineComputerStaysOnTheList() {
        identity()
        launch(page(a, "desktop/old-mac"))
        awaitComputers(a)
        compose.waitForIdle()
        assertFalse(requests.any { "/runtime-desktop/" in it.url.encodedPath })
        snapshot("linked-offline")
    }

    @Test fun aWarmComputersLinkFromOutsideOpensComputers() {
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        warm(page(b, "agents"))
        awaitComputers(b)
        snapshot("linked-computers")
    }

    @Test fun aScreenLinkInAChatOpensThatScreen() {
        identity()
        launch(link(id = "screen-chat"))
        awaitText("Open the screen")
        compose.onNodeWithText("Open the screen").performTouchInput { click(Offset(10f, height / 2f)) }
        compose.waitUntil(10_000) { screenAsked(a) }
    }

    private fun handedOver(url: String) = "nuphos://open?url=${Uri.encode(url)}&path=${Uri.encode(Uri.parse(url).path)}"

    @Test fun aHandedOverScreenLinkOpensFromAFreshLaunch() {
        identity()
        websiteEnvelope = true
        launch(handedOver(page(a, "desktop/mac-mini")))
        compose.waitUntil(10_000) { screenAsked(a) }
    }

    @Test fun aHandedOverComputersLinkOpensOverProfile() {
        identity()
        activity = awaitActivity {
            app.startActivity(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        fun exists(tag: String) = runCatching {
            compose.onAllNodes(androidx.compose.ui.test.hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }.getOrDefault(false)
        compose.waitUntil(10_000) { exists("home-account-avatar") }
        compose.onNodeWithTag("home-account-avatar", useUnmergedTree = true).performClick()
        compose.waitUntil(10_000) { exists("account-team-current") }
        websiteEnvelope = true
        warm(handedOver(page(a, "agents")))
        awaitComputers(a)
        assertTrue("The link closed Profile", exists("account-team-current"))
    }

    @Test fun aComputersLinkOfATeamThePersonIsNotInStaysWhereItWas() {
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        instrumentation.runOnMainSync {
            app.computersLink.value = ai.nuphos.android.session.ComputersLink.parse(page("507f1f77bcf86cd799439099", "agents"))
            assertNotNull(app.computersLink.value)
        }
        compose.waitUntil(10_000) { app.computersLink.value == null }
        compose.waitForIdle()
        awaitText("Fixture content: fixture-chat")
    }

    @Test fun anIdentityResetDropsAWaitingComputersLink() {
        identity()
        instrumentation.runOnMainSync {
            app.computersLink.value = ai.nuphos.android.session.ComputersLink.parse(page(a, "agents"))
            assertNotNull(app.computersLink.value)
            originalAuth.onIdentityReset()
            assertNull(app.computersLink.value)
        }
    }

    @Test fun aComputersLinkWaitingForSignInSurvivesTheNewIdentity() {
        instrumentation.runOnMainSync {
            setState(AuthSession.State.SignedOut(null))
            val waiting = ai.nuphos.android.session.ComputersLink.parse(page(a, "agents"))
            app.computersLink.value = waiting
            originalAuth.onIdentityReset()
            assertEquals(waiting, app.computersLink.value)
            app.computersLink.value = null
        }
    }

    /** The website hands a design back as nuphos://open: the app says where it opens, once, and stays where it was. */
    @Test fun aDesignHandedOverByTheWebsiteSaysToOpenItOnAComputerOnce() {
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        val message = app.getString(R.string.chat_link_open_on_computer)
        fun says(action: () -> Unit) = runCatching {
            instrumentation.uiAutomation.executeAndWaitForEvent(action, {
                it.eventType == android.view.accessibility.AccessibilityEvent.TYPE_NOTIFICATION_STATE_CHANGED && it.text.any { text -> text.toString() == message }
            }, 5_000)
        }.isSuccess
        websiteEnvelope = true
        val page = "https://nuphos.ai/teams/$a/designs/board-1?page=2"
        val design = "nuphos://open?url=${Uri.encode(page)}&path=${Uri.encode(page.removePrefix("https://nuphos.ai"))}"
        assertTrue("Nothing said where the design opens", says { warm(design) })
        awaitText("Fixture content: fixture-chat")
        instrumentation.runOnMainSync {
            val resumed = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED)
                .filterIsInstance<MainActivity>().single()
            activity = resumed
            assertNull("Intent was not consumed", resumed.intent.data)
        }
        assertFalse("The message came back with the recreated screen", says { recreate() })
        assertNull(app.conversationLinks.value.value)
    }

    @Test fun unlistedGroupFromLinkAndNotificationOpensAsAChatWithoutTheTaskScreen() {
        groupDetailDelay = 3_000
        identity()
        launch(link(id = "group-from-link"))
        awaitWithoutTaskScreen("Fixture group post: group-from-link")
        notification(a, "group-from-notification")
        awaitWithoutTaskScreen("Fixture group post: group-from-notification")
    }

    private fun notification(team: String, id: String) {
        app.startActivity(Intent(app, MainActivity::class.java).setAction(LocalNotifications.ACTION)
            .setData(Uri.parse("nuphos-local://conversation/${NuphosUser.preview.id}/$team/$id"))
            .putExtra(LocalNotifications.ACCOUNT, NuphosUser.preview.id)
            .putExtra(LocalNotifications.TEAM, team)
            .putExtra(LocalNotifications.SESSION, id)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }

    @Test fun anotherWorkspacesNotificationSwitchesToItAndOpensItsChat() {
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        notification(b, "other-team-chat")
        awaitText("Fixture content: other-team-chat")
        assertEquals(b, requests.last { it.url.encodedPath.endsWith("/other-team-chat") }.url.queryParameter("teamId"))
        assertEquals(b, app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).getString("nuphos.workspace.lastTeamId", null))
        assertNull(app.localNotifications.pending.value.value)
    }

    @Test fun unlistedWorkspacesNotificationOpensNothing() {
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        notification("507f1f77bcf86cd799439013", "unlisted-team-chat")
        compose.waitUntil(10_000) { app.localNotifications.pending.value.value == null }
        compose.waitForIdle()
        assertTrue(requests.none { it.url.encodedPath.endsWith("/unlisted-team-chat") })
        assertEquals(a, app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).getString("nuphos.workspace.lastTeamId", null))
    }

    @Test fun signedOutLinkSurvivesRecreationAndSyntheticLogin() {
        instrumentation.runOnMainSync { setState(AuthSession.State.SignedOut(null)) }
        launch(link(b))
        compose.waitUntil(5_000) { app.conversationLinks.value.value != null }
        assertFalse(requests.any { it.url.encodedPath.startsWith("/agent/conversations") })
        recreate()
        assertEquals(ConversationLink.parse(link(b)), app.conversationLinks.value.value?.destination)
        identity() // Simulate a completed login; no real login or token-store write.
        awaitText("Fixture content: fixture-chat")
        assertNull(app.conversationLinks.value.value)
        assertEquals(b, requests.last { it.url.encodedPath.endsWith("/fixture-chat") }.url.queryParameter("teamId"))
    }

    @Test fun nonMemberLinkNeverReadsConversation() {
        identity()
        launch(link("507f1f77bcf86cd799439099"))
        awaitText("This task is unavailable or your account does not have access.")
        assertFalse(requests.any { it.url.encodedPath == "/agent/conversations/fixture-chat" })
        assertNull(app.conversationLinks.value.value)
    }

    @Test fun forbiddenAndDeletedConversationsHaveNoContent() {
        identity()
        detailStatus = 403
        launch(link())
        awaitText("This task is unavailable or your account does not have access.")
        assertTrue(compose.onAllNodesWithText("Fixture content: fixture-chat").fetchSemanticsNodes().isEmpty())
        detailStatus = 404
        warm(link(id = "deleted-fixture-chat"))
        compose.waitUntil(10_000) { requests.any { it.url.encodedPath.endsWith("/deleted-fixture-chat") } && app.conversationLinks.value.value == null }
        awaitText("This task is unavailable or your account does not have access.")
        assertTrue(compose.onAllNodesWithText("Fixture content: deleted-fixture-chat").fetchSemanticsNodes().isEmpty())
    }

    @Test fun malformedUrlsAndOAuthReturnsCannotSupplyIdentityOrDestination() {
        instrumentation.runOnMainSync { setState(AuthSession.State.SignedOut(null)) }
        launch(link() + "?token=attacker")
        assertNull(app.conversationLinks.value.value)
        warm("nuphos://google-callback?token=attacker")
        instrumentation.waitForIdleSync()
        assertNull(auth.token)
        assertTrue(auth.state is AuthSession.State.SignedOut)
        assertNull(app.conversationLinks.value.value)
        warm("nuphos://github-callback?state=fixture")
        compose.waitUntil(5_000) { ConnectorIntents.callback.value != null }
        assertEquals("nuphos://github-callback?state=fixture", ConnectorIntents.callback.value)
    }

    @Test fun websiteEnvelopeColdWarmWorkspaceAndRecreation() {
        websiteEnvelope = true
        coldAndWarmLaunchUseAuthorizedWorkspaceAndDoNotReplayOnRecreation()
    }

    @Test fun websiteEnvelopeWaitsForLogin() {
        websiteEnvelope = true
        instrumentation.runOnMainSync { setState(AuthSession.State.SignedOut(null)) }
        launch(link(b))
        compose.waitUntil(5_000) { app.conversationLinks.value.value != null }
        assertFalse(requests.any { it.url.encodedPath.startsWith("/agent/conversations") })
        recreate()
        assertEquals(b, app.conversationLinks.value.value?.destination?.teamId)
        identity()
        awaitText("Fixture content: fixture-chat")
        assertNull(app.conversationLinks.value.value)
    }

    @Test fun websiteEnvelopeNonMemberAndDeniedStayFenced() {
        websiteEnvelope = true
        nonMemberLinkNeverReadsConversation()
        detailStatus = 403
        warm(link(id = "denied-fixture-chat"))
        compose.waitUntil(10_000) { requests.any { it.url.encodedPath.endsWith("/denied-fixture-chat") } && app.conversationLinks.value.value == null }
        awaitText("This task is unavailable or your account does not have access.")
        assertTrue(compose.onAllNodesWithText("Fixture content: denied-fixture-chat").fetchSemanticsNodes().isEmpty())
    }

    private fun board(id: String, team: String = b): String {
        val url = "https://nuphos.ai/teams/$team/boards/$id"
        return "nuphos://open?url=${Uri.encode(url)}&path=${Uri.encode(Uri.parse(url).path)}"
    }
    private fun boardReads() = requests.map { it.url.encodedPath }.filter { "/boards/" in it }.distinct()
    /** The open Board's own page, not its row in the list beside it. */
    private fun awaitOpenBoard(text: String) = compose.waitUntil(10_000) {
        runCatching {
            compose.onAllNodes(hasText(text) and hasAnyAncestor(hasTestTag("boards.detail"))).fetchSemanticsNodes().isNotEmpty()
        }.getOrDefault(false)
    }

    @Test fun aBoardFromTheWebsiteOpensInItsWorkspaceOverAnOpenChat() {
        websiteEnvelope = true
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        warm(board("linked-board"))
        awaitOpenBoard("Fixture linked board")
        val wide = activity!!.resources.configuration.screenWidthDp >= 600
        if (wide) {
            // Long enough for the list beside it to load, which opens its first Board only when none is open.
            compose.waitUntil(10_000) { requests.any { it.url.encodedPath == "/teams/$b/boards" } }
            compose.waitForIdle()
            awaitOpenBoard("Fixture linked board")
        }
        assertTrue("Another Board was read: ${boardReads()}", boardReads().all { it.startsWith("/teams/$b/boards/linked-board") })
        assertEquals(b, app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).getString("nuphos.workspace.lastTeamId", null))
        assertNull(app.conversationLinks.value.value)
        if (wide) return
        compose.onNodeWithContentDescription("Back").performClick()
        awaitText("Fixture first board")
        compose.onNodeWithTag("boards.list").assertIsDisplayed()
    }

    @Test fun aBoardLinkWaitsForLogin() {
        websiteEnvelope = true
        instrumentation.runOnMainSync { setState(AuthSession.State.SignedOut(null)) }
        launch(board("linked-board"))
        compose.waitUntil(5_000) { app.conversationLinks.value.value != null }
        recreate()
        assertEquals(b, app.conversationLinks.value.value?.destination?.teamId)
        assertEquals(emptyList<String>(), boardReads())
        identity()
        awaitOpenBoard("Fixture linked board")
        assertNull(app.conversationLinks.value.value)
    }

    /** Signs in as the form does, with what the app itself runs when the identity changes. */
    private fun signIn() {
        instrumentation.runOnMainSync {
            auth.onIdentityReset = originalAuth.onIdentityReset
            auth.emailSignIn("fixture@example.com", "123456")
        }
        compose.waitUntil(10_000) { auth.state is AuthSession.State.SignedIn && !auth.consentBusy }
    }
    private fun waitingBoard() {
        websiteEnvelope = true
        instrumentation.runOnMainSync { setState(AuthSession.State.SignedOut(null)) }
        launch(board("linked-board"))
        compose.waitUntil(5_000) { app.conversationLinks.value.value != null }
    }
    private fun forgetAccount() {
        app.tokenStore.clear()
        app.tokenStore.accounts = emptyList()
    }

    @Test fun aBoardLinkSurvivesARealSignIn() {
        waitingBoard()
        try {
            signIn()
            awaitOpenBoard("Fixture linked board")
            assertNull(app.conversationLinks.value.value)
        } finally { forgetAccount() }
    }

    @Test fun aBoardLinkWaitsForAiConsentAfterSignIn() {
        aiAccepted = false
        waitingBoard()
        try {
            signIn()
            awaitText("Before you use AI agents")
            assertEquals("The link was dropped before consent", b, app.conversationLinks.value.value?.destination?.teamId)
            assertEquals(emptyList<String>(), boardReads())
            compose.onNodeWithText("Agree and continue").performScrollTo().performClick()
            awaitOpenBoard("Fixture linked board")
            assertNull(app.conversationLinks.value.value)
        } finally { forgetAccount() }
    }

    @Test fun aWaitingBoardLinkIsNotOpenedForTheNextAccount() {
        aiAccepted = false
        waitingBoard()
        try {
            signIn()
            assertNotNull(app.conversationLinks.value.value)
            instrumentation.runOnMainSync { auth.addAccount() }
            assertNull("The last account's link is still waiting", app.conversationLinks.value.value)
            aiAccepted = true
            signIn()
            compose.waitUntil(10_000) { requests.any { it.url.encodedPath == "/teams" } }
            compose.waitForIdle()
            assertEquals(emptyList<String>(), boardReads())
        } finally { forgetAccount() }
    }

    @Test fun openingABoardTakesTheFailureNoticeAway() {
        websiteEnvelope = true
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        warm(board("linked-board", "507f1f77bcf86cd799439099"))
        awaitText(app.getString(R.string.boards_board_failed))
        warm(board("linked-board"))
        awaitOpenBoard("Fixture linked board")
        compose.waitForIdle()
        assertEquals("The failure notice is still over the Board", 0,
            compose.onAllNodesWithText(app.getString(R.string.boards_board_failed)).fetchSemanticsNodes().size)
    }

    @Test fun aBoardOfAnotherTeamOrADeletedOneSaysSo() {
        websiteEnvelope = true
        identity()
        launch(link())
        awaitText("Fixture content: fixture-chat")
        warm(board("linked-board", "507f1f77bcf86cd799439099"))
        awaitText(app.getString(R.string.boards_board_failed))
        assertEquals("A Board outside the account's teams was read", emptyList<String>(), boardReads())
        assertEquals(a, app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).getString("nuphos.workspace.lastTeamId", null))
        compose.onNodeWithText(app.getString(R.string.shell_ok)).performClick()
        awaitText("Fixture content: fixture-chat")
        warm(board("deleted-board"))
        awaitOpenBoard(app.getString(R.string.boards_deleted))
        assertNull(app.conversationLinks.value.value)
    }

    @Test fun invalidWebsiteEnvelopeCannotHijackOAuthOrReadContent() {
        instrumentation.runOnMainSync { setState(AuthSession.State.SignedOut(null)) }
        launch("nuphos://open?url=${Uri.encode(link())}&url=${Uri.encode(link(b))}")
        assertNull(app.conversationLinks.value.value)
        warm("nuphos://open?url=${Uri.encode("https://evil.example/teams/$a/agent/fixture-chat")}")
        instrumentation.waitForIdleSync()
        assertNull(app.conversationLinks.value.value)
        assertFalse(requests.any { it.url.encodedPath.startsWith("/agent/conversations") })
        warm("nuphos://google-callback?token=attacker")
        instrumentation.waitForIdleSync()
        assertNull(auth.token)
        assertTrue(auth.state is AuthSession.State.SignedOut)
        warm("nuphos://github-callback?state=fixture")
        compose.waitUntil(5_000) { ConnectorIntents.callback.value != null }
        assertEquals("nuphos://github-callback?state=fixture", ConnectorIntents.callback.value)
    }

    @Test fun platformManifestMatcherCoversOnlySupportedConversationPaths() {
        fun matches(url: String): Boolean {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).setPackage(app.packageName)
                .addCategory(Intent.CATEGORY_BROWSABLE).addCategory(Intent.CATEGORY_DEFAULT)
            return app.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
                .any { it.activityInfo.name == MainActivity::class.java.name }
        }
        assertTrue(matches("nuphos://open?url=${Uri.encode(link())}"))
        assertFalse(matches("nuphos://open.evil?url=${Uri.encode(link())}"))
        assertTrue(matches(link()))
        assertTrue(matches(link() + "/"))
        // Below Android 12 the manifest can only glob, so it also takes these two; the app then ignores them.
        if (Build.VERSION.SDK_INT >= 31) {
            assertFalse(matches(link() + "/extra"))
            assertFalse(matches("https://nuphos.ai/teams/$a/agent/"))
        }
        assertFalse(matches("https://nuphos.ai/teams/$a/settings"))
        assertFalse(matches(link().replace("nuphos.ai", "nuphos.ai.evil.example")))
        assertFalse(matches(link().replace("https:", "http:")))
        assertTrue(matches("nuphos://google-callback"))
        assertTrue(matches("nuphos://github-callback"))
    }
}
