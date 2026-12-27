package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.ConnectorApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PlansStore
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.LocalConnectorsStore
import ai.nuphos.android.ui.LocalPlansStore
import ai.nuphos.android.ui.home.HomeScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The team switcher against a real backend: `scripts/e2e/android-teams-stack.ts` starts one whose user is in three
 * teams, and its `teams.json` gives this test its arguments (`teamsPort`, `teamsToken`, `teamsUser`, and `teamsIds`,
 * the teams' ids comma-separated in the order of [names]). `darkTheme=true` draws it dark. Skipped without them.
 */
@RunWith(AndroidJUnit4::class)
class TeamSwitcherLiveDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val args = InstrumentationRegistry.getArguments()
    private val port = args.getString("teamsPort")
    private val token = args.getString("teamsToken").orEmpty()
    private val ids = args.getString("teamsIds").orEmpty().split(',').filter { it.isNotBlank() }
    private val dark = args.getString("darkTheme") == "true"
    /** The stack's teams, in the order it made them. */
    private val names = listOf("Northwind Labs", "Fixture Beta", "Design Studio")
    private val originals = mutableMapOf<String, OkHttpClient>()
    private lateinit var app: NuphosApplication
    private lateinit var context: Context
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var savedAuth: AuthSession
    private lateinit var tokens: TokenStore
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    @Suppress("UNCHECKED_CAST") private fun signedIn() = AuthSession::class.java.getDeclaredField("state\$delegate")
        .also { it.isAccessible = true }.get(auth) as MutableState<Any?>
    private fun appAuth() = NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }

    @Before fun before() {
        assumeTrue("Needs the teams stack's arguments", port != null && ids.size == names.size)
        // Every request goes to the local backend, reached through `adb reverse`, as the stack's user.
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            val original = field.get(null) as OkHttpClient
            originals[name] = original
            field.set(null, original.newBuilder().addInterceptor { chain ->
                val request = chain.request()
                val url = request.url.newBuilder().scheme("http").host("127.0.0.1").port(port!!.toInt()).build()
                chain.proceed(request.newBuilder().url(url).header("Authorization", "Bearer $token").build())
            }.build())
        }
        app = inst.targetContext.applicationContext as NuphosApplication
        // Its own preferences, so the team it remembers is neither the device's nor an earlier run's.
        context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("teams_live_$name", mode)
        }
        // The lists an earlier run cached too, or the store would open on them and never read the teams.
        for (name in listOf("nuphos.prefs", "nuphos.launch-lists")) context.getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().commit()
        tokens = TokenStore(context)
        inst.runOnMainSync {
            savedAccess = access().value
            savedAuth = app.authSession
            auth = AuthSession(app, tokens); auth.signOut()
            AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
            signedIn().value = AuthSession.State.SignedIn(NuphosUser(args.getString("teamsUser")!!))
            auth.composerDrafts.onIdentity(args.getString("teamsUser"))
            appAuth().set(app, auth)
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            // With no team yet, a refresh reads the memberships and opens the first.
            store.refresh()
        }
    }

    @After fun after() {
        if (port == null || ids.size != names.size) return
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            // Without its token first, or signing out would end the stack user's session for the next test.
            if (::auth.isInitialized) {
                AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, null)
                auth.signOut()
            }
            if (::savedAuth.isInitialized) appAuth().set(app, savedAuth)
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        if (::context.isInitialized) for (name in listOf("nuphos.prefs", "nuphos.launch-lists")) {
            context.getSharedPreferences(name, Context.MODE_PRIVATE).edit().clear().commit()
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
    }

    private fun shoot(name: String) {
        compose.waitForIdle()
        Thread.sleep(350) // The sheet's slide settles after the composition is idle.
        // Gradle collects this directory after a connected run; a manual run keeps the app's own.
        val dir = args.getString("additionalTestOutputDir")?.let { java.io.File(it) }
            ?: java.io.File(inst.targetContext.externalMediaDirs.first(), "additional_test_output")
        dir.mkdirs()
        val bitmap = inst.uiAutomation.takeScreenshot()
        try {
            java.io.File(dir, "teams-live-$name-${if (dark) "dark" else "light"}.png").outputStream().use {
                bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
            }
        } finally { bitmap.recycle() }
    }

    private fun waitTag(tag: String, present: Boolean = true) = compose.waitUntil(15_000) {
        compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() == present
    }
    private fun waitText(text: String, present: Boolean = true) = compose.waitUntil(15_000) {
        compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() == present
    }

    /** Home as the app shows it, signed in as the stack's user. */
    private fun render() {
        compose.waitUntil(30_000) { store.teams.size == names.size && store.selectedTeam != null }
        val plans = PlansStore(token)
        val connectors = ConnectorsStore(ConnectorApi(token))
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth,
                    LocalPlansStore provides plans, LocalConnectorsStore provides connectors) {
                    val nav = rememberNavController()
                    NavHost(nav, startDestination = "home") {
                        composable("home") { HomeScreen(NuphosUser(args.getString("teamsUser")!!), nav, showComposer = false) }
                    }
                }
            }
        }
        waitTag("home-account")
    }

    /** As iOS #7238: the switcher is the Account sheet's Switch team row. Opens Account first unless it is up. */
    private fun openSwitcher() {
        if (compose.onAllNodesWithTag("account-sheet").fetchSemanticsNodes().isEmpty()) {
            compose.onNodeWithTag("home-account").performClick()
        }
        compose.waitUntil(8_000) { compose.onAllNodesWithTag("account-team-switch").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("account-team-switch").performScrollTo().performClick()
        waitTag("team-switcher")
    }

    /** Every team with its avatar, in order, only [current] selected and checked, then Create or join team (Team members is on the team's page). */
    private fun assertTeams(current: String) {
        val rows = ids.map { compose.onNodeWithTag("team-option-$it").assertExists().fetchSemanticsNode().boundsInRoot.top }
        assertEquals(rows.sorted(), rows)
        ids.zip(names).forEach { (id, name) ->
            val row = compose.onNode(hasTestTag("team-option-$id") and hasText(name)).assertIsDisplayed()
            if (id == current) row.assertIsSelected() else row.assertIsNotSelected()
            compose.onNodeWithTag("team-avatar:$id", useUnmergedTree = true).assertExists()
        }
        compose.onAllNodesWithTag("team-current", useUnmergedTree = true).assertCountEquals(1)
        compose.onNode(hasTestTag("team-current") and hasAnyAncestor(hasTestTag("team-option-$current")), useUnmergedTree = true)
            .assertExists()
        // A hairline under each team.
        compose.onAllNodesWithTag("team-divider", useUnmergedTree = true).assertCountEquals(names.size)
        compose.onNode(hasTestTag("team-create") and hasText(app.getString(R.string.account_team_create_or_join))).assertHasClickAction()
        compose.onNodeWithTag("team-members").assertDoesNotExist()
    }

    @Test fun switchesTeamsAndOpensCreateOrJoinAndMembers() {
        render()
        // The first membership is the team Home opens on.
        compose.runOnIdle { assertEquals(ids.first(), store.selectedTeam?.id) }
        shoot("home")
        openSwitcher()
        assertTeams(ids.first())
        shoot("switcher")

        // Another team: the switcher and Account close together and Home moves to it, as iOS #7238.
        val next = ids[1]
        compose.onNodeWithTag("team-option-$next").performClick()
        waitTag("team-switcher", present = false)
        waitTag("account-sheet", present = false)
        compose.waitUntil(15_000) { store.selectedTeam?.id == next }
        shoot("switched")
        openSwitcher()
        assertTeams(next)
        shoot("switcher-after-switch")

        // Create or join team closes the switcher and Account and opens the setup sheet, as iOS #7238: a name field, Create
        // off until a name is typed, and the teams to join. Close dismisses it without creating anything.
        compose.onNodeWithTag("team-create").performClick()
        waitTag("team-switcher", present = false)
        waitTag("account-sheet", present = false)
        val body = app.getString(R.string.shell_workspace_setup_body)
        compose.waitUntil(15_000) { compose.onAllNodesWithText(body).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText(app.getString(R.string.shell_create_workspace)).assertIsNotEnabled()
        shoot("create-or-join-team")
        compose.onNodeWithText(app.getString(R.string.shell_close)).performScrollTo().performClick()
        compose.waitUntil(15_000) { compose.onAllNodesWithText(body).fetchSemanticsNodes().isEmpty() }
        compose.runOnIdle { assertEquals(next, store.selectedTeam?.id) }

        // Account's current-team row opens the selected team's page; its Team members pushes the members page, and Back returns to it.
        compose.onNodeWithTag("home-account").performClick()
        waitTag("account-team-current")
        compose.onNode(hasTestTag("account-team-current") and hasText(names[1])).performScrollTo().performClick()
        waitTag("team-detail")
        compose.onNodeWithTag("team-members").performClick()
        waitTag("members-title")
        shoot("members")
        // Members is pushed over the team's page, so two Back buttons are composed: the top page's is the last.
        compose.onAllNodesWithTag("account-page-back").onLast().performClick()
        waitTag("members-title", present = false)
        // Neither page changed the team.
        compose.runOnIdle { assertEquals(next, store.selectedTeam?.id) }
        shoot("members-closed")
    }
}
