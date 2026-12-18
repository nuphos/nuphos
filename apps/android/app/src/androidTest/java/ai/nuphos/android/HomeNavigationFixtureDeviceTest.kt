package ai.nuphos.android

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.res.Configuration
import android.os.ParcelFileDescriptor
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inspector.WindowInspector
import android.view.accessibility.AccessibilityNodeInfo
import android.util.DisplayMetrics
import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.input.key.Key
import android.graphics.Bitmap
import java.io.File
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.navigation.compose.rememberNavController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.*
import ai.nuphos.android.model.*
import ai.nuphos.android.session.*
import ai.nuphos.android.ui.*
import ai.nuphos.android.ui.home.HomeScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.workspace.WorkspaceSetupSheet
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.builtins.ListSerializer
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assume.assumeTrue

/** All responses are synthetic. Unknown requests fail; this client never opens a socket. */
@RunWith(AndroidJUnit4::class)
class HomeNavigationFixtureDeviceTest {
    private val compose = createComposeRule()
    private val a = Team("507f1f77bcf86cd799439011", "Fixture Alpha", role = "ADMINISTRATOR", isOwner = true)
    private val b = Team("507f1f77bcf86cd799439012", "Fixture Beta", role = "EDITOR", isOwner = false)
    private val token = "workspace-synthetic-no-credentials"
    private val requests = CopyOnWriteArrayList<Request>()
    private val unexpected = CopyOnWriteArrayList<Request>()
    @Volatile private var memberships = emptyList<Team>()
    /** When each `GET /teams` arrived, on the uptime clock. */
    private val teamReadsAt = CopyOnWriteArrayList<Long>()
    /** `GET /teams` answers 401, as once the sign-in has expired. */
    @Volatile private var teamsExpired = false
    private lateinit var savedConfiguration: Configuration
    private lateinit var savedMetrics: DisplayMetrics
    @Volatile private var archiveFailure = false
    @Volatile private var computerNotificationsFixture = false
    @Volatile private var subscribedComputer = false
    @Volatile private var archived = false
    @Volatile private var historyFailure = false
    @Volatile private var historyFamilies = false
    @Volatile private var runtimeCatalogHold: CountDownLatch? = null
    @Volatile private var runtimeCatalogFailure = false
    @Volatile private var runtimeRemoved = false
    @Volatile private var runtimeReplaced = false
    @Volatile private var signedInAgain = false
    private val createdBots = CopyOnWriteArrayList<String>()
    private lateinit var plansStore: PlansStore
    private lateinit var app: NuphosApplication
    private lateinit var agent: AgentStore
    private lateinit var auth: AuthSession
    private var savedAccess: Any? = null
    private lateinit var savedAuth: AuthSession
    private var savedLastTeam: String? = null
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @Suppress("UNCHECKED_CAST") private fun state(target: Any, name: String, delegated: Boolean = true) =
        target.javaClass.getDeclaredField(name + if (delegated) "\$delegate" else "").also { it.isAccessible = true }.get(target) as MutableState<Any?>
    private val network = object : ExternalResource() {
        override fun before() {
            app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            savedConfiguration = Configuration(app.resources.configuration)
            savedMetrics = DisplayMetrics().also { it.setTo(app.resources.displayMetrics) }
            savedAuth = app.authSession
            savedLastTeam = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).getString("nuphos.workspace.lastTeamId", null)
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                savedAccess = state(AiAccess, "state", false).value
                AiAccess.activate(token); AiAccess.grant(token)
                auth = AuthSession(app, app.tokenStore)
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
                state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                if (ChatsFixture.isListing(request) && askingBot) return@addInterceptor Response.Builder().request(request)
                    .protocol(Protocol.HTTP_1_1).code(200).message("fixture").body(
                        """{"conversations":[{"sessionId":"question-bot","teamId":"${a.id}","kind":"channel","title":"Release Lead","isOwner":true,"avatar":"05"}],"hasMore":false}""".toResponseBody(Http.jsonMedia)).build()
                if (ChatsFixture.isListing(request)) return@addInterceptor ChatsFixture.empty(request)
                requests += request
                val path = request.url.encodedPath
                val runtimeCatalog = request.method == "GET" && path in setOf("/teams/${a.id}/agent-runtimes", "/teams/${b.id}/agent-runtimes")
                val runtimeQuotas = request.method == "GET" && path in setOf("/teams/${a.id}/agent-runtimes/quota", "/teams/${b.id}/agent-runtimes/quota")
                val devices = request.method == "GET" && path == "/agent/devices" && request.url.queryParameter("teamId") in setOf(a.id,b.id)
                val subscriptions = computerNotificationsFixture && path == "/push/computer-subscriptions" &&
                    request.method == "GET"
                val updateSubscription = computerNotificationsFixture && path == "/push/computer-subscriptions/fixture-mac" &&
                    request.method == "PUT"
                val teamRead = request.method == "GET" && path == "/teams"
                val invitationsRead = request.method == "GET" && path == "/invitations"
                val discovery = request.method == "GET" && path == "/teams/discoverable"
                val favorites = request.method == "GET" && path in setOf("/teams/${a.id}/favorites", "/teams/${b.id}/favorites")
                val archive = request.method == "PATCH" && path == "/agent/conversations/fixture-chat/archive" && request.url.queryParameter("teamId") == a.id
                val detail = request.method == "GET" && path == "/agent/conversations/fixture-chat" && request.url.queryParameter("teamId") == a.id
                val credentials = request.method == "GET" && path == "/agent/credential-options"
                val consent = request.method == "GET" && path == "/auth/ai-consent"
                val connectors = request.method == "GET" && path in setOf("/teams/${a.id}/connectors", "/teams/${b.id}/connectors")
                // My connections reads the member's own accounts and whether Google ones can connect.
                val ownAccounts = request.method == "GET" && path == "/personal-credentials"
                val googleClient = request.method == "GET" && path in setOf("/teams/${a.id}/google-oauth-client", "/teams/${b.id}/google-oauth-client")
                val history = request.method == "GET" && path == "/agent/conversations" && request.url.queryParameter("teamId") in setOf(a.id, b.id)
                val plans = request.method == "GET" && path == "/agent/plans" && request.url.queryParameter("teamId") in setOf(a.id, b.id)
                val members = request.method == "GET" && path in setOf("/teams/${a.id}/members", "/teams/${b.id}/members")
                val teamInvitations = request.method == "GET" && path in setOf("/teams/${a.id}/invitations", "/teams/${b.id}/invitations")
                val leave = request.method == "POST" && path == "/teams/${a.id}/leave"
                if (teamRead) teamReadsAt += android.os.SystemClock.uptimeMillis()
                val policy = request.method == "GET" && path == "/agent/plan-approval-policy" && request.url.queryParameter("teamId") in setOf(a.id, b.id)
                val mfa = request.method == "GET" && path == "/auth/mfa"
                val mfaSetup = request.method == "POST" && path == "/auth/mfa/totp/setup"
                val endSession = request.method == "DELETE" && path == "/auth/sessions/current"
                val newBot = request.method == "POST" && path == "/agent/bots" && request.url.queryParameter("teamId") == a.id
                val newBotChat = request.method == "POST" && request.url.queryParameter("teamId") == a.id &&
                    path in setOf("/agent/channels", "/agent/conversations/fixture-bot-chat/agents")
                if (!newBot && !newBotChat && !mfa && !mfaSetup && !endSession && !subscriptions && !updateSubscription && !runtimeCatalog && !runtimeQuotas && !devices && !invitationsRead && !teamRead && !discovery && !favorites && !history && !consent && !connectors && !ownAccounts && !googleClient && !plans && !members && !teamInvitations && !leave && !policy && !credentials && !archive && !detail) unexpected += request
                var code = 200
                val body = when {
                    // Nothing archived: these tests read the history list.
                    history && request.url.queryParameter("sort") == "archived" -> """{"conversations":[],"hasMore":false}"""
                    runtimeCatalog -> {
                        check(runtimeCatalogHold?.await(15, TimeUnit.SECONDS) != false)
                        if (runtimeCatalogFailure) { code = 503; "{}" } else if (runtimeReplaced) """{"runtimes":[{"id":"replacement","provider":"codex","label":"Other Cloud","status":"active","kind":"managed"}]}""" else if (runtimeRemoved) "{\"runtimes\":[]}" else """{"runtimes":[{"id":"synthetic-cloud","provider":"codex","label":"Synthetic Cloud","status":"active","kind":"managed"}]}"""
                    }
                    runtimeQuotas -> """{"quotas":[]}"""
                    subscriptions -> if (subscribedComputer) """{"deviceIds":["fixture-mac"]}""" else """{"deviceIds":[]}"""
                    updateSubscription -> {
                        val body = okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()
                        subscribedComputer = JsonValue.parse(body)?.get("enabled")?.boolValue
                            ?: error("Missing subscription preference")
                        """{"ok":true}"""
                    }
                    devices -> if (computerNotificationsFixture)
                        """{"devices":[{"deviceId":"fixture-mac","label":"Fixture Mac","online":true},{"deviceId":"fixture-other","label":"Other computer","online":false}]}"""
                    else """{"devices":[]}"""
                    teamRead -> if (teamsExpired) { code = 401; "{}" } else { """{"teams":${Http.json.encodeToString(ListSerializer(Team.serializer()), memberships)}}""" }
                    invitationsRead -> """{"invitations":[]}"""
                    discovery -> "{\"teams\":[]}"
                    archive -> {
                        val body = okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()
                        check(JsonValue.parse(body)?.get("archived")?.boolValue == true)
                        if (archiveFailure) { code = 503; "{}" } else { archived = true; "{\"ok\":true,\"archived\":true}" }
                    }
                    detail -> """{"sessionId":"fixture-chat","title":"Synthetic active conversation","archivedAt":${if (archived) "\"2026-01-02T00:00:00Z\"" else "null"},"canManage":true,"isOwner":true,"messages":[]}"""
                    credentials -> "{}"
                    consent -> """{"version":"2026-11-23","accepted":true}"""
                    connectors -> if (accountConnectorFixture) """{"github":[{"id":"fixture-github","accountLogin":"synthetic-org","accountType":"Organization"}]}""" else "{}"
                    ownAccounts -> """{"credentials":[]}"""
                    googleClient -> """{"clientId":"fixture-client"}"""
                    favorites -> """{"entries":[],"revision":0}"""
                    history -> {
                        if (request.url.queryParameter("pendingDecision") == "true")
                            return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200)
                                .message("fixture").body("""{"conversations":[{"sessionId":"${if (askingBot) "question-bot" else "question-fixture"}","teamId":"${a.id}",${if (askingBot) "\"kind\":\"channel\"," else ""}"title":"${if (askingBot) "Release Lead" else "Synthetic question"}","isOwner":true,"inputRequests":[{"id":"q1","category":"preference","question":"Choose a color","options":["Blue","Green"]}]}],"hasMore":false}""".toResponseBody(Http.jsonMedia)).build()

                        // Archived chats are excluded from the list, matching iOS.
                        if (historyFailure) { code = 403; "{}" } else if (historyFamilies) {
                            """{"conversations":[
                                {"sessionId":"recent","title":"Recent standalone task","lastActiveAt":"2026-01-02T00:00:00Z","isOwner":true},
                                {"sessionId":"parent","title":"Task with a waiting thread","lastActiveAt":"2026-01-01T00:00:00Z","isOwner":true},
                                {"sessionId":"child","parentSessionId":"parent","title":"Waiting thread","isOwner":true,
                                 "inputRequests":[{"id":"q","category":"approval","question":"Continue?","status":"open"}]}
                            ],"nextCursor":null}"""
                        } else if (archived || request.url.queryParameter("archived") != "exclude") "{\"conversations\":[],\"nextCursor\":null}" else
                            """{"conversations":[{"sessionId":"fixture-chat","teamId":"${request.url.queryParameter("teamId")}","title":"Synthetic active conversation","archivedAt":null,"canManage":true,"isOwner":true,"createdAt":"2026-01-01T00:00:00Z"}],"nextCursor":null}"""
                    }
                    plans -> """{"plans":[],"hasMore":false}"""
                    members -> """{"members":[]}"""
                    teamInvitations -> """{"invitations":[]}"""
                    leave -> { memberships = memberships.filter { it.id != a.id }; "{}" }
                    mfa -> """{"enabled":false}"""
                    // A sign-in older than ten minutes may not start setup (the backend's rule for accounts without 2FA).
                    mfaSetup -> if (signedInAgain) """{"secret":"JBSWY3DPEHPK3PXP","otpauthUrl":"otpauth://totp/Nuphos:fixture?secret=JBSWY3DPEHPK3PXP"}"""
                        else { code = 403; """{"error":{"code":"reauth_required","message":"Sign in again","details":{"method":"sign_in"}}}""" }
                    endSession -> "{}"
                    newBot -> {
                        createdBots += okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()
                        """{"sessionId":"fixture-bot"}"""
                    }
                    newBotChat -> """{"sessionId":"fixture-bot-chat"}"""
                    else -> { code = 500; "{}" }
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                    .body(body.toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient; field.set(null, client)
            }
        }
        override fun after() {
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                if (::agent.isInitialized) agent.disposeForConsent()
                scope.cancel()
                @Suppress("DEPRECATION")
                app.resources.updateConfiguration(savedConfiguration, savedMetrics)
                NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, savedAuth)
                state(AiAccess, "state", false).value = savedAccess
                app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().apply {
                    if (savedLastTeam == null) remove("nuphos.workspace.lastTeamId") else putString("nuphos.workspace.lastTeamId", savedLastTeam)
                    remove("nuphos.resumeTwoFactor") // A failed two-factor test must not open the next test's account sheet.
                }.commit()
            }
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
            assertTrue("Unexpected requests: ${unexpected.map { it.method + " " + it.url }}", unexpected.isEmpty())
        }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)
    private fun waitText(text: String) {
        compose.waitUntil(8_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }
    private var accountConnectorFixture = false
    /** The question comes from a Bot's chat (listed under Bots) instead of a Task. */
    @Volatile private var askingBot = false
    private var homeNav: androidx.navigation.NavHostController? = null
    /** The system assist gesture handed to Home; 0 is none. */
    private val assistVoice = mutableStateOf(0L)
    private var voiceServices: ai.nuphos.android.voice.VoiceServices? = null

    private fun render(newTask: Boolean = false, compact: Boolean = false, restoration: StateRestorationTester? = null, keyboard: Boolean = false, teams: List<Team> = listOf(a, b)) {
        memberships = teams
        compose.runOnIdle {
            if (compact) {
                // Process-local fixture resources only: popup windows must also see fontScale=2.
                val config = Configuration(app.resources.configuration).apply { fontScale = 2f }
                val metrics = DisplayMetrics().also { it.setTo(app.resources.displayMetrics); it.scaledDensity = it.density * 2f }
                @Suppress("DEPRECATION")
                app.resources.updateConfiguration(config, metrics)
            }
            agent = AgentStore(token, app); agent.acceptMemberships(memberships, memberships.firstOrNull()?.id)
            auth.composerDrafts.onIdentity(NuphosUser.preview.id)
            plansStore = PlansStore(token)
            val connectors = ConnectorsStore(ConnectorApi(token))
            val content: @Composable () -> Unit = {
                val inputMode = LocalInputModeManager.current
                SideEffect { if (keyboard) inputMode.requestInputMode(InputMode.Keyboard) }
                val density = LocalDensity.current
                CompositionLocalProvider(LocalDensity provides Density(density.density, if (compact) 2f else density.fontScale),
                    LocalLayoutDirection provides if (compact) LayoutDirection.Rtl else LayoutDirection.Ltr,
                    LocalAgentStore provides agent, LocalAuthSession provides auth,
                    LocalPlansStore provides plansStore, LocalConnectorsStore provides connectors,
                    ai.nuphos.android.voice.LocalVoiceServices provides voiceServices) {
                    NuphosTheme(darkTheme = InstrumentationRegistry.getArguments().getString("fixtureDark") == "true") { Box(if (compact) Modifier.width(320.dp) else Modifier) {
                        // As in the app, home leaves on sign-out and comes back fresh on the next sign-in.
                        if (auth.state !is AuthSession.State.SignedIn) return@Box
                        if (accountConnectorFixture) {
                            LaunchedEffect(agent.selectedTeam) { connectors.select(agent.selectedTeam) }
                        }
                        val nav = rememberNavController()
                        homeNav = nav
                        if (newTask) NavHost(nav, startDestination = "fixture-home") {
                            composable("fixture-home") {
                                HomeScreen(NuphosUser.preview, nav, showComposer = true,
                                    newChatComposer = { ai.nuphos.android.ui.agent.NewChatComposer(nav) },
                                    assistVoice = assistVoice.value, onAssistVoiceOpened = { assistVoice.value = 0 })
                            }
                            composable("conversation/{id}?fresh={fresh}") {
                                androidx.compose.material3.Text("Synthetic task destination")
                            }
                            composable("channel/{id}") { androidx.compose.material3.Text("Synthetic Bot chat") }
                        } else HomeScreen(NuphosUser.preview, nav, showComposer = false)
                    } }
                }
            }
            if (restoration != null) restoration.setContent(content) else compose.setContent(content)
        }
        if (teams.isEmpty()) return
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-workspace-picker").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-workspace-picker").assertIsDisplayed()
    }
    private fun pressSystemBack() {
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
        compose.waitForIdle()
    }
    private fun select(route: String) {
        if (route in listOf("chats", "agent", "inbox", "boards")) compose.onNodeWithTag("home-tab-$route").performClick()
        else if (route == "runtimes") compose.onNodeWithTag("home-runtimes").performClick()
        else error("Unknown home destination $route")
        compose.waitForIdle()
    }
    private fun selectedTabs(): List<String> = listOf("chats", "agent", "inbox", "boards").filter { route ->
        compose.onNodeWithTag("home-tab-$route").fetchSemanticsNode().config
            .getOrElseNullable(androidx.compose.ui.semantics.SemanticsProperties.Selected) { null } == true
    }
    private fun assertFixedListSelectors() = assertTrue(requests.filter { it.url.encodedPath == "/agent/conversations" }.all {
        // The Archived list reads the same path: only archived rows, so it has nothing to exclude.
        it.url.queryParameter("scope") == "mine" && if (it.url.queryParameter("sort") == "archived") it.url.queryParameter("archived") == null
            else it.url.queryParameter("sort") == "activity" && it.url.queryParameter("archived") == "exclude"
    })
    private fun noWrites() = assertTrue(requests.none { it.method != "GET" })
    private fun shot(name: String) {
        compose.waitForIdle()
        Thread.sleep(250) // Wait for the platform popup window to draw before capturing its pixels.
        val file = File(app.getExternalFilesDir(null), "navigation-$name.png")
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        try { file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } } finally { bitmap.recycle() }
    }
    @Test fun newTaskComposerMeetsKeyboardAndGreetingFits() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        val registry = InstrumentationRegistry.getInstrumentation()
        val automation = registry.uiAutomation
        val serviceInfo = automation.serviceInfo
        val originalFlags = serviceInfo.flags
        serviceInfo.flags = originalFlags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        automation.serviceInfo = serviceInfo

        fun keyboardTop(): Int? = compose.runOnIdle {
            val decor = WindowInspector.getGlobalWindowViews().firstOrNull { it.hasWindowFocus() }
                ?: return@runOnIdle null
            val insets = decor.rootWindowInsets ?: return@runOnIdle null
            val ime = insets.getInsets(WindowInsets.Type.ime()).bottom
            if (ime == 0) return@runOnIdle null
            decor.context.getSystemService(WindowManager::class.java).currentWindowMetrics.bounds.bottom - ime
        }
        fun shell(command: String) =
            ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command)).bufferedReader().use { it.readText().trim() }
        val previousImeSetting = shell("settings get secure show_ime_with_hard_keyboard")

        try {
            shell("settings put secure show_ime_with_hard_keyboard 1")
            render(newTask = true)
            select("agent")
            compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("home-create").performClick()
            compose.onNodeWithTag("new-task-sheet").assertIsDisplayed()
            compose.waitUntil(8_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
            // #6196: the sheet is its own window. A tap before that window has focus shows the keyboard,
            // and the focus change that follows hides it again.
            compose.waitUntil(8_000) { compose.runOnIdle { WindowInspector.getGlobalWindowViews().lastOrNull()?.hasWindowFocus() == true } }
            compose.onNode(hasSetTextAction()).performClick()
            // #6196: the keyboard sometimes never shows. A stopped keyboard app does exactly that, so say whether it ran.
            if (runCatching { compose.waitUntil(8_000) { keyboardTop() != null } }.isFailure) {
                val ime = shell("settings get secure default_input_method").substringBefore('/')
                val keys = listOf("mCurMethodId", "mHasMainConnection", "mBoundToMethod", "mInputShown", "mCurFocusedWindow", "mImeWindowVis", "reason=")
                fail("The keyboard did not show within 8 s (#6196). ime=$ime pid=[${shell("pidof $ime")}]\n" +
                    shell("dumpsys input_method").lines().filter { line -> keys.any { it in line } }.takeLast(30).joinToString("\n"))
            }
            automation.waitForIdle(300, 5_000)
            compose.waitForIdle()

            val imeTop = requireNotNull(keyboardTop())
            val composer = compose.onNodeWithTag("chat-composer-surface").fetchSemanticsNode().boundsInWindow
            assertEquals("Composer bottom should meet the IME", imeTop.toFloat(), composer.bottom, 2f)
            compose.onNodeWithContentDescription(app.getString(R.string.send)).assertIsDisplayed()

            val greetingText = app.getString(R.string.new_task_welcome_name, NuphosUser.preview.name.orEmpty().substringBefore(' '))
            val greeting = compose.onNodeWithText(greetingText)
            val shortScreen = InstrumentationRegistry.getArguments().getString("newTaskShortScreen") == "true"
            fun greetingExposed(): Boolean {
                val roots = automation.windows.mapNotNull { it.root }.filter { it.packageName == app.packageName }
                assertTrue("Expected a Nuphos accessibility window", roots.isNotEmpty())
                fun visibleGreeting(node: AccessibilityNodeInfo): Boolean {
                    return (node.isVisibleToUser && node.text?.toString() == greetingText) ||
                        (0 until node.childCount).any { node.getChild(it)?.let(::visibleGreeting) == true }
                }
                return roots.any(::visibleGreeting)
            }
            if (shortScreen) {
                greeting.assertIsNotDisplayed()
                assertFalse("Hidden greeting should not be exposed to accessibility", greetingExposed())
            } else {
                greeting.assertIsDisplayed()
                compose.waitUntil(8_000) { greetingExposed() }
            }
            shot("3799-keyboard-open")

            compose.onNode(hasSetTextAction()).performTextClearance()
            compose.onNode(hasSetTextAction()).performTextInput("Synthetic keyboard draft")
            val draft = compose.onNodeWithText("Synthetic keyboard draft")
            compose.waitUntil(8_000) { draft.isDisplayed() }
            pressSystemBack()
            compose.waitUntil(8_000) { keyboardTop() == null && draft.isDisplayed() && greeting.isDisplayed() }
            compose.onNodeWithTag("new-task-sheet").assertIsDisplayed()
            compose.waitUntil(8_000) { greetingExposed() }
            shot("3799-keyboard-closed")
            compose.onNodeWithTag("new-task-cancel").performClick()
            compose.onNodeWithTag("new-task-sheet").assertDoesNotExist()
            noWrites()
        } finally {
            if (previousImeSetting in setOf("0", "1")) {
                shell("settings put secure show_ime_with_hard_keyboard $previousImeSetting")
            } else {
                shell("settings delete secure show_ime_with_hard_keyboard")
            }
            serviceInfo.flags = originalFlags
            automation.serviceInfo = serviceInfo
        }
    }

    @Test fun newTaskSheetCancelAndReopenPreservesDraft() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        render(newTask = true)
        select("agent")
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        shot("new-task-entry")
        compose.onNodeWithTag("home-create").performClick()
        compose.onNodeWithTag("new-task-sheet").assertIsDisplayed()
        compose.onNode(androidx.compose.ui.test.hasSetTextAction()).assertIsFocused()
        shot("new-task-open")
        compose.onNode(androidx.compose.ui.test.hasSetTextAction()).performTextClearance()
        compose.onNode(androidx.compose.ui.test.hasSetTextAction()).performTextInput("Synthetic new task draft")
        compose.onNodeWithTag("new-task-cancel").performClick()
        compose.onNodeWithTag("new-task-sheet").assertDoesNotExist()
        compose.onNodeWithTag("home-create").performClick()
        shot("new-task-draft")
        compose.onNodeWithText("Synthetic new task draft").assertIsDisplayed()
        noWrites()
    }

    @Test fun newTaskShareOpensSheetAndKeepsFileInDraft() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        app.incomingShares.cancel()
        kotlinx.coroutines.runBlocking { app.incomingShares.awaitIdle() }
        render(newTask = true)
        select("runtimes")
        compose.onNodeWithTag("home-runtimes-close").assertIsDisplayed()
        val key = ai.nuphos.android.session.ComposerDrafts.Key(NuphosUser.preview.id, a.id,
            ai.nuphos.android.session.ComposerDrafts.Destination.NewChat)
        kotlinx.coroutines.runBlocking {
            val id = requireNotNull(app.incomingShares.begin(NuphosUser.preview.id))
            val file = ai.nuphos.android.model.ComposerAttachment(name = "synthetic-note.txt",
                kind = ai.nuphos.android.model.ComposerAttachment.Kind.File("fixture".toByteArray(), "text/plain"))
            app.incomingShares.loaded(id, "Shared synthetic note", app.incomingShares.prepare(listOf(file)))
            app.incomingShares.choose(id, key)
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("new-task-sheet").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Shared synthetic note", substring = true).assertIsDisplayed()
        compose.onNodeWithTag("home-runtimes-close").assertDoesNotExist()
        shot("new-task-shared")
        compose.onNodeWithText("TXT").assertIsDisplayed()
        compose.runOnIdle { assertEquals(listOf("synthetic-note.txt"), app.incomingShares.attachments(key).map { it.name }) }
        noWrites()
    }

    private fun fixtureVoice(permission: Boolean, takes: MutableList<String>) = ai.nuphos.android.voice.VoiceServices(
        object : ai.nuphos.android.voice.VoiceSettings { override var prompt = ai.nuphos.android.voice.DEFAULT_WHISPER_PROMPT },
        object : ai.nuphos.android.voice.WhisperTransport {
            override suspend fun transcribe(file: File, token: String, teamId: String, prompt: String) =
                ai.nuphos.android.voice.Transcript("Synthetic dictated words", "english")
        },
        { object : ai.nuphos.android.voice.VoiceTake {
            private var file: File? = null
            override fun start() { takes += "start"; file = File.createTempFile("assist-fixture", ".m4a", app.cacheDir).apply { writeText("synthetic audio") } }
            override fun level() = .5f
            override fun stop() = requireNotNull(file)
            override fun cancel() { file?.delete() }
        } },
        microphonePermissionGranted = { permission },
    )

    @Test fun assistGestureOpensNewTaskAndStartsVoiceWithoutSending() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        val takes = mutableListOf<String>()
        voiceServices = fixtureVoice(true, takes)
        render(newTask = true)
        select("chats")
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        shot("assist-before")
        compose.runOnIdle { assistVoice.value = 1 }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("new-task-sheet").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(8_000) { compose.onAllNodesWithContentDescription("Cancel voice input").fetchSemanticsNodes().isNotEmpty() }
        shot("assist-recording-fixture")
        assertEquals(listOf("start"), takes)
        // A second gesture while listening does not start a second take or a second sheet.
        compose.runOnIdle { assistVoice.value = 2 }
        compose.waitForIdle()
        assertEquals(listOf("start"), takes)
        assertEquals(1, compose.onAllNodesWithTag("new-task-sheet").fetchSemanticsNodes().size)
        noWrites()
    }

    /**
     * Run by hand, passing `-e assistMicrophoneDenied true` with the microphone not yet granted: the system
     * permission dialog appears, "Don't allow" is chosen, and the new task stays as an empty, usable composer.
     */
    @Test fun assistGestureWithMicrophoneDeniedKeepsTheEmptyComposer() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("assistMicrophoneDenied") == "true")
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        val takes = mutableListOf<String>()
        voiceServices = fixtureVoice(false, takes)
        render(newTask = true)
        select("chats")
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle { assistVoice.value = 1 }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("new-task-sheet").fetchSemanticsNodes().isNotEmpty() }
        // Waits for the person (or the script) to answer the system dialog.
        // While the system dialog is in front there is no Compose window to read, so keep trying.
        val deadline = System.currentTimeMillis() + 90_000
        while (System.currentTimeMillis() < deadline) {
            val failed = try { compose.onAllNodesWithText("Voice input failed").fetchSemanticsNodes().isNotEmpty() } catch (_: IllegalStateException) { false }
            if (failed) break
            Thread.sleep(500)
        }
        shot("assist-microphone-denied")
        assertTrue(takes.isEmpty())
        compose.onNodeWithText("OK").performClick()
        compose.onNodeWithTag("new-task-sheet").assertIsDisplayed()
        compose.onNode(androidx.compose.ui.test.hasSetTextAction()).assertTextEquals("")
        noWrites()
    }

    @Test fun newTaskWithoutNameUsesGenericGreeting() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        render(newTask = true)
        select("agent")
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle { state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview.copy(name = "")) }
        compose.onNodeWithTag("home-create").performClick()
        compose.onNode(hasSetTextAction()).assertIsFocused()
        // Which greeting is chosen, not where it lands: with the keyboard up, a short screen
        // squeezes the centred greeting out of view, so being on screen depends on the emulator.
        compose.onNodeWithText(app.getString(R.string.new_task_welcome)).assertExists()
        val named = app.getString(R.string.new_task_welcome_name, "\u0000").substringBefore("\u0000")
        compose.onNodeWithText(named, substring = true).assertDoesNotExist()
        shot("new-task-unnamed")
        noWrites()
    }
    @Test fun newTaskSubmitDismissesSheetAndHandsOffPrompt() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        render(newTask = true)
        select("agent")
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-create").performClick()
        compose.onNode(hasSetTextAction()).performTextClearance()
        compose.onNode(hasSetTextAction()).performTextInput("Synthetic submitted task")
        compose.onNodeWithContentDescription(app.getString(R.string.send)).performClick()
        waitText("Synthetic task destination")
        compose.onNodeWithTag("new-task-sheet").assertDoesNotExist()
        compose.runOnIdle { assertEquals("Synthetic submitted task", agent.pendingPrompt?.text) }
        noWrites() // Stops at the conversation handoff; never sends a real agent request.
    }
    @Test fun newTaskTeamSwitchClosesSheetAndIsolatesDraft() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        render(newTask = true)
        select("agent")
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-create").performClick()
        compose.onNode(androidx.compose.ui.test.hasSetTextAction()).performTextInput("Team A private draft")
        compose.runOnIdle { agent.select(b) }
        compose.onNodeWithTag("new-task-sheet").assertDoesNotExist()
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-create").performClick()
        compose.onNodeWithText("Team A private draft").assertDoesNotExist()
        noWrites()
    }

    @Test fun bottomTabsSwitchRestoreAndKeepUtilityDestinationsReachable() {
        val restoration = androidx.compose.ui.test.junit4.StateRestorationTester(compose)
        render(restoration = restoration)
        select("agent")
        waitText("Synthetic active conversation")
        for (route in listOf("chats", "agent", "inbox", "boards")) {
            select(route)
            compose.onNodeWithTag("home-tab-$route").assertIsSelected()
            shot("bottom-tabs-$route")
        }
        // The tab that was open comes back, whichever it was.
        restoration.emulateSavedInstanceStateRestore()
        assertEquals("The tab selected after the restore", listOf("boards"), selectedTabs())
        select("inbox")
        restoration.emulateSavedInstanceStateRestore()
        assertEquals("The tab selected after the restore", listOf("inbox"), selectedTabs())
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("inbox-badge", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("inbox-badge", useUnmergedTree = true).assert(androidx.compose.ui.test.SemanticsMatcher.expectValue(
            androidx.compose.ui.semantics.SemanticsProperties.ContentDescription,
            listOf(app.getString(ai.nuphos.android.R.string.shell_inbox_badge, 1)),
        ))
        shot("bottom-tabs-inbox")
        compose.onNodeWithTag("home-runtimes").assertIsDisplayed()
        compose.onNodeWithContentDescription("Account").assertIsDisplayed()
        shot("bottom-tabs-utilities")
        select("agent")
        waitText("Synthetic active conversation")
        assertEquals(a.id, agent.selectedTeam?.id)
        noWrites()
        shot("bottom-tabs-tasks")
    }

    @Test fun computerNotificationsDefaultOffAndPersistPerComputer() {
        computerNotificationsFixture = true
        render()
        compose.onNodeWithContentDescription(app.getString(ai.nuphos.android.R.string.home_toolbar_account)).performClick()
        compose.onNodeWithText(app.getString(ai.nuphos.android.R.string.account_computer_alerts)).performScrollTo().performClick()
        waitText("Fixture Mac")
        val mac = compose.onNodeWithTag("computer-notifications.fixture-mac")
        val other = compose.onNodeWithTag("computer-notifications.fixture-other")
        mac.assertIsOff()
        other.assertIsOff()
        mac.performClick()
        compose.waitUntil(8_000) { subscribedComputer }
        mac.assertIsOn()
        other.assertIsOff()
        mac.performClick()
        compose.waitUntil(8_000) { !subscribedComputer }
        mac.assertIsOff()
        assertEquals(2, requests.count { it.method == "PUT" && it.url.encodedPath == "/push/computer-subscriptions/fixture-mac" })
    }

    @Test fun accountShowsIntegrationsAndPersistsAvatarPreference() {
        accountConnectorFixture = true
        render()
        val previous = app.botAvatarsEnabled
        try {
            compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).performClick()
            compose.onNodeWithText(app.getString(R.string.account_connectors)).performScrollTo().performClick()
            compose.onNodeWithTag("account-connectors-title").assertIsDisplayed()
            compose.onNodeWithTag("connector-catalog-list").assertIsDisplayed()
            compose.onNodeWithTag("connectors-connected-entry").assertIsDisplayed()
            // The connected list pushes over the whole Connectors page inside the sheet, and system Back pops it.
            compose.onNodeWithTag("connectors-connected-entry").performClick()
            compose.onNode(hasTestTag("connectors-connected-title") and hasAnyAncestor(hasTestTag("account-sheet"))).assertIsDisplayed()
            pressSystemBack()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("connectors-connected-title").fetchSemanticsNodes().isEmpty() }
            compose.onNodeWithTag("account-connectors-title").assertIsDisplayed()
            compose.onNodeWithTag("connector-catalog-list").assertIsDisplayed()
            // Source control follows the cloud categories, below the first screen.
            compose.waitUntil(8_000) {
                runCatching { compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasTestTag("personal-github")) }.isSuccess
            }
            compose.onNodeWithTag("personal-github").assertIsDisplayed()
            shot("account-connectors")
            // The team's connectors share the one catalog, in their categories.
            compose.waitUntil(8_000) {
                runCatching { compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasText("synthetic-org", substring = true)) }.isSuccess
            }
            compose.onNodeWithTag("connector-catalog-list").performScrollToNode(hasTestTag("connector-search"))
            compose.onNodeWithTag("connector-search").performTextInput("Linear")
            compose.onNodeWithTag("team-linear").assertIsDisplayed()
            shot("account-connector-catalog")
            compose.onNodeWithTag("account-page-back").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("account-connectors-title").fetchSemanticsNodes().isEmpty() }
            compose.onNodeWithTag("account-bot-avatars").performScrollTo().performClick()
            compose.runOnIdle { assertEquals(!previous, app.botAvatarsEnabled) }
            compose.onNodeWithText(app.getString(R.string.account_bot_avatars_help)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(app.getString(R.string.profile_group_app_icon)).performScrollTo()
            shot("account-appearance")
            compose.onNodeWithTag("account-version").performScrollTo().assertIsDisplayed()
            shot("account-version")
            noWrites()
        } finally {
            compose.runOnIdle { app.updateBotAvatars(previous) }
        }
    }

    /** As iOS's: the empty Bots tab says what a Bot is, and the top bar's "+" makes the first one. */
    @Test fun emptyBotsTabSaysWhatABotIsAndPointsAtCreate() {
        render()
        compose.onNodeWithTag("home-tab-chats").assertIsSelected()
        compose.waitUntil(8_000) { agent.channelsLoaded && agent.hasSelectableRuntimes == true }
        compose.onNodeWithTag("home-tab-chats").assertIsSelected()
        waitText(app.getString(R.string.chats_empty_title))
        compose.onNodeWithText(app.getString(R.string.chats_empty_body)).assertIsDisplayed()
        shot("bots-empty")
        compose.onAllNodesWithText(app.getString(R.string.chats_new_bot)).assertCountEquals(0)
        compose.onNodeWithTag("home-create").assertIsEnabled().performClick()
        compose.onNodeWithText(app.getString(R.string.home_toolbar_new_bot)).assertIsEnabled().performClick()
        reach("New Bot did not open") { compose.onAllNodesWithText(app.getString(R.string.chats_new_bot_name)) }
        noWrites()
    }

    /** The Inbox's question, open on its detail page. */
    private fun openInboxQuestion() {
        render(newTask = true)
        select("inbox")
        waitText("Choose a color")
        compose.waitUntil(8_000) { agent.channelsLoaded }
        compose.onNodeWithText("Choose a color").performClick()
        compose.onNodeWithTag("inbox-detail").assertIsDisplayed()
    }

    /** After a conversation opened from the Inbox: Back lands on [tab]'s list, with no question open. */
    private fun assertBackLandsOnList(tab: String, other: String) {
        // The list is behind the conversation on a phone: Back reveals it.
        pressSystemBack()
        compose.waitUntil(8_000) { runCatching { compose.onNodeWithTag("home-tab-$tab").assertIsSelected() }.isSuccess }
        compose.onNodeWithTag("home-tab-$other").assertIsNotSelected()
        compose.onNodeWithTag("home-tab-inbox").assertIsNotSelected()
        compose.onNodeWithTag("home-tab-$tab").assertIsSelected()
        compose.onNodeWithTag("inbox-detail").assertDoesNotExist()
        // The question is not selected anymore: the Inbox lists it again, not its page.
        select("inbox")
        compose.onNodeWithTag("inbox-detail").assertDoesNotExist()
        waitText("Choose a color")
        noWrites()
    }

    @Test fun theDetailsArrowOpensABotsChatOverTheBotsList() {
        askingBot = true
        openInboxQuestion()
        compose.onNodeWithTag("inbox-open").performClick()
        waitText("Synthetic task destination")
        assertBackLandsOnList("chats", "agent")
    }

    @Test fun theDetailsArrowOpensATaskOverTheTasksList() {
        openInboxQuestion()
        compose.onNodeWithTag("inbox-open").performClick()
        waitText("Synthetic task destination")
        assertBackLandsOnList("agent", "chats")
    }

    @Test fun aPushOpeningABotsChatLeavesTheInboxForBots() {
        askingBot = true
        render(newTask = true)
        select("inbox")
        waitText("Choose a color")
        compose.waitUntil(8_000) { agent.channelsLoaded }
        compose.runOnIdle { homeNav!!.navigate("channel/question-bot") }
        waitText("Synthetic Bot chat")
        assertBackLandsOnList("chats", "agent")
    }

    @Test fun aPushOpeningATaskLeavesTheInboxForTasks() {
        render(newTask = true)
        select("inbox")
        waitText("Choose a color")
        compose.waitUntil(8_000) { agent.channelsLoaded }
        compose.runOnIdle { homeNav!!.navigate("conversation/question-fixture") }
        waitText("Synthetic task destination")
        assertBackLandsOnList("agent", "chats")
    }

    @Test fun toolbarNewTaskOpensAndDismissesWithoutChangingTabs() {
        render()
        select("inbox")
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        shot("home-toolbar")
        compose.onNodeWithTag("home-create").performClick()
        shot("home-create-menu")
        compose.onNodeWithText(app.getString(R.string.home_toolbar_new_task)).performClick()
        compose.onNodeWithTag("new-task-sheet").assertIsDisplayed()
        shot("home-toolbar-new-task")
        compose.onNodeWithTag("new-task-cancel").performClick()
        compose.onNodeWithTag("new-task-sheet").assertDoesNotExist()
        compose.onNodeWithTag("home-tab-inbox").assertIsSelected()
        noWrites()
    }

    /** #3947: New Bot was greyed out here. Now Create asks for a runtime, then makes the Bot on the one picked. */
    @Test fun staleRuntimeChoiceAsksForARuntimeBeforeMakingABot() {
        render(newTask = true)
        select("inbox")
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        compose.runOnIdle {
            val selection = auth.runtimeSelections.bind(NuphosUser.preview.id, a.id)
            selection.saveCatalog(listOf(AgentRuntime("synthetic-cloud", "codex", "Synthetic Cloud", "active", "managed")))
            assertTrue(selection.select("synthetic-cloud"))
            runtimeReplaced = true; agent.refreshRuntimes()
        }
        compose.waitUntil(8_000) { agent.creationRuntimes?.singleOrNull()?.id == "replacement" }
        compose.onNodeWithTag("home-create").assertIsEnabled().performClick()
        shot("stale-runtime-create-menu")
        compose.onNodeWithText(app.getString(R.string.home_toolbar_new_bot)).assertIsEnabled().performClick()
        compose.onNodeWithTag("new-bot-name").performTextInput("Atlas")
        val create = app.getString(R.string.chats_new_bot_create)
        compose.onNodeWithText(create).assertIsEnabled().performClick()

        val use = app.getString(R.string.agent_use_runtime_named, "Other Cloud")
        reach("Create did not ask for a runtime") { compose.onAllNodesWithContentDescription(use) }
        compose.onNodeWithText(app.getString(R.string.agent_choose_runtime)).assertIsDisplayed()
        assertTrue("A Bot was made before a runtime was picked", createdBots.isEmpty())
        // Closing the picker keeps the sheet and the name, and still makes nothing.
        pressSystemBack()
        compose.onNodeWithTag("new-bot-sheet").assertExists()
        compose.onNodeWithText("Atlas").assertExists()
        assertTrue(createdBots.isEmpty())

        compose.onNodeWithText(create).performClick()
        reach("Create did not ask again") { compose.onAllNodesWithContentDescription(use) }
        compose.onNodeWithContentDescription(use).performScrollTo().performClick()
        reach("The Bot's chat did not open after picking a runtime") { compose.onAllNodesWithText("Synthetic Bot chat") }
        val sent = JsonValue.parse(createdBots.single())
        assertEquals("Atlas", sent?.get("title")?.stringValue)
        assertEquals("replacement", sent?.get("runtimeId")?.stringValue)
        compose.runOnIdle { assertEquals("replacement", auth.runtimeSelections.bind(NuphosUser.preview.id, a.id).selectedId) }
    }

    @Test fun sharedTaskWhileToolbarSheetIsOpenHasOnlyOneSheetAndKeepsDraft() {
        app.incomingShares.identityReset()
        kotlinx.coroutines.runBlocking { app.incomingShares.bindAccount(NuphosUser.preview.id) }
        render(newTask = true)
        select("inbox")
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        compose.onNodeWithTag("home-create").performClick()
        compose.onNodeWithText(app.getString(R.string.home_toolbar_new_task)).performClick()
        compose.onNodeWithTag("new-task-sheet").assertIsDisplayed()
        val key = ComposerDrafts.Key(NuphosUser.preview.id, a.id, ComposerDrafts.Destination.NewChat)
        kotlinx.coroutines.runBlocking {
            val id = requireNotNull(app.incomingShares.begin(NuphosUser.preview.id))
            app.incomingShares.loaded(id, "Toolbar shared draft", emptyList())
            app.incomingShares.choose(id, key)
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Toolbar shared draft", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("new-task-sheet").assertCountEquals(1)
        compose.onNodeWithText("Toolbar shared draft", substring = true).assertIsDisplayed()
        noWrites()
    }

    @Test fun toolbarCreationUsesCurrentRuntimeAvailability() {
        render()
        select("inbox")
        val create = compose.onNodeWithTag("home-create")
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        create.performClick()
        compose.onNodeWithText(app.getString(ai.nuphos.android.R.string.home_toolbar_new_bot)).assertIsDisplayed()
        compose.onNodeWithText(app.getString(ai.nuphos.android.R.string.home_toolbar_new_task)).assertIsDisplayed()
        pressSystemBack()
        runtimeRemoved = true
        compose.runOnIdle { agent.refreshRuntimes() }
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == false }
        create.assertIsNotEnabled()
        noWrites()
    }

    @Test fun bottomTabsRemainUsableAfterHistoryFailureAndTeamSwitch() {
        historyFailure = true
        render()
        compose.waitUntil(8_000) { agent.phaseError != null }
        select("inbox")
        compose.runOnIdle { agent.select(b) }
        compose.onNodeWithTag("home-tab-inbox").assertIsSelected()
        select("agent")
        compose.onNodeWithTag("home-tab-agent").assertIsSelected()
        compose.runOnIdle { assertEquals(b.id, agent.selectedTeam?.id) }
        noWrites()
    }

    @Test fun repeatedDetailsWaitsForFreshCatalogAndDoesNotManageRemovedRuntime() {
        render(); select("agent"); waitText("Synthetic active conversation"); select("runtimes")
        waitText("Cloud")
        compose.onNodeWithTag("runtime-row-synthetic-cloud").performScrollTo().performClick()
        waitText("Refresh runtime")
        pressSystemBack()
        runtimeCatalogHold = CountDownLatch(1)
        try {
            compose.onNodeWithTag("runtime-row-synthetic-cloud").performScrollTo().performClick()
            waitText("Manage runtimes")
            compose.onNodeWithText("Refresh runtime").assertDoesNotExist()
            compose.onNodeWithText("Save name").assertDoesNotExist()
            runtimeCatalogFailure = true
            runtimeCatalogHold!!.countDown()
            waitText("We could not confirm the runtime result. Refresh saved state before continuing.")
            compose.onNodeWithText("Refresh runtime").assertDoesNotExist()
            compose.onNodeWithText("Save name").assertDoesNotExist()
            runtimeCatalogFailure = false; runtimeRemoved = true
            compose.onNodeWithText("Retry runtime list").performScrollTo().performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithText("This runtime is unavailable.").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Save name").assertDoesNotExist()
            noWrites()
        } finally { runtimeCatalogHold?.countDown() }
    }
    @Test fun runtimesDestinationAndExistingManageSheetPreserveComposerSelectionAndWorkspace() {
        render(); select("agent"); waitText("Synthetic active conversation"); select("runtimes")
        waitText("Cloud")
        compose.onNodeWithTag("runtime-row-synthetic-cloud").performScrollTo().performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Refresh runtime").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Save name").assertIsNotEnabled()
        pressSystemBack()
        assertEquals(a.id, agent.selectedTeam?.id)
        assertNull(auth.runtimeSelections.bind(NuphosUser.preview.id, a.id).selectedId)
        pressSystemBack()
        compose.onNodeWithTag("home-tab-agent").assertIsSelected()
        waitText("Synthetic active conversation")
        noWrites()
    }
    @Test fun homeHasNoTitleRowSearchOrFilter() {
        render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithTag("home-search").assertDoesNotExist()
        compose.onNodeWithContentDescription("Search").assertDoesNotExist()
        compose.onNodeWithTag("home-filter").assertDoesNotExist()
        compose.onNodeWithContentDescription("Filter tasks").assertDoesNotExist()
        shot("agents-toolbar")
        assertFixedListSelectors(); noWrites()
    }

    @Test fun withoutATeamNoTabIsNamedAboveTheList() {
        render(teams = emptyList())
        waitText(app.getString(ai.nuphos.android.R.string.shell_no_team_title))
        // As iOS's home (HomeView.swift `.navigationTitle("")`): the tab's name is only on its tab.
        for ((route, label) in listOf("chats" to "Bots", "agent" to "Tasks", "inbox" to "Inbox")) {
            select(route)
            compose.onNodeWithTag("home-tab-$route").assertIsSelected()
            // As iOS's AgentPage and InboxPage: each no-team page is the shared `SetupEmptyState`.
            compose.onNodeWithTag(if (route == "inbox") "inbox.no-team" else "home.no-team").assertIsDisplayed()
            compose.onAllNodesWithText(label).assertCountEquals(1)
            shot("no-team-$route")
        }
        noWrites()
    }

    /** `TeamSwitcherPopover`'s rows, avatar, divider and last row, read back from the layout. */
    @Test fun teamSwitcherUsesTheIosMeasures() {
        render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithTag("home-workspace-picker").performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("team-switcher").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        val density = compose.density.density
        fun dp(px: Float) = px / density
        val list = compose.onNodeWithTag("team-switcher").fetchSemanticsNode().boundsInRoot
        // No header of its own: the first row sits 26 under the list's top, 12 in from its sides.
        compose.onNodeWithTag("workspace-picker-title").assertDoesNotExist()
        val first = compose.onNodeWithTag("team-option-${a.id}").assertIsSelected().fetchSemanticsNode().boundsInRoot
        assertEquals(26f, dp(first.top - list.top), 0.5f)
        assertEquals(12f, dp(first.left - list.left), 0.5f)
        assertEquals(12f, dp(list.right - first.right), 0.5f)
        assertEquals(52f, dp(first.height), 0.5f)
        compose.onNodeWithTag("team-option-${b.id}").assertIsNotSelected()
        // The avatar: 28 square, 8 in, its initials on the placeholder.
        val avatar = compose.onNodeWithTag("team-avatar:${a.id}", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertEquals(28f, dp(avatar.width), 0.5f)
        assertEquals(28f, dp(avatar.height), 0.5f)
        assertEquals(8f, dp(avatar.left - first.left), 0.5f)
        assertEquals(first.center.y, avatar.center.y, density)
        val name = compose.onNode(hasText(a.name) and hasAnyAncestor(hasTestTag("team-option-${a.id}")), useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertEquals(12f, dp(name.left - avatar.right), 0.5f)
        // The check: 16, 8 from the row's end, only on the current team.
        val check = compose.onNodeWithTag("team-current", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertEquals(16f, dp(check.width), 0.5f)
        assertEquals(8f, dp(first.right - check.right), 0.5f)
        compose.onAllNodesWithTag("team-current", useUnmergedTree = true).assertCountEquals(1)
        // One hairline under each team and one above Team members, 48 in from the row's start to its end.
        val dividers = compose.onAllNodesWithTag("team-divider", useUnmergedTree = true).fetchSemanticsNodes().map { it.boundsInRoot }
        assertEquals(3, dividers.size)
        assertEquals(first.bottom, dividers[0].top, 1f)
        assertEquals(48f, dp(dividers[0].left - first.left), 0.5f)
        assertEquals(first.right, dividers[0].right, 1f)
        assertTrue(dividers[0].height <= 1f)
        // Create team, then Team members under its own hairline: each a 28 box holding a 16 glyph, as tall as a team's row.
        val create = compose.onNode(hasTestTag("team-create") and hasText(app.getString(R.string.shell_create_workspace)))
            .assertHasClickAction().fetchSemanticsNode().boundsInRoot
        assertEquals(52f, dp(create.height), 0.5f)
        assertEquals(dividers[1].top, create.top, 1f)
        assertEquals(create.bottom, dividers[2].top, 1f)
        val members = compose.onNode(hasTestTag("team-members") and hasText(app.getString(R.string.members_title)))
            .assertHasClickAction().fetchSemanticsNode().boundsInRoot
        assertEquals(52f, dp(members.height), 0.5f)
        assertTrue(members.top >= dividers[2].top)
        listOf("team-create-mark", "team-members-mark").forEach {
            val mark = compose.onNodeWithTag(it, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
            assertEquals(28f, dp(mark.width), 0.5f)
            assertEquals(avatar.left, mark.left, 1f)
        }
        shot("team-switcher")
        noWrites()
    }

    private fun openTeamMembersFromTheToolbar() {
        render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithTag("home-workspace-picker").performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("team-members").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("team-members").performClick()
        awaitMembersPage()
    }

    /** The Account page's own Members row, or with [switcher] its Team row and that page's Team members. */
    private fun openTeamMembersFromAccount(switcher: Boolean = false) {
        render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).performClick()
        val row = app.getString(if (switcher) R.string.profile_workspace else R.string.members_entry)
        compose.waitUntil(8_000) { inAccount(row).fetchSemanticsNodes().isNotEmpty() }
        inAccount(row).onFirst().performScrollTo().performClick()
        if (switcher) {
            compose.waitUntil(8_000) { compose.onAllNodesWithTag("team-members").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("team-members").performClick()
        }
        awaitMembersPage()
    }

    private fun inAccount(text: String) = compose.onAllNodes(hasText(text) and hasAnyAncestor(hasTestTag("account-sheet")))

    private fun awaitMembersPage() {
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("members-title").fetchSemanticsNodes().isNotEmpty() }
        fun read(path: String) = requests.any { it.method == "GET" && it.url.encodedPath == path }
        compose.waitUntil(8_000) { read("/teams/${a.id}/members") && read("/teams/${a.id}/invitations") }
        // Reads that other work starts on its own come first: wait for 3 s without one, so only closing can start the next.
        val opened = android.os.SystemClock.uptimeMillis()
        compose.waitUntil(20_000) {
            android.os.SystemClock.uptimeMillis() - maxOf(opened, teamReadsAt.lastOrNull() ?: 0L) >= 3_000
        }
    }

    /** Renames the team elsewhere, then [close]s the members page, which must read the teams again. */
    private fun assertClosingReadsTheTeamsAgain(close: () -> Unit) {
        val before = teamReadsAt.size
        // A rename made while the page was open: closing it must bring the new name to the toolbar, as on iOS.
        memberships = listOf(a.copy(name = "Fixture Alpha Renamed"), b)
        val closed = android.os.SystemClock.uptimeMillis()
        close()
        runCatching { compose.waitUntil(3_000) { teamReadsAt.size > before } }
        val after = teamReadsAt.drop(before).map { it - closed }
        assertTrue("Closing Team members must read the teams again within 2 s; reads after Close (ms): $after",
            after.firstOrNull()?.let { it < 2_000 } == true)
        awaitToolbarTeam("Fixture Alpha Renamed")
        compose.onNodeWithTag("members-title").assertDoesNotExist()
        noWrites()
    }

    private fun awaitToolbarTeam(name: String) {
        runCatching {
            compose.waitUntil(8_000) {
                compose.onAllNodes(hasText(name) and hasAnyAncestor(hasTestTag("home-workspace-picker")), useUnmergedTree = true)
                    .fetchSemanticsNodes().isNotEmpty()
            }
        }
        assertEquals("The toolbar's team", name, agent.selectedTeam?.name)
        compose.onNode(hasText(name) and hasAnyAncestor(hasTestTag("home-workspace-picker")), useUnmergedTree = true).assertExists()
    }

    @Test fun teamMembersFromTheSwitcherReadsTheTeamsAgainWhenClosed() {
        openTeamMembersFromTheToolbar()
        assertClosingReadsTheTeamsAgain { compose.onNodeWithTag("members-close").performClick() }
        compose.onNodeWithTag("account-sheet").assertDoesNotExist()
    }

    @Test fun teamMembersFromTheSwitcherSignsOutWhenTheSignInExpired() {
        openTeamMembersFromTheToolbar()
        teamsExpired = true
        compose.onNodeWithTag("members-close").performClick()
        runCatching { compose.waitUntil(8_000) { auth.state is AuthSession.State.SignedOut } }
        assertEquals("An expired sign-in found on Close signs out, as when home loads",
            AuthSession.State.SignedOut(NuphosApi.Failure.Unauthorized.message), auth.state)
    }

    @Test fun teamMembersFromAccountReadsTheTeamsAgainOnBack() {
        openTeamMembersFromAccount()
        assertClosingReadsTheTeamsAgain { compose.onNodeWithTag("account-page-back").performClick() }
        // Back returns to the Account page, whose Team row has the new name too.
        compose.onNodeWithTag("account-sheet-title").assertIsDisplayed()
        inAccount("Fixture Alpha Renamed").onFirst().assertExists()
    }

    @Test fun teamMembersFromAccountsSwitcherReadsTheTeamsAgainOnBack() {
        openTeamMembersFromAccount(switcher = true)
        assertClosingReadsTheTeamsAgain { pressSystemBack() }
        // Back returns to the switcher, which lists the new name.
        compose.onNode(hasTestTag("team-option-${a.id}") and hasAnyAncestor(hasTestTag("account-sheet")))
            .assertIsDisplayed().assertTextContains("Fixture Alpha Renamed")
    }

    @Test fun teamMembersFromAccountReadsTheTeamsAgainWhenTheSheetIsDismissed() {
        openTeamMembersFromAccount()
        // The scrim's own action: like a drag down, it dismisses the whole sheet with the members page still open.
        val scrim = compose.onNodeWithContentDescription(app.getString(androidx.compose.ui.R.string.close_sheet))
        assertClosingReadsTheTeamsAgain { scrim.performSemanticsAction(SemanticsActions.OnClick) }
        compose.onNodeWithTag("account-sheet").assertDoesNotExist()
    }

    @Test fun leavingATeamFromAccountSelectsARemainingTeam() {
        openTeamMembersFromAccount()
        compose.onNodeWithTag("members-leave").performScrollTo().performClick()
        compose.onNodeWithTag("confirm-action").performClick()
        awaitToolbarTeam(b.name)
        compose.onNodeWithTag("account-sheet").assertDoesNotExist()
        assertEquals(listOf("/teams/${a.id}/leave"), requests.filter { it.method != "GET" }.map { it.url.encodedPath })
    }

    @Test fun teamSwitchKeepsTheFixedListSelectors() {
        render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithTag("home-workspace-picker").performClick()
        compose.onNodeWithText(b.name).performScrollTo().performClick()
        compose.waitUntil(8_000) { requests.any { it.url.encodedPath == "/agent/conversations" && it.url.queryParameter("teamId") == b.id } }
        assertFixedListSelectors(); noWrites()
    }

    @Test fun taskFamiliesWaitingOnAQuestionAppearFirst() {
        historyFamilies = true
        render()
        select("agent")
        waitText("Task with a waiting thread")
        waitText("Recent standalone task")
        val waiting = compose.onNodeWithText("Task with a waiting thread").fetchSemanticsNode().boundsInRoot.top
        val recent = compose.onNodeWithText("Recent standalone task").fetchSemanticsNode().boundsInRoot.top
        assertTrue(waiting < recent)
        shot("task-family-order")
        noWrites()
    }

    /** iOS's inline bar: Close leading, the title centred, Add computer trailing and opening the connect guide. */
    @Test fun computersSheetHeaderMatchesIosAndAddsAComputer() {
        render()
        select("runtimes")
        val close = compose.onNodeWithTag("home-runtimes-close").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        val add = compose.onNodeWithTag("home-runtimes-add").assertIsDisplayed().assertContentDescriptionEquals("Add computer")
            .fetchSemanticsNode().boundsInRoot
        val title = compose.onNodeWithText("Computers & runtimes").assertIsDisplayed().fetchSemanticsNode().boundsInRoot
        assertTrue(close.right <= title.left && title.right <= add.left)
        // The sheet is its own full-width window, so centre against the screen rather than one root.
        assertEquals(app.resources.displayMetrics.widthPixels / 2f, title.center.x, 2f)
        shot("computers-header")
        compose.onNodeWithTag("home-runtimes-add").performClick()
        val setup = app.getString(ai.nuphos.android.R.string.box_setup)
        waitText(setup)
        shot("computers-add")
        // Closing the guide hands control back to the header, so + opens it again.
        compose.onNode(hasContentDescription(app.getString(ai.nuphos.android.R.string.agent_close_runtime_picker))).performClick()
        compose.waitUntil(8_000) { compose.onAllNodesWithText(setup).fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("home-runtimes-add").performClick()
        waitText(setup)
        noWrites()
    }

    @Test fun computersSheetSurvivesSavedState() {
        val restoration = StateRestorationTester(compose)
        render(restoration = restoration)
        select("runtimes")
        compose.onNodeWithTag("home-runtimes-close").assertIsDisplayed()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("home-runtimes-close").assertIsDisplayed()
        compose.onNodeWithTag("home-runtimes-close").performClick()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("home-runtimes-close").assertDoesNotExist()
        noWrites()
    }

    @Test fun selectedPageSurvivesSavedState() {
        val restoration = StateRestorationTester(compose)
        render(restoration = restoration); select("inbox")
        select("runtimes")
        pressSystemBack()
        compose.onNodeWithTag("home-tab-inbox").assertIsSelected()
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithTag("home-tab-inbox").assertIsSelected()
        noWrites()
    }
    @Test fun compactRtlLargeFontAllEntriesRemainReachable() {
        render(compact = true)
        for (route in listOf("chats", "agent", "inbox", "boards")) compose.onNodeWithTag("home-tab-$route").assertIsDisplayed()
        compose.onNodeWithTag("home-runtimes").assertIsDisplayed()
        compose.onNodeWithContentDescription("Account").assertIsDisplayed()
        shot("rtl-large-toolbar"); compose.onNodeWithTag("home-filter").assertDoesNotExist()
        noWrites()
    }

    @Test fun deniedHistoryDoesNotBlockNavigationOrAlterWorkspace() {
        historyFailure = true; render()
        select("runtimes")
        pressSystemBack()
        compose.onNodeWithTag("home-tab-chats").assertIsSelected()
        compose.runOnIdle { assertNotNull(agent.phaseError); assertEquals(a.id, agent.selectedTeam?.id) }
        noWrites()
    }
    @Test fun archiveRequiresConfirmationAndRemovesTheRowFromTheList() {
        render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithText("Synthetic active conversation").performTouchInput { longClick() }
        compose.onNodeWithText("Archive").performClick(); waitText("Archive task?")
        compose.onNodeWithText("Cancel").performClick(); assertFalse(archived); noWrites()
        compose.onNodeWithText("Synthetic active conversation").performTouchInput { longClick() }
        compose.onNodeWithText("Archive").performClick(); waitText("Archive task?")
        compose.onAllNodesWithText("Archive").onLast().performClick()
        compose.waitUntil(8_000) { archived && agent.conversations.isEmpty() && agent.rowActionSessionId == null }
        compose.onNodeWithText("Synthetic active conversation").assertDoesNotExist()
        assertEquals(1, requests.count { it.method == "PATCH" })
        assertTrue(requests.none { it.method !in setOf("GET", "PATCH") })
        assertFixedListSelectors()
    }

    @Test fun archiveFailureKeepsTheRowAndOffersExplicitRetry() {
        archiveFailure = true; render(); select("agent"); waitText("Synthetic active conversation")
        compose.onNodeWithText("Synthetic active conversation").performTouchInput { longClick() }
        compose.onNodeWithText("Archive").performClick(); waitText("Archive task?")
        compose.onAllNodesWithText("Archive").onLast().performClick()
        waitText("Action failed. Refresh the list and try again.")
        assertFalse(archived); compose.onNodeWithText("Synthetic active conversation").assertExists()
        archiveFailure = false; compose.onAllNodesWithText("Archive").onLast().performClick()
        compose.waitUntil(8_000) { archived && agent.conversations.isEmpty() && agent.rowActionSessionId == null }
        assertEquals(2, requests.count { it.method == "PATCH" })
    }

    /** Saved where CI collects it (the android-device-tests artifact), unlike [shot]. */
    private fun evidence(name: String) {
        compose.waitForIdle()
        Thread.sleep(250) // Wait for the platform popup window to draw before capturing its pixels.
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        try { File(dir, "two-factor-resume-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) } } finally { bitmap.recycle() }
    }

    private fun signIn() = compose.runOnIdle {
        AiAccess.activate(token); AiAccess.grant(token)
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        state(auth, "state").value = AuthSession.State.SignedIn(NuphosUser.preview)
    }

    @Test fun signingInAgainToTurnOnTwoFactorComesBackToIt() {
        render()
        compose.onNodeWithContentDescription("Account").performClick()
        compose.onNodeWithText("Two-factor authentication").performScrollTo().performClick()
        waitText("Turn on")
        compose.onNodeWithText("Turn on").performClick()
        waitText("Sign in again to turn on two-factor authentication.")
        evidence("two-factor-sign-in-again")
        compose.onNodeWithText("Sign out and sign in again").performClick()
        compose.waitUntil(8_000) { auth.state is AuthSession.State.SignedOut }

        signedInAgain = true
        signIn()
        // Captured either way: the screen this sign-in lands on is the change under review.
        try { waitText("Turn on") } finally { evidence("two-factor-after-sign-in") }
        compose.onNodeWithText("Turn on").performClick()
        waitText("JBSW Y3DP EHPK 3PXP")

        // Only that one sign-in comes back; the next one opens home as usual.
        compose.runOnIdle { auth.signOut() }
        compose.waitUntil(8_000) { auth.state is AuthSession.State.SignedOut }
        signIn()
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("home-workspace-picker").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("account-sheet-title").assertDoesNotExist()
        compose.onNodeWithText("Turn on").assertDoesNotExist()
    }

    // Ways into the product from home (#4205). One test per path, named after the path,
    // starting on home and tapping what a person taps. A change that removes one of these
    // has to change the test that says, by name, what it removes. Where an entry sits is
    // not asserted, only that it is there and opens what it names.

    /** Waits for what [find] matches, failing with [missing] rather than a bare timeout. */
    private fun reach(missing: String, find: () -> SemanticsNodeInteractionCollection) =
        assertTrue(missing, runCatching { compose.waitUntil(8_000) { find().fetchSemanticsNodes().isNotEmpty() } }.isSuccess)

    @Test fun homeReachesTheInboxAndAQuestionInIt() {
        render()
        reach("Home has no Inbox") { compose.onAllNodesWithTag("home-tab-inbox") }
        select("inbox")
        reach("The Inbox lists no open question to answer") { compose.onAllNodesWithTag("inbox-question", useUnmergedTree = true) }
        noWrites()
    }

    @Test fun homeReachesComputersAndRuntimes() {
        render()
        reach("Home has no way into Computers & runtimes") { compose.onAllNodesWithTag("home-runtimes") }
        compose.onNodeWithTag("home-runtimes").assertHasClickAction().performClick()
        reach("Computers & runtimes did not open") { compose.onAllNodesWithTag("home-runtimes-close") }
        noWrites()
    }

    @Test fun homeReachesTheAccount() {
        render()
        reach("Home has no way into the Account") { compose.onAllNodesWithContentDescription("Account") }
        compose.onNodeWithContentDescription("Account").assertHasClickAction().performClick()
        reach("The Account did not open") { compose.onAllNodesWithTag("account-sheet-title") }
        noWrites()
    }

    @Test fun homeReachesConnectors() {
        render()
        reach("Home has no way into the Account") { compose.onAllNodesWithContentDescription("Account") }
        compose.onNodeWithContentDescription("Account").performClick()
        reach("The Account has no Connectors") { compose.onAllNodesWithText("Connectors") }
        compose.onNodeWithText("Connectors").performScrollTo().performClick()
        reach("Connectors did not open") {
            compose.onAllNodesWithTag("connector-catalog-list")
        }
        noWrites()
    }

    /** #5825: "+" follows its tab. On Tasks it makes a Task at once; Inbox keeps the menu. */
    @Test fun homeReachesNewTaskAndNewBot() {
        render()
        compose.waitUntil(8_000) { agent.hasSelectableRuntimes == true }
        reach("Home has no Create") { compose.onAllNodesWithTag("home-create") }
        val newTask = app.getString(R.string.home_toolbar_new_task)
        val newBot = app.getString(R.string.home_toolbar_new_bot)
        select("agent")
        compose.onNodeWithTag("home-tab-agent").assertIsSelected()
        compose.onNodeWithTag("home-create").assertIsEnabled().performClick()
        reach("Create on Tasks did not open New Task") { compose.onAllNodesWithTag("new-task-sheet") }
        compose.onAllNodesWithText(newBot).assertCountEquals(0)
        compose.onNodeWithTag("new-task-cancel").performClick()
        compose.onNodeWithTag("new-task-sheet").assertDoesNotExist()

        // Inbox keeps the menu, with both.
        select("inbox")
        compose.onNodeWithTag("home-create").performClick()
        reach("Create on Inbox offers no New Task") { compose.onAllNodesWithText(newTask) }
        compose.onNodeWithText(newBot).assertIsEnabled().performClick()
        reach("New Bot did not open") { compose.onAllNodesWithText(app.getString(R.string.chats_new_bot_name)) }
        noWrites()
    }
}
