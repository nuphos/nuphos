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
        waitTag("home-workspace-picker")
    }

    private fun openSwitcher() {
        compose.onNodeWithTag("home-workspace-picker").performClick()
        waitTag("team-switcher")
    }

    /** Every team with its avatar, in order, only [current] selected and checked, then Create team and Team members. */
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
        // A hairline under each team and one above Team members.
        compose.onAllNodesWithTag("team-divider", useUnmergedTree = true).assertCountEquals(names.size + 1)
        compose.onNode(hasTestTag("team-create") and hasText(app.getString(R.string.shell_create_workspace))).assertHasClickAction()
        compose.onNode(hasTestTag("team-members") and hasText(app.getString(R.string.members_title))).assertHasClickAction()
    }

    @Test fun switchesTeamsAndOpensCreateTeamAndMembers() {
        render()
        // The first membership is the team Home opens on.
        compose.runOnIdle { assertEquals(ids.first(), store.selectedTeam?.id) }
        shoot("home")
        openSwitcher()
        assertTeams(ids.first())
        shoot("switcher")

        // Another team: the switcher closes and Home moves to it.
        val next = ids[1]
        compose.onNodeWithTag("team-option-$next").performClick()
        waitTag("team-switcher", present = false)
        compose.waitUntil(15_000) { store.selectedTeam?.id == next }
        shoot("switched")
        openSwitcher()
        assertTeams(next)
        shoot("switcher-after-switch")

        // Create team closes the switcher and opens the create-only sheet: a name field, Create off until a name is typed,
        // and no join list. Cancel dismisses it without creating anything.
        compose.onNodeWithTag("team-create").performClick()
        waitTag("team-switcher", present = false)
        waitTag("create-team-sheet")
        compose.onNode(hasTestTag("create-team-name")).assertExists()
        compose.onNodeWithTag("create-team-create").assertIsNotEnabled()
        compose.onAllNodesWithText(app.getString(R.string.shell_workspace_setup_body)).assertCountEquals(0)
        shoot("create-team")
        compose.onNodeWithTag("create-team-cancel").performClick()
        waitTag("create-team-sheet", present = false)
        compose.runOnIdle { assertEquals(next, store.selectedTeam?.id) }

        // Team members closes the switcher and opens the selected team's members page, which Close dismisses.
        openSwitcher()
        compose.onNodeWithTag("team-members").performClick()
        waitTag("team-switcher", present = false)
        waitTag("members-title")
        shoot("members")
        compose.onNodeWithTag("members-close").performClick()
        waitTag("members-title", present = false)
        // Neither page changed the team.
        compose.runOnIdle { assertEquals(next, store.selectedTeam?.id) }
        shoot("members-closed")
    }
}
