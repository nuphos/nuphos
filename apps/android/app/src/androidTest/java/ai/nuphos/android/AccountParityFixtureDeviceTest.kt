package ai.nuphos.android

import android.content.Context
import androidx.activity.compose.setContent
import androidx.compose.runtime.MutableState
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import kotlinx.serialization.json.*
import kotlinx.coroutines.*
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/** The outer rule replaces both HTTP clients before the real root Activity exists. */
@RunWith(AndroidJUnit4::class)
class AccountParityFixtureDeviceTest {
    private val compose = createAndroidComposeRule<MainActivity>()
    private data class Read(val method: String, val path: String)
    private val requests = CopyOnWriteArrayList<Read>()
    private val unexpected = CopyOnWriteArrayList<Read>()
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val authSnapshot = mutableMapOf<String, Any?>()
    private lateinit var app: NuphosApplication
    private var accessSnapshot: Any? = null
    private val extraAuthSessions = mutableListOf<AuthSession>()
    private fun settleAuth(session: AuthSession) {
        val scope = AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(session) as CoroutineScope
        runBlocking { scope.coroutineContext[Job]!!.children.toList().forEach { it.cancelAndJoin() } }
    }
    private var savedToken: String? = null
    private var savedAccounts = emptyList<ai.nuphos.android.data.SavedAccount>()
    private var preferences: Map<String, *> = emptyMap<String, Any>()
    private var launchConsent: Map<String, *> = emptyMap<String, Any>()
    private fun launchConsentPreferences() = app.getSharedPreferences("nuphos.launch-consent", Context.MODE_PRIVATE)
    @Volatile private var rejectRestoredToken = false
    @Volatile private var consentReadMode = "valid"
    @Volatile private var rejectConsentWrite = false
    @Volatile private var draftTeam = false
    @Volatile private var draftNavigation = false
    @Volatile private var accepted = false
    @Volatile private var failStatus = false
    @Volatile private var ambiguousSubmission = false
    @Volatile private var receipt: String? = null
    @Volatile private var validDeletionBody = false
    @Volatile private var validEmailBody = false
    @Volatile private var heldPath: String? = null
    private val heldEntered = CountDownLatch(1)
    private val releaseHeld = CountDownLatch(1)
    @Volatile private var profileName = "Account fixture user"
    private val user = """{"id":"account-fixture-user","name":"Account fixture user","username":"account_fixture","email":"account-fixture@example.invalid","avatarURL":""}"""

    @Suppress("UNCHECKED_CAST")
    private fun accessState() = AiAccess::class.java.getDeclaredField("state").also { it.isAccessible = true }
        .get(AiAccess) as MutableState<Any?>

    private val network = object : ExternalResource() {
        override fun before() {
            app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            // A fresh install would otherwise cover the first test that reaches Home with the notification prompt.
            InstrumentationRegistry.getInstrumentation().uiAutomation.grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
            settleAuth(app.authSession)
            savedToken = app.tokenStore.read()
            savedAccounts = app.tokenStore.accounts
            preferences = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).all.toMap()
            launchConsent = launchConsentPreferences().all.toMap()
            // Start as a fresh install, whatever an earlier test or run left: a saved fixture account with a
            // remembered launch consent makes the restore open Home and read teams before agreement, and a
            // remembered workspace or chats change what Home loads. after() puts the device's own values back.
            app.tokenStore.accounts = emptyList()
            launchConsentPreferences().edit().clear().commit()
            app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit()
                .remove("nuphos.workspace.lastTeamId").commit()
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                for (name in listOf("state", "generation", "consentVersion", "consentBusy", "consentError", "profileError", "savedAccounts", "addingFrom")) {
                    authSnapshot["$name\$delegate"] = authState(name).value
                }
                for (name in listOf("token", "consentRequest", "customTabsOpen")) {
                    val field = AuthSession::class.java.getDeclaredField(name).also { it.isAccessible = true }
                    authSnapshot[name] = field.get(app.authSession)
                }
                accessSnapshot = accessState().value
                authState("state").value = AuthSession.State.Restoring
                AiAccess.revoke()
            }
            val client = OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                val path = request.url.encodedPath
                val read = Read(request.method, path)
                requests += read
                if (path == heldPath) {
                    heldEntered.countDown()
                    check(releaseHeld.await(8, TimeUnit.SECONDS)) { "Held fixture response not released" }
                }
                var status = 200
                fun body(): JsonObject = request.body?.let {
                    val buffer = Buffer(); it.writeTo(buffer)
                    Http.json.parseToJsonElement(buffer.readUtf8()).jsonObject
                } ?: JsonObject(emptyMap())
                val response = when {
                    path == "/auth/me" && request.method == "GET" -> if (rejectRestoredToken) { status = 401; "{}" } else currentUser()
                    path == "/auth/me" && request.method == "PATCH" -> {
                        val fields = body()
                        if (fields.keys != setOf("name", "username", "avatarURL")) unexpected += read
                        if (fields["username"]?.jsonPrimitive?.content == "occupied_fixture") {
                            status = 409
                            """{"error":{"message":"Username conflict"}}"""
                        } else {
                            profileName = fields["name"]?.jsonPrimitive?.content ?: "Account fixture user"
                            currentUser()
                        }
                    }
                    path == "/auth/ai-consent" && request.method == "GET" -> when (consentReadMode) {
                        "error" -> { status = 503; "{}" }
                        "unsupported" -> """{"version":"2099-01-01","accepted":true}"""
                        else -> consent()
                    }
                    path == "/auth/ai-consent" && request.method == "PUT" -> {
                        val fields = body()
                        if (fields.keys != setOf("version", "accepted") || fields["version"]?.jsonPrimitive?.content != AccountApi.AI_CONSENT_VERSION) unexpected += read
                        if (rejectConsentWrite) { status = 503; """{"error":{"message":"Synthetic consent rejection"}}""" }
                        else {
                            accepted = fields["accepted"]?.jsonPrimitive?.booleanOrNull == true
                            consent()
                        }
                    }
                    path == "/auth/account-deletion" && request.method == "GET" -> {
                        if (failStatus) { status = 503; "{}" } else envelope()
                    }
                    path == "/auth/account-deletion" && request.method == "POST" -> {
                        val fields = body()
                        val password = fields["password"]?.jsonPrimitive?.content
                        val code = fields["code"]?.jsonPrimitive?.content
                        validDeletionBody = fields["confirmation"]?.jsonPrimitive?.content == "DELETE" &&
                            ((password != null && password.length >= 12 && code == null && fields.keys == setOf("confirmation", "password")) ||
                                (code != null && code.length == 6 && password == null && fields.keys == setOf("confirmation", "code")))
                        if (!validDeletionBody) unexpected += read
                        receipt = if (ambiguousSubmission) "future_state" else "requested"
                        status = if (ambiguousSubmission) 503 else 202
                        if (ambiguousSubmission) "{}" else envelope()
                    }
                    path == "/auth/email/request-code" && request.method == "POST" -> {
                        val fields = body()
                        validEmailBody = fields.keys == setOf("email") && fields["email"]?.jsonPrimitive?.content == "account-fixture@example.invalid" && request.header("Authorization") == null
                        if (!validEmailBody) unexpected += read
                        """{"ok":true}"""
                    }
                    request.method == "GET" && path == "/invitations" -> """{"invitations":[]}"""
                    request.method == "GET" && path == "/teams" -> if (draftNavigation) """{"teams":[{"id":"aaaaaaaaaaaaaaaaaaaaaaaa","name":"Draft fixture"},{"id":"bbbbbbbbbbbbbbbbbbbbbbbb","name":"Other draft fixture"}]}""" else if (draftTeam) """{"teams":[{"id":"aaaaaaaaaaaaaaaaaaaaaaaa","name":"Draft fixture"}]}""" else """{"teams":[]}"""
                    request.method == "GET" && path == "/teams/aaaaaaaaaaaaaaaaaaaaaaaa/connectors" -> """{"aws":[],"gcp":[],"cloudflare":[],"linode":[],"hetzner":[],"tencent":[],"aliyun":[],"volcengine":[],"azure":[],"huawei":[],"vanta":[],"secureframe":[],"sonarqube":[],"notion":[],"onprem":[],"upstash":[],"resend":[],"posthog":[],"betterstack":[],"uptimeKuma":[],"tailscale":[],"zeabur":[],"github":[],"gitlab":[],"grafana":[],"linear":[],"jira":[],"asana":[],"sentry":[]}"""
                    draftTeam && request.method == "GET" && path == "/teams/aaaaaaaaaaaaaaaaaaaaaaaa/members" -> """{"members":[]}"""
                    request.method == "GET" && path == "/teams/aaaaaaaaaaaaaaaaaaaaaaaa/favorites" -> """{"entries":[],"revision":0}"""
                    draftNavigation && request.method == "GET" && path == "/agent/conversations" && request.url.queryParameter("teamId") == "aaaaaaaaaaaaaaaaaaaaaaaa" -> """{"conversations":[{"sessionId":"draft-one","teamId":"aaaaaaaaaaaaaaaaaaaaaaaa","title":"Draft chat one","isOwner":true},{"sessionId":"draft-two","teamId":"aaaaaaaaaaaaaaaaaaaaaaaa","title":"Draft chat two","isOwner":true}]}"""
                    draftNavigation && request.method == "GET" && path in setOf("/agent/conversations/draft-one", "/agent/conversations/draft-two") && request.url.queryParameter("teamId") == "aaaaaaaaaaaaaaaaaaaaaaaa" -> """{"messages":[],"isOwner":true,"readOnly":false,"title":"${if (path.endsWith("draft-one")) "Draft chat one" else "Draft chat two"}"}"""
                    draftNavigation && request.method == "GET" && path == "/agent/auto-mode/bypass" && request.url.queryParameter("sessionId") in setOf("draft-one", "draft-two") -> """{"bypass":false}"""
                    draftNavigation && request.method == "GET" && path == "/teams/bbbbbbbbbbbbbbbbbbbbbbbb/favorites" -> """{"entries":[],"revision":0}"""
                    request.method == "GET" && path == "/teams/bbbbbbbbbbbbbbbbbbbbbbbb/connectors" -> """{}"""
                    draftNavigation && request.method == "GET" && path == "/teams/bbbbbbbbbbbbbbbbbbbbbbbb/members" -> """{"members":[]}"""
                    request.method == "GET" && path.matches(Regex("/teams/[a-f0-9]{24}/agent-runtimes/quota")) -> """{"quotas":[]}"""
                    // The workspace has a runtime, so the pages list as before rather than asking to set one up.
                    request.method == "GET" && path.matches(Regex("/teams/[a-f0-9]{24}/agent-runtimes")) ->
                        """{"runtimes":[{"id":"r1","provider":"codex","label":"Synthetic runtime","status":"active","kind":"external"}]}"""
                    // Background reads the composer and transcript make. Writes stay unexpected.
                    request.method == "GET" && path == "/agent/credential-options" -> """{"options":{}}"""
                    request.method == "GET" && path == "/agent/devices" -> """{"devices":[]}"""
                    request.method == "GET" && path.endsWith("/resources") -> """{"resources":[]}"""
                    request.method == "GET" && path.endsWith("/file-transfers/downloads") -> """{"groups":[]}"""
                    request.method == "GET" && path == "/agent/conversations" -> """{"conversations":[]}"""
                    request.method == "GET" && path == "/agent/channels/mentions" -> """{"mentions":[]}"""
                    request.method == "GET" && path == "/agent/plans" -> """{"plans":[]}"""
                    // The onboarding check Home makes for a teamless account, when a run leaves its entry on.
                    request.method == "GET" && path == "/invitations" -> """{"invitations":[]}"""
                    else -> { unexpected += read; status = 599; "{}" }
                }
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(status)
                    .message("local account fixture").body(response.toResponseBody(Http.jsonMedia)).build()
            }.build()
            for (name in listOf("client", "chatClient")) {
                val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
                originals[name] = field.get(null) as OkHttpClient
                field.set(null, client)
            }
            app.tokenStore.write("account-fixture-token")
        }

        override fun after() {
            releaseHeld.countDown()
            extraAuthSessions.forEach(::settleAuth)
            settleAuth(app.authSession)
            // The inner rule has closed Activity. Restore exact in-memory identity and access.
            InstrumentationRegistry.getInstrumentation().runOnMainSync {
                authSnapshot.forEach { (name, value) ->
                    if (name.endsWith("\$delegate")) authState(name.removeSuffix("\$delegate")).value = value
                    else AuthSession::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(app.authSession, value)
                }
                accessState().value = accessSnapshot
            }
            if (savedToken == null) app.tokenStore.clear() else app.tokenStore.write(requireNotNull(savedToken))
            app.tokenStore.accounts = savedAccounts
            launchConsentPreferences().edit().apply {
                clear()
                launchConsent.forEach { (key, value) -> putString(key, value as String) }
            }.commit()
            originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
            assertTrue("Installed token changed (values withheld)", savedToken == app.tokenStore.read())
            // Loading the fixture's team and chats makes the app remember both.
            app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit().apply {
                val previousTeam = preferences["nuphos.workspace.lastTeamId"] as String?
                if (previousTeam == null) remove("nuphos.workspace.lastTeamId") else putString("nuphos.workspace.lastTeamId", previousTeam)
            }.commit()
            val installed = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).all
            val changedKeys = (preferences.keys + installed.keys).filter { preferences[it] != installed[it] }
            assertTrue("Installed preferences changed (values withheld): $changedKeys", changedKeys.isEmpty())
            assertTrue("Unexpected endpoint or body (values withheld): $unexpected", unexpected.isEmpty())
        }
    }
    @get:Rule val rules: RuleChain = RuleChain.outerRule(network).around(compose)

    @Suppress("UNCHECKED_CAST")
    private fun authState(name: String) = AuthSession::class.java.getDeclaredField("$name\$delegate").also { it.isAccessible = true }
        .get(app.authSession) as MutableState<Any?>
    private fun currentUser() = Http.json.parseToJsonElement(user).jsonObject.toMutableMap().also { it["name"] = JsonPrimitive(profileName) }.let { JsonObject(it).toString() }
    private fun consent() = """{"version":"${AccountApi.AI_CONSENT_VERSION}","accepted":$accepted}"""
    private fun envelope() = receipt?.let { """{"request":{"status":"$it","requestedAt":"2026-10-05T00:00:00Z","dueAt":"2026-11-04T00:00:00Z"}}""" } ?: """{"request":null}"""
    private fun screenshot(name: String) {
        compose.mainClock.advanceTimeBy(500)
        compose.waitForIdle()
        InstrumentationRegistry.getInstrumentation().waitForIdleSync()
        // Native dialog/IME WindowManager fades use real time, outside the Compose clock.
        android.os.SystemClock.sleep(350)
        val file = java.io.File(app.cacheDir, "account-fixture-$name.png")
        java.io.FileOutputStream(file).use { output ->
            InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
                .compress(android.graphics.Bitmap.CompressFormat.PNG, 100, output)
        }
    }
    private fun count(method: String, path: String) = requests.count { it.method == method && it.path == path }
    private fun awaitText(text: String) {
        try {
            compose.waitUntil(8_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        } catch (e: Throwable) {
            val file = java.io.File(app.cacheDir, "account-fixture-failure.png")
            java.io.FileOutputStream(file).use { output ->
                InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
                    .compress(android.graphics.Bitmap.CompressFormat.PNG, 100, output)
            }
            throw AssertionError("Missing $text; requests=$requests; receipt=$receipt; consent=$accepted; generation=${app.authSession.generation}; failure image in app cache", e)
        }
    }
    private fun tap(text: String) = compose.onNodeWithText(text).performScrollTo().performClick()
    private fun account() {
        awaitText("Before you use AI agents")
        screenshot("consent")
        assertEquals("Home loaded teams before explicit agreement", 0, count("GET", "/teams"))
        tap("Not now — manage my account")
        awaitText("Signed-in devices")
    }
    /**
     * Leaves Account with its own close button. A system Back goes to whichever window the system has focused,
     * which trails the app by a few frames after a sheet opens or closes, so it can miss the Account sheet.
     */
    private fun closeAccount() {
        val close = app.getString(R.string.profile_close_account)
        compose.onNodeWithContentDescription(close).performClick(); compose.waitForIdle()
        // On a pushed page the same X goes back one level first.
        if (compose.onAllNodesWithContentDescription(close).fetchSemanticsNodes().isNotEmpty()) compose.onNodeWithContentDescription(close).performClick()
    }
    /** As iOS, Edit profile lives in the active account's options menu. */
    private fun editProfile() {
        openAccountManagement()
        tapByDescription(app.getString(R.string.profile_accounts_options, "account-fixture@example.invalid"))
        tapAction("Edit profile")
    }
    /** As iOS, Delete account lives on the account-management page behind the account card. */
    private fun openAccountManagement() {
        // Idempotent: a closed Edit profile sheet leaves the management page open.
        // The card stays in the tree under the pushed page, where a tap on it would land on that page.
        if (compose.onAllNodesWithTag("account-management-title").fetchSemanticsNodes().isNotEmpty()) return
        if (compose.onAllNodesWithTag("account-card").fetchSemanticsNodes().isEmpty()) return
        compose.onNodeWithTag("account-card").performScrollTo().performClick(); compose.waitForIdle()
    }
    private fun deletion() { account(); openAccountManagement(); tap("Delete account"); awaitText("Request permanent deletion") }
    /** The profile sheet's top bar doesn't scroll, so its actions are tapped where they are. */
    private fun tapAction(text: String) = compose.onNodeWithText(text).performClick()
    private fun tapByDescription(description: String) = compose.onNodeWithContentDescription(description).performScrollTo().performClick()
    /**
     * Sets a sheet field's text without focusing it, so no keyboard opens. An open keyboard resizes the sheet
     * between a scroll and the tap that follows, and takes the next Back press for itself.
     */
    private fun enter(label: String, value: String) = compose.onNode(hasSetTextAction() and (hasText(label) or hasContentDescription(label))).performScrollTo()
        .performSemanticsAction(SemanticsActions.SetText) { it(AnnotatedString(value)) }
    private fun submits() = count("POST", "/auth/account-deletion")

    /** Android restarts the screen in the picked language; Account, opened from Home, stays on its Language page. */
    @Test fun pickingALanguageSwitchesTheAppAndSystemPutsItBack() {
        val locales = app.getSystemService(android.app.LocaleManager::class.java)
        val before = locales.applicationLocales
        try {
            awaitText(app.getString(R.string.profile_consent_title))
            tap(app.getString(R.string.profile_consent_agree))
            compose.waitUntil(8_000) { compose.onAllNodesWithContentDescription(app.getString(R.string.home_toolbar_account)).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).performClick()
            awaitText("Signed-in devices")
            tap("Language")
            awaitText("Español")
            compose.onNodeWithTag("account-language-system").assertIsSelected()
            screenshot("language")
            tap("繁體中文")
            awaitText("跟隨系統")
            compose.onNodeWithTag("language-title").assertTextEquals("語言")
            compose.onNodeWithTag("account-language-zh-Hant").assertIsSelected()
            assertEquals("zh-TW", locales.applicationLocales.toLanguageTags())
            screenshot("language-zh-TW")
            compose.onNodeWithTag("account-language-system").performScrollTo().performClick()
            awaitText("System")
            compose.onNodeWithTag("account-language-system").assertIsSelected()
            assertTrue(locales.applicationLocales.isEmpty)
            assertEquals("Switching the language signed out", 0, count("POST", "/auth/logout"))
        } finally {
            InstrumentationRegistry.getInstrumentation().runOnMainSync { locales.applicationLocales = before }
        }
    }
    @Test fun rejectedSavedTokenClearsDraftsBeforeAnIdentityWasRestored() {
        verifyUnauthenticatedRestoreClearsDrafts(rejectToken = true)
    }
    @Test fun missingSavedTokenClearsDraftsBeforeAnIdentityWasRestored() {
        verifyUnauthenticatedRestoreClearsDrafts(rejectToken = false)
    }
    private fun verifyUnauthenticatedRestoreClearsDrafts(rejectToken: Boolean) {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        if (rejectToken) rejectRestoredToken = true else app.tokenStore.clear()
        val restored = AuthSession(app, app.tokenStore).also { extraAuthSessions += it }
        val orphan = restored.composerDrafts.bind("retired-fixture", "aaaaaaaaaaaaaaaaaaaaaaaa", ai.nuphos.android.session.ComposerDrafts.Destination.NewChat)!!
        assertTrue(orphan.write("orphaned private draft"))
        compose.runOnIdle { restored.restore() }
        compose.waitUntil(8_000) { restored.state is AuthSession.State.SignedOut }
        assertNull(app.tokenStore.read())
        assertEquals("No draft may survive a missing or rejected login", "", orphan.text)
        assertFalse(orphan.write("late private text"))
        assertTrue("Drafts are never written to disk", app.getSharedPreferences(ai.nuphos.android.session.ComposerDrafts.LEGACY_PREFERENCES, Context.MODE_PRIVATE).all.isEmpty())
    }

    @Test fun restoredAcceptedConsentNeverShowsTheNoticeWhileRemoteReadIsPending() {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        accepted = true
        heldPath = "/auth/ai-consent"
        val restored = AuthSession(app, app.tokenStore).also { extraAuthSessions += it }
        compose.runOnIdle {
            compose.activity.setContent {
                ai.nuphos.android.ui.theme.NuphosTheme { ai.nuphos.android.ui.NuphosRoot(restored) }
            }
        }
        compose.waitUntil(3_000) { heldEntered.count == 0L }
        compose.onNodeWithText("Before you use AI agents").assertDoesNotExist()
        releaseHeld.countDown()
        compose.waitUntil(8_000) { restored.aiAllowed && !restored.consentBusy }
        compose.onNodeWithText("Before you use AI agents").assertDoesNotExist()
        assertEquals(0, count("PUT", "/auth/ai-consent"))
    }

    private fun selectTasks() {
        compose.waitUntil(8_000) {
            compose.onAllNodesWithTag("home-tab-agent").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
        compose.onNodeWithTag("home-tab-agent").performClick()
    }

    @Test fun rootActivityRecreationRetainsTextAndConfirmedWithdrawalFencesOldComposer() {
        draftTeam = true
        awaitText(app.getString(R.string.profile_consent_title))
        tap(app.getString(R.string.profile_consent_agree))
        compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        selectTasks()
        compose.onNodeWithTag("home-create").performClick()
        val text = "  activity draft\n  "
        compose.onNodeWithContentDescription(app.getString(R.string.composer_ask_nuphos)).performTextReplacement(text)
        val auth = app.authSession
        val generation = auth.generation
        val destination = ai.nuphos.android.session.ComposerDrafts.Destination.NewChat
        val lease = auth.composerDrafts.bind(requireNotNull(auth.user).id, "aaaaaaaaaaaaaaaaaaaaaaaa", destination)!!
        assertEquals("The loaded composer must save the draft before recreation", text, lease.text)
        compose.activityRule.scenario.recreate()
        compose.waitUntil(8_000) { compose.onAllNodes(hasContentDescription(app.getString(R.string.composer_ask_nuphos)) and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        assertSame(auth, (compose.activity.application as NuphosApplication).authSession)
        assertEquals(generation, auth.generation)
        assertEquals("Recreation changed the original draft lease", text, lease.text)
        assertEquals("Recreation changed the bound draft", text, auth.composerDrafts.bind(requireNotNull(auth.user).id, "aaaaaaaaaaaaaaaaaaaaaaaa", destination)!!.text)
        compose.onNodeWithContentDescription(app.getString(R.string.composer_ask_nuphos)).assertTextEquals(text)
        compose.onNodeWithTag("new-task-cancel").performClick()
        compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).performClick()
        tap("Data sharing"); tap(app.getString(R.string.profile_withdraw_action))
        compose.onNodeWithText(app.getString(R.string.profile_withdraw_confirm)).performClick()
        awaitText(app.getString(R.string.profile_consent_title))
        assertEquals("", lease.text)
        assertFalse(lease.write("late private text"))
        assertEquals("", auth.composerDrafts.bind(requireNotNull(auth.user).id, "aaaaaaaaaaaaaaaaaaaaaaaa", destination)!!.text)
    }

    @Test fun actualChatNavigationKeepsTwoChatsAndNewChatIsolatedAcrossTeams() {
        draftTeam = true
        draftNavigation = true
        awaitText(app.getString(R.string.profile_consent_title))
        tap(app.getString(R.string.profile_consent_agree))
        selectTasks()
        awaitText("Draft chat one")
        val token = requireNotNull(app.authSession.token)
        lateinit var agent: ai.nuphos.android.session.AgentStore
        compose.runOnIdle {
            compose.activity.setContent {
                androidx.compose.runtime.CompositionLocalProvider(ai.nuphos.android.ui.LocalAuthSession provides app.authSession) {
                    ai.nuphos.android.ui.SignedInHost(requireNotNull(app.authSession.user), token) { _, context ->
                        ai.nuphos.android.session.AgentStore(token, context).also { agent = it }
                    }
                }
            }
        }
        selectTasks()
        awaitText("Draft chat one")
        // The new-chat composer stays composed at zero size behind an open chat.
        val laidOut = SemanticsMatcher("has a size") { it.size.width > 0 && it.size.height > 0 }
        // A chat's composer stays disabled until that chat has loaded.
        val ready = hasContentDescription(app.getString(R.string.composer_ask_nuphos)) and laidOut and isEnabled()
        fun input(): SemanticsNodeInteraction {
            compose.waitUntil(8_000) { compose.onAllNodes(ready).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            return compose.onNode(ready)
        }
        fun backToHistory() {
            compose.onNodeWithContentDescription(app.getString(R.string.chat_back)).performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithText("Draft chat one", useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        }
        fun openChat(title: String) {
            if (compose.onAllNodesWithTag("new-task-cancel").fetchSemanticsNodes().isNotEmpty()) compose.onNodeWithTag("new-task-cancel").performClick()
            // On the small API 33 screen, expanded text and the IME can cover a row.
            compose.runOnIdle { compose.activity.currentFocus?.clearFocus() }
            compose.runOnIdle { compose.activity.window.insetsController?.hide(android.view.WindowInsets.Type.ime()) }
            compose.waitUntil(8_000) { compose.onAllNodesWithText(title, useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithText(title, useUnmergedTree = true).performScrollTo().performClick()
            compose.waitUntil(8_000) { compose.onAllNodesWithContentDescription(app.getString(R.string.chat_back)).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        }
        try {
            compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithTag("home-create").performClick()
            input().performTextReplacement(" new first team ")
            openChat("Draft chat one")
            input().performTextReplacement("  A\n ")
            backToHistory()
            compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithTag("home-create").performClick()
            input().assertTextEquals(" new first team ")
            openChat("Draft chat two")
            input().assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText, androidx.compose.ui.text.AnnotatedString("")))
            input().performTextReplacement(" B ")
            backToHistory()
            openChat("Draft chat one")
            input().assertTextEquals("  A\n ")
            backToHistory()
            openChat("Draft chat two")
            input().assertTextEquals(" B ")
            backToHistory()
            // No native workspace picker exists in this baseline. Drive its existing store
            // selection hook with an authorized fixture team, then verify real composer UI.
            compose.runOnIdle { agent.select(agent.teams.single { it.id == "bbbbbbbbbbbbbbbbbbbbbbbb" }) }
            compose.waitUntil(8_000) { agent.selectedTeam?.id == "bbbbbbbbbbbbbbbbbbbbbbbb" && agent.phase == ai.nuphos.android.session.AgentStore.Phase.Loaded }
            compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithTag("home-create").performClick()
            input().assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText, androidx.compose.ui.text.AnnotatedString("")))
            input().performTextReplacement(" other team ")
            compose.runOnIdle { agent.select(agent.teams.single { it.id == "aaaaaaaaaaaaaaaaaaaaaaaa" }) }
            awaitText("Draft chat one")
            compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithTag("home-create").performClick()
            input().assertTextEquals(" new first team ")
            compose.runOnIdle { agent.select(agent.teams.single { it.id == "bbbbbbbbbbbbbbbbbbbbbbbb" }) }
            compose.waitUntil(8_000) { agent.selectedTeam?.id == "bbbbbbbbbbbbbbbbbbbbbbbb" && agent.phase == ai.nuphos.android.session.AgentStore.Phase.Loaded }
            compose.waitUntil(8_000) { compose.onAllNodes(hasTestTag("home-create") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
            compose.onNodeWithTag("home-create").performClick()
            input().assertTextEquals(" other team ")
        } finally {
            // Restore only the preference this fixture's explicit selection wrote.
            val prefs = app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE)
            val key = "nuphos.workspace.lastTeamId"
            val previous = preferences[key] as String?
            prefs.edit().apply { if (previous == null) remove(key) else putString(key, previous) }.commit()
        }
    }

    @Test fun composerDisabledFalseRejectedAndAcceptedSubmitKeepCorrectTextOwnership() {
        draftTeam = true
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        val token = requireNotNull(app.authSession.token)
        val account = requireNotNull(app.authSession.user).id
        val destination = ai.nuphos.android.session.ComposerDrafts.Destination.NewChat
        val draft = app.authSession.composerDrafts.bind(account, "aaaaaaaaaaaaaaaaaaaaaaaa", destination)!!
        val other = app.authSession.composerDrafts.bind(account, "aaaaaaaaaaaaaaaaaaaaaaaa", ai.nuphos.android.session.ComposerDrafts.Destination.Chat("other"))!!
        val enabled = androidx.compose.runtime.mutableStateOf(false)
        val accepts = androidx.compose.runtime.mutableStateOf(false)
        val rejected = androidx.compose.runtime.mutableStateOf<ai.nuphos.android.model.ComposerSubmission?>(null)
        val visible = androidx.compose.runtime.mutableStateOf(true)
        var attempts = 0
        var restored = 0
        lateinit var agent: ai.nuphos.android.session.AgentStore
        // The root binds this only after agreement; the composer stays disabled until then.
        runBlocking { app.incomingShares.bindAccount(account) }
        compose.runOnIdle {
            AiAccess.grant(token)
            other.write("unrelated")
            agent = ai.nuphos.android.session.AgentStore(token, app)
            compose.activity.setContent {
                ai.nuphos.android.ui.theme.NuphosTheme {
                    androidx.compose.runtime.CompositionLocalProvider(
                        ai.nuphos.android.ui.LocalAuthSession provides app.authSession,
                        ai.nuphos.android.ui.LocalAgentStore provides agent,
                    ) {
                        if (visible.value) ai.nuphos.android.ui.chat.ChatComposer(
                            isStreaming = false, draft = draft, canSubmit = enabled.value,
                            onSend = { attempts++; accepts.value }, rejectedSubmission = rejected.value,
                            onRejectedRestored = { restored++; rejected.value = null },
                        )
                    }
                }
            }
        }
        // Sending needs the draft's team to be the selected one.
        runBlocking(Dispatchers.Main) { agent.loadTeams() }
        compose.waitUntil(8_000) { agent.selectedTeam?.id == "aaaaaaaaaaaaaaaaaaaaaaaa" }
        fun input() = compose.onNodeWithContentDescription("Ask Nuphos anything")
        input().performTextReplacement("  unsent\n ")
        compose.onNodeWithContentDescription("Send").performClick()
        input().assertTextEquals("  unsent\n ")
        assertEquals(0, attempts)
        compose.runOnIdle { enabled.value = true }
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(8_000) { attempts == 1 }
        compose.waitForIdle()
        input().assertTextEquals("  unsent\n ")
        compose.runOnIdle { accepts.value = true }
        compose.onNodeWithContentDescription("Send").performClick()
        compose.waitUntil(8_000) { attempts == 2 }
        compose.waitForIdle()
        input().assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText, androidx.compose.ui.text.AnnotatedString("")))
        assertEquals("unrelated", other.text)
        compose.runOnIdle { visible.value = false }
        compose.waitForIdle()
        compose.runOnIdle { visible.value = true }
        input().assert(SemanticsMatcher.expectValue(androidx.compose.ui.semantics.SemanticsProperties.EditableText, androidx.compose.ui.text.AnnotatedString("")))
        compose.runOnIdle { rejected.value = ai.nuphos.android.model.ComposerSubmission(" rejected text ") }
        compose.waitUntil(8_000) { restored == 1 }
        input().assertTextEquals(" rejected text ")
        assertEquals(" rejected text ", draft.text)
        assertEquals("unrelated", other.text)
    }

    @Test fun declinedAccountAllowsProfileCancelAndConflictThenExplicitAgreeAndWithdraw() {
        account()
        editProfile()
        screenshot("edit-profile")
        enter("Name", "Cancelled fixture name")
        compose.onNodeWithContentDescription("Cancel").performClick()
        assertEquals("Cancel sent a profile mutation", 0, count("PATCH", "/auth/me"))
        editProfile()
        enter("Username", "occupied_fixture")
        tapAction("Save")
        awaitText("That username is already in use. Choose another one.")
        compose.onNodeWithText("occupied_fixture").assertExists()
        assertEquals("Conflict changed authenticated user", "account_fixture", app.authSession.user?.username)
        compose.onNodeWithContentDescription("Cancel").performClick()
        editProfile()
        enter("Name", "Updated fixture name")
        tapAction("Save")
        compose.waitUntil(8_000) { app.authSession.user?.name == "Updated fixture name" }
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Save").fetchSemanticsNodes().isEmpty() }
        compose.onAllNodesWithText("Updated fixture name").onFirst().assertIsDisplayed()
        assertEquals("Profile save initialized teams before agreement", 0, count("GET", "/teams"))
        assertEquals("Expected one conflict and one successful profile save", 2, count("PATCH", "/auth/me"))
        closeAccount()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Signed-in devices").fetchSemanticsNodes().isEmpty() }
        awaitText("Agree and continue")
        tap("Agree and continue")
        compose.waitUntil(8_000) { count("GET", "/teams") > 0 }
        compose.waitUntil(8_000) { compose.onAllNodesWithContentDescription(app.getString(R.string.home_toolbar_account)).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).performClick()
        tap("Data sharing"); tap("Withdraw AI sharing consent")
        compose.onNodeWithText("Withdraw").performClick()
        awaitText("Before you use AI agents")
        compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).assertDoesNotExist()
        screenshot("withdrawn")
        assertFalse("Withdrawal left local AI access enabled", app.authSession.aiAllowed)
        assertEquals("Consent did not require explicit agree and withdraw", 2, count("PUT", "/auth/ai-consent"))
        assertFalse("Withdrawal cancelled a server run", requests.any { it.path.contains("cancel") || it.path.contains("abort") })
    }

    @Test fun failedStatusBlocksSubmitThenPasswordReceiptSurvivesRecreationWithoutResubmit() {
        failStatus = true
        deletion()
        awaitText("We could not check your deletion request. Retry the status check before submitting.")
        compose.onNodeWithText("Request permanent deletion").assertIsNotEnabled()
        assertEquals("Opening deletion submitted a request", 0, submits())
        failStatus = false
        val statusReads = count("GET", "/auth/account-deletion")
        tap("Refresh request status")
        compose.waitUntil(8_000) { count("GET", "/auth/account-deletion") > statusReads }
        compose.waitForIdle()
        compose.onNodeWithText("Type DELETE").performScrollTo().assertIsEnabled()
        tap("Confirm with my password")
        enter("Account password", "synthetic-password-only")
        enter("Type DELETE", "DELETE")
        compose.onNodeWithText("Request permanent deletion").assertIsEnabled()
        compose.activityRule.scenario.recreate()
        awaitText("Before you use AI agents")
        assertEquals("Recreation submitted a password draft", 0, submits())
        tap("Not now — manage my account")
        openAccountManagement(); tap("Delete account")
        awaitText("Request permanent deletion")
        compose.waitUntil(8_000) { compose.onAllNodes(hasText("Send verification code") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        tap("Confirm with my password")
        // Appending one character must remain too short: the old password cannot survive.
        compose.onNodeWithText("Account password").performScrollTo()
            .performSemanticsAction(SemanticsActions.InsertTextAtCursor) { it(AnnotatedString("x")) }
        enter("Type DELETE", "DELETE")
        compose.onNodeWithText("Request permanent deletion").assertIsNotEnabled()
        enter("Account password", "synthetic-password-only")
        compose.onNodeWithText("Request permanent deletion").assertIsEnabled()
        tap("Request permanent deletion")
        awaitText("Request received")
        compose.onNodeWithText("Complete by: 2026-11-04T00:00:00Z").performScrollTo().assertIsDisplayed()
        screenshot("deletion-receipt")
        assertTrue("Deletion body did not contain exactly one verification credential", validDeletionBody)
        assertEquals(1, submits())
        compose.activityRule.scenario.recreate()
        awaitText("Before you use AI agents")
        tap("Not now — manage my account")
        openAccountManagement(); tap("Delete account")
        awaitText("Request received")
        assertEquals("Recreation resubmitted deletion", 1, submits())
        assertNotNull("A saved request signed the user out", app.authSession.user)
    }

    @Test fun emailCodeAmbiguousSubmitReconcilesUnknownStatusBeforeAnyManualRetry() {
        ambiguousSubmission = true
        deletion()
        compose.waitUntil(8_000) { compose.onAllNodes(hasText("Send verification code") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty() }
        tap("Send verification code")
        awaitText("Code sent — check your inbox")
        assertTrue("Code email body or authentication was incorrect", validEmailBody)
        enter("Verification code", "123456")
        enter("Type DELETE", "DELETE")
        val reads = count("GET", "/auth/account-deletion")
        tap("Request permanent deletion")
        awaitText("Request received")
        compose.onNodeWithText("Status: Unknown status (future_state)").performScrollTo().assertIsDisplayed()
        assertTrue("Ambiguous POST did not reconcile with status GET", count("GET", "/auth/account-deletion") > reads)
        assertTrue("Code submit did not contain exactly one verification credential", validDeletionBody)
        compose.activityRule.scenario.recreate()
        awaitText("Before you use AI agents")
        assertEquals("Ambiguous submission was automatically retried", 1, submits())
        assertEquals("Code was automatically resent", 1, count("POST", "/auth/email/request-code"))
    }
    private fun replaceMemoryIdentity() {
        val replacement = requireNotNull(app.authSession.user).copy(id = "replacement-fixture", name = "Replacement user")
        authState("generation").value = app.authSession.generation + 1
        authState("state").value = AuthSession.State.SignedIn(replacement)
        authState("consentVersion").value = null
        authState("consentBusy").value = false
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(app.authSession, "replacement-fixture-token")
        AiAccess.activate("replacement-fixture-token")
    }

    @Test fun oldConsentResponseCannotGrantAnotherIdentity() {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        heldPath = "/auth/ai-consent"
        accepted = true
        lateinit var pending: Job
        compose.runOnIdle {
            app.authSession.loadAIConsent()
            val scope = AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(app.authSession) as CoroutineScope
            pending = scope.coroutineContext[Job]!!.children.first { it.isActive }
        }
        assertTrue(heldEntered.await(3, TimeUnit.SECONDS))
        compose.runOnIdle { replaceMemoryIdentity() }
        releaseHeld.countDown()
        compose.waitUntil(8_000) { pending.isCompleted }
        assertEquals("replacement-fixture", app.authSession.user?.id)
        assertNull(app.authSession.consentVersion)
        assertFalse(app.authSession.aiAllowed)
        assertEquals(0, count("GET", "/teams"))
    }

    @Test fun oldProfileSaveCannotOverwriteAnotherIdentity() {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        heldPath = "/auth/me"
        var saved: Boolean? = null
        lateinit var pending: Job
        compose.runOnIdle {
            pending = CoroutineScope(Dispatchers.Main.immediate).launch {
                saved = app.authSession.updateProfile("Old saved name", "valid_fixture", "")
            }
        }
        assertTrue(heldEntered.await(3, TimeUnit.SECONDS))
        compose.runOnIdle { replaceMemoryIdentity() }
        releaseHeld.countDown()
        compose.waitUntil(8_000) { pending.isCompleted }
        assertEquals(false, saved)
        assertEquals("Replacement user", app.authSession.user?.name)
        assertEquals("replacement-fixture", app.authSession.user?.id)
        assertFalse(app.authSession.aiAllowed)
    }

    @Test fun consentErrorAndUnsupportedVersionKeepAccountAccessAndRejectedPutKeepsHomeBlocked() {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy && app.authSession.consentVersion == AccountApi.AI_CONSENT_VERSION }
        consentReadMode = "error"
        compose.runOnUiThread { app.authSession.loadAIConsent() }
        awaitText("We could not load your AI sharing choice. Retry or manage your account.")
        // Without a confirmed notice version the recovery screen offers no way to agree.
        compose.onNodeWithText("Agree and continue").assertDoesNotExist()
        assertEquals("Failed consent read initialized teams", 0, count("GET", "/teams"))
        tap("Manage my account")
        awaitText("Signed-in devices")
        // A system overlay change can relaunch the activity at any moment, and the sheet must stay open.
        compose.activityRule.scenario.recreate()
        awaitText("Signed-in devices")
        assertNotNull("Consent error removed authenticated account access", app.authSession.user)
        closeAccount()
        compose.waitUntil(8_000) { compose.onAllNodesWithText("Signed-in devices").fetchSemanticsNodes().isEmpty() }
        consentReadMode = "unsupported"
        tap("Retry loading consent")
        awaitText("This privacy notice has changed. Please update Nuphos before using AI.")
        compose.onNodeWithText("Agree and continue").assertDoesNotExist()
        assertFalse("Unsupported version granted AI access", app.authSession.aiAllowed)
        consentReadMode = "valid"
        tap("Retry loading consent")
        compose.waitUntil(8_000) { !app.authSession.consentBusy && app.authSession.consentVersion == AccountApi.AI_CONSENT_VERSION }
        compose.onNodeWithText("Agree and continue").performScrollTo().assertIsEnabled()
        rejectConsentWrite = true
        tap("Agree and continue")
        awaitText("Synthetic consent rejection")
        assertFalse("Rejected consent write granted AI access", app.authSession.aiAllowed)
        assertEquals("Rejected consent write initialized teams", 0, count("GET", "/teams"))
        assertEquals("Rejected consent write was retried automatically", 1, count("PUT", "/auth/ai-consent"))
        compose.onNodeWithContentDescription(app.getString(R.string.home_toolbar_account)).assertDoesNotExist()
    }

    @Test fun oldSameAccountConsentReadCannotUndoNewerRevocation() {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        heldPath = "/auth/ai-consent"
        accepted = true
        lateinit var pending: Job
        compose.runOnIdle {
            app.authSession.loadAIConsent()
            val scope = AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(app.authSession) as CoroutineScope
            pending = scope.coroutineContext[Job]!!.children.first { it.isActive }
        }
        assertTrue(heldEntered.await(3, TimeUnit.SECONDS))
        compose.runOnIdle { AiAccess.revokeIfCurrent(requireNotNull(app.authSession.token), AiAccess.revision) }
        releaseHeld.countDown()
        compose.waitUntil(8_000) { pending.isCompleted }
        assertFalse("A stale read reopened access after a newer server revocation", app.authSession.aiAllowed)
        assertEquals(0, count("GET", "/teams"))
        val token = requireNotNull(app.authSession.token)
        var transported = false
        val deniedClient = OkHttpClient.Builder().addInterceptor(ai.nuphos.android.data.ConsentInterceptor()).addInterceptor {
            transported = true
            error("AI transport must remain blocked")
        }.build()
        assertTrue(runCatching { deniedClient.newCall(okhttp3.Request.Builder().url("https://api.nuphos.ai/teams").header("Authorization", "Bearer $token").build()).execute() }.exceptionOrNull() is java.io.IOException)
        assertFalse(transported)
        heldPath = null
        compose.runOnIdle { app.authSession.loadAIConsent() }
        compose.waitUntil(8_000) { !app.authSession.consentBusy && app.authSession.aiAllowed }
    }

    @Test fun activityRecreationKeepsHeldUploadButRevocationReleasesIt() {
        awaitText("Before you use AI agents")
        compose.waitUntil(8_000) { !app.authSession.consentBusy }
        val token = requireNotNull(app.authSession.token)
        accepted = true
        val original = java.io.File(app.cacheDir, "account-lifecycle-original.txt").apply { writeText("synthetic held upload") }
        val owned = original.inputStream().use { ai.nuphos.android.data.OwnedAttachmentFile.copy(app.cacheDir, it, 1024) {} }
        val putEntered = CompletableDeferred<Unit>()
        val releasePut = CompletableDeferred<Unit>()
        val compositionDisposed = CompletableDeferred<Unit>()
        val compositionEntered = CompletableDeferred<Unit>()
        var finalized = 0
        val transport = object : ai.nuphos.android.data.AttachmentTransfers.Transport {
            override suspend fun api(method: String, path: String, token: String, body: ai.nuphos.android.data.JsonValue?): String {
                if (path.endsWith("file-transfers")) return """{"groupId":"0123456789abcdef01234567","direction":"upload","status":"pending","expiresAt":"2099-01-01T00:00:00Z","files":[{"id":"file1","fileName":"held.txt","relPath":"1-held.txt","uploadUrl":"https://storage.example.invalid/signed","expiresAt":"2099-01-01T00:00:00Z"}]}"""
                finalized++
                error("A revoked upload must not finalize")
            }
            override suspend fun put(url: String, mime: String, bytes: ByteArray, pending: ai.nuphos.android.data.AttachmentTransfers.Pending, progress: (Long) -> Unit) { error("Expected retained source") }
            override suspend fun put(url: String, mime: String, source: ai.nuphos.android.data.OwnedAttachmentFile, pending: ai.nuphos.android.data.AttachmentTransfers.Pending, progress: (Long) -> Unit) {
                putEntered.complete(Unit)
                releasePut.await()
            }
        }
        lateinit var agent: ai.nuphos.android.session.AgentStore
        lateinit var session: ai.nuphos.android.session.ChatSession
        try {
            compose.runOnIdle {
                AiAccess.activate(token); AiAccess.grant(token)
                agent = ai.nuphos.android.session.AgentStore(token, app)
                session = ai.nuphos.android.session.ChatSession(token, "fixture-team", transfers = ai.nuphos.android.data.AttachmentTransfers(transport))
                @Suppress("UNCHECKED_CAST")
                val sessions = ai.nuphos.android.session.AgentStore::class.java.getDeclaredField("sessions").also { it.isAccessible = true }.get(agent) as MutableMap<String, ai.nuphos.android.session.ChatSession>
                sessions[session.sessionId] = session
                @Suppress("UNCHECKED_CAST")
                val loaded = ai.nuphos.android.session.ChatSession::class.java.getDeclaredField("loaded\$delegate").also { it.isAccessible = true }.get(session) as MutableState<Boolean>
                loaded.value = true
                assertTrue(session.send(ai.nuphos.android.model.ComposerSubmission("held", listOf(ai.nuphos.android.model.ComposerAttachment(name = "held.txt", kind = ai.nuphos.android.model.ComposerAttachment.Kind.RetainedFile(owned, "text/plain"))))))
                compose.activity.setContent {
                    androidx.compose.runtime.SideEffect { compositionEntered.complete(Unit) }
                    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { compositionDisposed.complete(Unit) } }
                    androidx.compose.runtime.CompositionLocalProvider(ai.nuphos.android.ui.LocalAuthSession provides app.authSession) {
                        ai.nuphos.android.ui.SignedInHost(requireNotNull(app.authSession.user), token) { _, _ -> agent }
                    }
                }
            }
            compose.waitUntil(8_000) { compositionEntered.isCompleted && putEntered.isCompleted }
            compose.activityRule.scenario.recreate()
            compose.waitUntil(8_000) { compositionDisposed.isCompleted }
            assertTrue("Activity recreation removed the authorized upload retry copy", owned.exists)
            assertTrue("Activity recreation cancelled the authorized upload", session.uploadBusy)
            compose.runOnIdle { AiAccess.revoke() }
            compose.waitUntil(8_000) { !session.uploadBusy && !owned.exists }
            releasePut.complete(Unit)
            assertEquals(0, finalized)
            assertEquals("synthetic held upload", original.readText())
        } finally {
            releasePut.complete(Unit)
            if (putEntered.isCompleted) compose.runOnIdle { agent.disposeForConsent() }
            owned.release(); original.delete()
        }
    }

}
