package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import android.os.SystemClock
import androidx.compose.runtime.MutableState
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.SavedAccount
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.PermissionMode
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.LaunchConsent
import ai.nuphos.android.session.LaunchLists
import ai.nuphos.android.session.PermissionPick
import ai.nuphos.android.ui.NuphosRoot
import ai.nuphos.android.ui.theme.NuphosTheme
import java.io.File
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A launch with a saved account opens Home from the device, then checks it with the server (#5221).
 * Every request is answered here, on the device; no server or credentials are used.
 */
@RunWith(AndroidJUnit4::class)
class LaunchWithoutNetworkDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val app = inst.targetContext.applicationContext as NuphosApplication
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val requests = CopyOnWriteArrayList<String>()
    private val token = "synthetic-launch-token"
    private val otherToken = "synthetic-other-token"
    private val ada = NuphosUser("synthetic-ada", "ada@example.invalid", "Ada Lovelace", "ada")
    private val grace = NuphosUser("synthetic-grace", "grace@example.invalid", "Grace Hopper", "grace")
    private val team = "aaaaaaaaaaaaaaaaaaaaaaaa"
    private lateinit var tokens: TokenStore
    private lateinit var consent: LaunchConsent
    private val lists by lazy { LaunchLists.preferences(app) }
    private var consentBefore: String? = null
    private var accessBefore: Any? = null
    private lateinit var revokedBefore: () -> Unit
    private var auth: AuthSession? = null

    /** `ok`, `offline` or `rejected`, and whom `/auth/me` names. */
    @Volatile private var me = "ok"
    @Volatile private var meUser = "synthetic-ada"
    /** `accepted`, `withdrawn`, `changed` or `offline`. */
    @Volatile private var aiConsent = "accepted"
    private val meHeld = CountDownLatch(1)
    @Volatile private var meRelease: CountDownLatch? = null
    /** Holds the Tasks listing until released, so a launch can be seen before the server answers it. */
    @Volatile private var tasksRelease: CountDownLatch? = null

    private fun ago(seconds: Long) = java.time.Instant.now().minusSeconds(seconds).toString()
    @Suppress("UNCHECKED_CAST")
    private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    private val consentPrefs get() = app.getSharedPreferences("nuphos.launch-consent", Context.MODE_PRIVATE)

    @Before fun setUp() {
        inst.uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        accessBefore = accessState().value
        revokedBefore = AiAccess.onRevoked
        AiAccess.onRevoked = {}
        inst.runOnMainSync { AiAccess.revoke() }
        consentBefore = consentPrefs.getString("accepted", null)
        consent = LaunchConsent.preferences(app)
        // An earlier test may have left the lists it showed, and a launch would open on them.
        lists.forget(token)
        lists.forget(otherToken)
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("launch_fixture_$name", mode)
        }
        tokens = TokenStore(context)
        tokens.clear()
        tokens.accounts = listOf(SavedAccount(BackendOrigin.current, ada, token))
        tokens.write(token)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            requests += "${request.method} $path"
            fun reply(code: Int, body: String) = Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
                .code(code).message("launch fixture").body(body.toResponseBody(Http.jsonMedia)).build()
            if (path == "/auth/me") {
                meHeld.countDown()
                meRelease?.let { check(it.await(15, TimeUnit.SECONDS)) { "Held /auth/me not released" } }
                return@addInterceptor when (me) {
                    "offline" -> throw IOException("Synthetic offline")
                    "rejected" -> reply(401, "{}")
                    else -> {
                        val user = if (meUser == ada.id) ada else grace
                        reply(200, """{"id":"${user.id}","name":"${user.name}","username":"${user.username}","email":"${user.email}","avatarURL":""}""")
                    }
                }
            }
            if (me == "offline") throw IOException("Synthetic offline")
            if (path == "/agent/conversations" && request.url.queryParameter("kind") == null && request.url.queryParameter("bots") == null)
                tasksRelease?.let { check(it.await(15, TimeUnit.SECONDS)) { "Held tasks not released" } }
            when {
                path == "/auth/ai-consent" && request.method == "GET" -> when (aiConsent) {
                    "offline" -> throw IOException("Synthetic offline")
                    "withdrawn" -> reply(200, """{"version":"${AccountApi.AI_CONSENT_VERSION}","accepted":false}""")
                    "changed" -> reply(200, """{"version":"2099-01-01","accepted":true}""")
                    else -> reply(200, """{"version":"${AccountApi.AI_CONSENT_VERSION}","accepted":true}""")
                }
                path == "/auth/sessions/current" -> reply(204, "")
                path == "/teams" -> reply(200, """{"teams":[{"id":"$team","name":"Example Labs"}]}""")
                path == "/agent/conversations" && request.url.queryParameter("kind") == "channel" -> reply(200, """{"conversations":[
                    {"sessionId":"chat-one","teamId":"$team","title":"Weekly planning","kind":"channel","isOwner":true,"createdAt":"${ago(7_200)}","lastActiveAt":"${ago(600)}"}]}""")
                path == "/agent/conversations" && request.url.queryParameter("bots") == "true" -> reply(200, """{"conversations":[]}""")
                path == "/agent/conversations" -> reply(200, """{"conversations":[
                    {"sessionId":"launch-one","teamId":"$team","title":"Draft the release notes","isOwner":true,"createdAt":"${ago(7_200)}","lastActiveAt":"${ago(300)}"},
                    {"sessionId":"launch-two","teamId":"$team","title":"Check the staging deploy","isOwner":true,"createdAt":"${ago(86_400)}","lastActiveAt":"${ago(3_600)}"}]}""")
                path.endsWith("/favorites") -> reply(200, """{"entries":[],"revision":0}""")
                path.endsWith("/members") -> reply(200, """{"members":[]}""")
                path.endsWith("/agent-runtimes/quota") -> reply(200, """{"quotas":[]}""")
                path.endsWith("/agent-runtimes") -> reply(200, """{"runtimes":[{"id":"r1","provider":"codex","label":"Example runtime","status":"active","kind":"external"}]}""")
                path == "/agent/plans" -> reply(200, """{"plans":[]}""")
                path == "/agent/devices" -> reply(200, """{"devices":[]}""")
                path == "/agent/credential-options" -> reply(200, """{"options":{}}""")
                else -> reply(200, "{}")
            }
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, client)
        }
    }

    @After fun tearDown() {
        meRelease?.countDown()
        tasksRelease?.countDown()
        auth?.let { session ->
            val scope = AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(session) as CoroutineScope
            runBlocking { scope.coroutineContext[Job]!!.children.toList().forEach { it.cancelAndJoin() } }
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        tokens.accounts = emptyList()
        tokens.clear()
        consentPrefs.edit().apply { consentBefore?.let { putString("accepted", it) } ?: remove("accepted") }.commit()
        AiAccess.onRevoked = revokedBefore
        inst.runOnMainSync { accessState().value = accessBefore }
    }

    private fun launch(): AuthSession {
        lateinit var session: AuthSession
        inst.runOnMainSync { session = AuthSession(app, tokens) }
        auth = session
        compose.setContent { NuphosTheme { NuphosRoot(session) } }
        return session
    }

    private fun awaitText(text: String) = compose.waitUntil(10_000) {
        compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
    }

    /** Opens a Home page by hand, so the launch's own pick of a page never moves it. */
    private fun showPage(route: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("home-tab-$route").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-tab-$route").performClick()
    }

    private fun showTasks() { showPage("chats"); showPage("agent") }

    @Test fun savedAccountOpensHomeBeforeTheServerAnswers() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        meRelease = CountDownLatch(1)
        val auth = launch()
        assertTrue(meHeld.await(10, TimeUnit.SECONDS))
        compose.waitUntil(10_000) { auth.aiAllowed }
        assertEquals(AuthSession.State.SignedIn(ada), auth.state)
        showTasks()
        awaitText("Draft the release notes")
        capture("launch-1-home-before-auth-me")
        meRelease!!.countDown()
        compose.waitUntil(10_000) { requests.contains("GET /auth/ai-consent") && !auth.consentBusy }
        assertTrue(auth.aiAllowed)
        assertEquals(token, tokens.read())
    }

    @Test fun offlineLaunchStaysOnHome() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        me = "offline"
        val auth = launch()
        compose.waitUntil(10_000) { requests.contains("GET /auth/me") }
        compose.waitUntil(10_000) { auth.aiAllowed }
        compose.onNodeWithText("We could not reach Nuphos", substring = true).assertDoesNotExist()
        compose.waitForIdle()
        assertEquals(AuthSession.State.SignedIn(ada), auth.state)
        assertTrue(auth.aiAllowed)
        assertEquals(token, tokens.read())
        capture("launch-2-offline-home")
        // The next resume checks again, and an answer from the server then confirms the account.
        me = "ok"
        compose.runOnIdle { auth.onHostResumed() }
        compose.waitUntil(10_000) { requests.contains("GET /auth/ai-consent") && !auth.consentBusy }
        assertTrue(auth.aiAllowed)
    }

    @Test fun tryAgainAfterAnOfflineLaunchReadsTeamsAgain() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        me = "offline"
        val auth = launch()
        compose.waitUntil(10_000) { auth.aiAllowed }
        // Teams failed with the rest: the list has no team to read until they are read again.
        showTasks()
        awaitText("Couldn't load tasks")
        me = "ok"
        compose.onNodeWithText("Try again").performClick()
        awaitText("Draft the release notes")
        assertTrue("teams read again", requests.count { it == "GET /teams" } >= 2)
        capture("retry-1-list-after-try-again")
    }

    @Test fun offlineConsentCheckKeepsHome() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        aiConsent = "offline"
        val auth = launch()
        compose.waitUntil(10_000) { requests.contains("GET /auth/ai-consent") && !auth.consentBusy }
        compose.waitForIdle()
        assertTrue(auth.aiAllowed)
        assertNull(auth.consentError)
        compose.onNodeWithText("Couldn’t verify your AI sharing choice").assertDoesNotExist()
    }

    @Test fun rejectedTokenSignsOut() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        rememberLists(token)
        me = "rejected"
        val auth = launch()
        compose.waitUntil(10_000) { auth.state is AuthSession.State.SignedOut }
        assertEquals(AuthSession.State.SignedOut("This account’s session expired. Sign in again."), auth.state)
        assertFalse(auth.aiAllowed)
        assertNull(tokens.read())
        assertEquals(listOf(SavedAccount(BackendOrigin.current, ada, null)), tokens.accounts)
        assertFalse(consent.accepted(token, ada.id))
        assertNull("a rejected login forgets its lists", lists.read(token))
        awaitText("This account’s session expired. Sign in again.")
        capture("launch-3-rejected-signs-out")
    }

    @Test fun anotherUsersTokenSignsOut() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        meUser = "synthetic-grace"
        val auth = launch()
        compose.waitUntil(10_000) { auth.state is AuthSession.State.SignedOut }
        assertNull(tokens.read())
        assertFalse(auth.aiAllowed)
    }

    @Test fun consentForAnotherAccountWaitsForTheServer() {
        consent.remember(token, "synthetic-grace", AccountApi.AI_CONSENT_VERSION)
        meRelease = CountDownLatch(1)
        val auth = launch()
        assertTrue(meHeld.await(10, TimeUnit.SECONDS))
        compose.waitForIdle()
        assertEquals(AuthSession.State.Restoring, auth.state)
        assertFalse(auth.aiAllowed)
        meRelease!!.countDown()
        // Access opens just before the answer is saved, so wait for the saved answer itself.
        compose.waitUntil(10_000) { auth.aiAllowed && consent.accepted(token, ada.id) }
        assertEquals("synthetic-ada", auth.user?.id)
    }

    @Test fun withdrawnConsentReturnsToTheNotice() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        aiConsent = "withdrawn"
        val auth = launch()
        compose.waitUntil(10_000) { requests.contains("GET /auth/ai-consent") && !auth.consentBusy }
        assertFalse(auth.aiAllowed)
        awaitText("Before you use AI agents")
        assertFalse(consent.accepted(token, ada.id))
    }

    @Test fun changedNoticeReturnsToRecovery() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        aiConsent = "changed"
        val auth = launch()
        compose.waitUntil(10_000) { requests.contains("GET /auth/ai-consent") && !auth.consentBusy }
        assertFalse(auth.aiAllowed)
        awaitText("Couldn’t verify your AI sharing choice")
        assertFalse(consent.accepted(token, ada.id))
    }

    private fun row(id: String, title: String, kind: String? = null, secondsAgo: Long = 900) = AgentConversation(
        sessionId = id, teamId = team, title = title, kind = kind, isOwner = true,
        lastActiveAt = java.time.Instant.now().minusSeconds(secondsAgo),
    )

    /** What an earlier launch of [login] showed: one task, and one chat. */
    private fun rememberLists(login: String) = lists.remember(login, LaunchLists.Lists(
        Team(team, "Example Labs"),
        conversations = listOf(row("cached-task", "Plan the launch")),
        channels = listOf(row("cached-chat", "Design review", kind = "channel")),
        bots = emptyList(),
    ))

    @Test fun offlineLaunchShowsTheListsSeenLast() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        rememberLists(token)
        me = "offline"
        val auth = launch()
        compose.waitUntil(10_000) { auth.aiAllowed }
        showTasks()
        awaitText("Plan the launch")
        compose.onNodeWithText("Couldn't load tasks").assertDoesNotExist()
        capture("lists-1-offline-tasks")
        showPage("chats")
        awaitText("Design review")
        capture("lists-2-offline-chats")
    }

    @Test fun theListsSeenLastShowWhileTheServerAnswers() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        rememberLists(token)
        tasksRelease = CountDownLatch(1)
        launch()
        showTasks()
        awaitText("Plan the launch")
        tasksRelease!!.countDown()
        awaitText("Draft the release notes")
        compose.onNodeWithText("Plan the launch").assertDoesNotExist()
        compose.waitUntil(10_000) { lists.read(token)?.conversations?.firstOrNull()?.title == "Draft the release notes" }
        compose.waitUntil(10_000) { lists.read(token)?.channels?.map { it.title } == listOf("Weekly planning") }
    }

    @Test fun anotherLoginsListsNeverOpen() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        rememberLists(otherToken)
        me = "offline"
        val auth = launch()
        compose.waitUntil(10_000) { auth.aiAllowed }
        showTasks()
        awaitText("Couldn't load tasks")
        compose.onNodeWithText("Plan the launch").assertDoesNotExist()
        assertNotNull("another login keeps its own lists", lists.read(otherToken))
    }

    @Test fun signingOutForgetsTheLists() {
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        val auth = launch()
        showTasks()
        awaitText("Draft the release notes")
        compose.waitUntil(10_000) { lists.read(token) != null }
        compose.runOnIdle { auth.signOut() }
        compose.waitUntil(10_000) { auth.state is AuthSession.State.SignedOut }
        compose.waitForIdle()
        assertNull(lists.read(token))
    }

    /** Opens New Task and its settings, and returns the mode its Permissions row shows. */
    private fun newTaskMode(): PermissionMode {
        showTasks()
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("home-create").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("composer-settings").fetchSemanticsNodes().isNotEmpty() }
        // Not a touch: New Task focuses its field, and the rising keyboard can move the sheet after performClick has
        // read the chip's position, so the tap lands on the scrim and closes the sheet (#9223).
        compose.onNodeWithTag("composer-settings").performSemanticsAction(SemanticsActions.OnClick)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("composer-setting-permissions").fetchSemanticsNodes().isNotEmpty() }
        return shownMode()
    }

    private fun shownMode(): PermissionMode {
        val row = compose.onNodeWithTag("composer-setting-permissions").fetchSemanticsNode()
        return PermissionMode.entries.single { hasText(it.title).matches(row) }
    }

    /** Switches from the account in use to [to], another saved one. */
    private fun switchAccount(auth: AuthSession, to: SavedAccount) {
        compose.runOnIdle { meUser = to.user.id; auth.selectAccount(to.id) }
        compose.waitUntil(10_000) { auth.user?.id == to.user.id && auth.aiAllowed }
    }

    /** A switch can finish before a frame is drawn, which keeps Home on screen across accounts (#9223). */
    @Test fun theTabsAnswerAfterASwitchWithNoFrameBetween() {
        val first = tokens.accounts.single()
        val second = SavedAccount(BackendOrigin.current, grace, otherToken)
        tokens.accounts = listOf(first, second)
        consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
        val auth = launch()
        showTasks()
        awaitText("Draft the release notes")
        switchAccount(auth, second)
        showTasks()

        compose.mainClock.autoAdvance = false
        inst.runOnMainSync { meUser = first.user.id; auth.selectAccount(first.id) }
        val deadline = SystemClock.uptimeMillis() + 10_000
        var switched = false
        while (!switched) {
            assertTrue("The switch never finished", SystemClock.uptimeMillis() < deadline)
            Thread.sleep(20)
            inst.runOnMainSync { switched = auth.user?.id == first.user.id && auth.aiAllowed }
        }
        compose.mainClock.autoAdvance = true

        showPage("agent")
        compose.onNodeWithTag("home-tab-agent").assertIsSelected()
    }

    @Test fun aPermissionPickStaysWithItsAccount() {
        val prefs = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
        val keys = listOf("", ".", ".${ada.id}", ".${grace.id}").map { PermissionPick.DEVICE_KEY + it }
        val before = keys.associateWith { prefs.getString(it, null) }
        prefs.edit().apply { keys.forEach(::remove) }.commit()
        try {
            val first = tokens.accounts.single()
            val second = SavedAccount(BackendOrigin.current, grace, otherToken)
            tokens.accounts = listOf(first, second)
            consent.remember(token, ada.id, AccountApi.AI_CONSENT_VERSION)
            val auth = launch()
            val start = newTaskMode()
            val picked = PermissionMode.entries.first { it != start }
            compose.onNodeWithTag("composer-setting-permissions").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("popover-choice-${picked.raw}").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("popover-choice-${picked.raw}").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("composer-setting-permissions").fetchSemanticsNodes().isNotEmpty() && shownMode() == picked }
            capture("account-1-first-picks")

            switchAccount(auth, second)
            val other = newTaskMode()
            capture("account-2-second-account")
            assertEquals("The second account never picked, so it starts in the default", start, other)

            switchAccount(auth, first)
            val back = newTaskMode()
            capture("account-3-first-again")
            assertEquals("The first account keeps its pick", picked, back)
        } finally {
            prefs.edit().apply { before.forEach { (key, value) -> if (value == null) remove(key) else putString(key, value) } }.commit()
        }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        Thread.sleep(1_000)
        val directory = File(inst.targetContext.getExternalFilesDir(null), "launch-evidence").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        File(directory, "$name.png").outputStream().use { check(bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
