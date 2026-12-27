package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.agent.RuntimesPage
import ai.nuphos.android.ui.theme.NuphosTheme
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
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Removing a computer (`local`) runtime from Computers & runtimes: confirmation dialog,
 * cancellation, live list refresh after removal, offline `force=true` removal, removal on
 * computers shared with the viewer, and inline error handling. Synthetic HTTP only.
 */
@RunWith(AndroidJUnit4::class)
class RemoveRuntimeFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-remove-runtime"
    private val team = Team("bbbbbbbbbbbbbbbbbbbbbbbb", "Fixture Team")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null

    private val codexId = "local_codex_inst"
    private val codexInstance = "11111111-1111-4111-8111-111111111111"
    private val agyId = "local_agy_inst"
    private val agyInstance = "22222222-2222-4222-8222-222222222222"
    private val claudeId = "local_claude_default"
    private val offlineId = "local_offline_inst"
    private val offlineInstance = "33333333-3333-4333-8333-333333333333"
    private val teammateId = "local_teammate"
    private val unknownId = "local_unknown"

    private val removedIds = CopyOnWriteArrayList<String>()
    private val deleteCalls = CopyOnWriteArrayList<String>()
    @Volatile private var failDeleteMessage: String? = null

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        removedIds.clear()
        deleteCalls.clear()
        failDeleteMessage = null
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("remove-runtime-fixture", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val (code, body) = when {
                request.method == "DELETE" && path.contains("/agent/devices/") -> {
                    val query = request.url.encodedQuery?.let { "?$it" }.orEmpty()
                    deleteCalls += "$path$query"
                    val err = failDeleteMessage
                    if (err != null) {
                        500 to """{"error":{"message":"$err"}}"""
                    } else {
                        when {
                            path.contains("/teammate-mac/") -> removedIds += teammateId
                            path.contains("/unknown-mac/") -> removedIds += unknownId
                            path.endsWith("/agents/$codexInstance") -> removedIds += codexId
                            path.endsWith("/agents/claude-code") -> removedIds += claudeId
                            path.endsWith("/agents/$agyInstance") -> removedIds += agyId
                            path.endsWith("/agents/$offlineInstance") -> removedIds += offlineId
                        }
                        204 to ""
                    }
                }
                path.endsWith("/agent-runtimes") -> 200 to catalogJson()
                path.endsWith("/agent-runtimes/quota") -> 200 to """{"quotas":[]}"""
                path.endsWith("/agent/devices") -> 200 to """{"devices":[
                    {"deviceId":"mac-studio","label":"Mac Studio","online":true,"access":"owner","metricsStatus":"offline","metrics":null},
                    {"deviceId":"travel-laptop","label":"Travel Laptop","online":false,"access":"owner","metricsStatus":"offline","metrics":null},
                    {"deviceId":"teammate-mac","label":"Robin's Mac","online":true,"access":"use","metricsStatus":"offline","metrics":null},
                    {"deviceId":"unknown-mac","label":"Unknown Mac","online":true,"metricsStatus":"offline","metrics":null}
                ]}"""
                path.endsWith("/ai-consent") -> 200 to """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> 200 to """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                else -> 200 to "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())

        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("remove_runtime_fixture_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync {
            savedAccess = access().value
            auth = AuthSession(app, tokens); auth.restore()
        }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("The synthetic sign-in did not finish", ready)
        inst.runOnMainSync {
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team), team.id)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun catalogJson(): String {
        val entries = listOf(
            claudeId to """{"id":"$claudeId","provider":"claude-code","label":"Claude Code in Mac Studio","status":"active","kind":"local","local":{"deviceId":"mac-studio","deviceLabel":"Mac Studio","online":true,"signedIn":true}}""",
            codexId to """{"id":"$codexId","provider":"codex","label":"Codex in Mac Studio","status":"active","kind":"local","local":{"deviceId":"mac-studio","deviceLabel":"Mac Studio","instanceId":"$codexInstance","online":true,"signedIn":true}}""",
            agyId to """{"id":"$agyId","provider":"antigravity","label":"Antigravity in Mac Studio","status":"active","kind":"local","local":{"deviceId":"mac-studio","deviceLabel":"Mac Studio","instanceId":"$agyInstance","online":true,"signedIn":false}}""",
            offlineId to """{"id":"$offlineId","provider":"antigravity","label":"Antigravity in Travel Laptop","status":"active","kind":"local","local":{"deviceId":"travel-laptop","deviceLabel":"Travel Laptop","instanceId":"$offlineInstance","online":false,"signedIn":true}}""",
            teammateId to """{"id":"$teammateId","provider":"claude-code","label":"Claude Code in Robin's Mac","status":"active","kind":"local","local":{"deviceId":"teammate-mac","deviceLabel":"Robin's Mac","online":true,"signedIn":false}}""",
            unknownId to """{"id":"$unknownId","provider":"codex","label":"Codex in Unknown Mac","status":"active","kind":"local","local":{"deviceId":"unknown-mac","deviceLabel":"Unknown Mac","online":true,"signedIn":false}}""",
        ).filterNot { it.first in removedIds }.joinToString(",") { it.second }
        return """{"runtimes":[$entries]}"""
    }

    private fun showRuntimes(waitTag: String) {
        compose.setContent {
            NuphosTheme(darkTheme = false) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) { RuntimesPage() }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-inventory").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag(waitTag))
    }

    @Test fun removeOnlineComputerRuntimeConfirmCancelAndRefresh() {
        showRuntimes("runtime-row-$codexId")
        compose.onNodeWithTag("runtime-row-$codexId").performClick()

        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Signed in").assertExists()

        // Opening the confirmation dialog and cancelling leaves the runtime untouched.
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithText("Remove Codex in Mac Studio?").assertIsDisplayed()
        compose.onNodeWithText("This removes the runtime and its sign-in from Mac Studio. Your conversation history stays in Nuphos.").assertIsDisplayed()
        compose.onNode(hasText("Cancel") and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Remove Codex in Mac Studio?").assertDoesNotExist()
        compose.onNodeWithText("Signed in").assertExists()
        assertTrue(deleteCalls.isEmpty())

        // Confirming sends DELETE without force, closes the sheet, and refreshes the list live.
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithTag("remove-runtime-confirm").performClick()

        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("runtime-row-$codexId").fetchSemanticsNodes().isEmpty()
        }
        assertEquals(listOf("/agent/devices/mac-studio/agents/$codexInstance?teamId=${team.id}"), deleteCalls.toList())
        compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag("runtime-row-$claudeId"))
        compose.onNodeWithTag("runtime-row-$claudeId").assertExists()
        compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag("runtime-row-$agyId"))
        compose.onNodeWithTag("runtime-row-$agyId").assertExists()

        // Removing the computer's default runtime targets its provider slug and uses linked-CLI copy.
        compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag("runtime-row-$claudeId"))
        compose.onNodeWithTag("runtime-row-$claudeId").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithText("Remove Claude Code in Mac Studio?").assertIsDisplayed()
        compose.onNodeWithText("This removes Claude Code in Mac Studio and its settings from Mac Studio. The CLI sign-in on Mac Studio is yours and stays.").assertIsDisplayed()
        compose.onNodeWithTag("remove-runtime-confirm").performClick()

        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("runtime-row-$claudeId").fetchSemanticsNodes().isEmpty()
        }
        assertEquals(
            listOf(
                "/agent/devices/mac-studio/agents/$codexInstance?teamId=${team.id}",
                "/agent/devices/mac-studio/agents/claude-code?teamId=${team.id}",
            ),
            deleteCalls.toList(),
        )
    }

    @Test fun removeOfflineComputerRuntimeSendsForceTrue() {
        showRuntimes("runtime-row-$offlineId")
        compose.onNodeWithTag("runtime-row-$offlineId").performClick()

        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithText("Remove Antigravity in Travel Laptop?").assertIsDisplayed()
        compose.onNodeWithText("Travel Laptop is offline. The runtime leaves this team now, and Travel Laptop deletes it and its sign-in the next time it connects.").assertIsDisplayed()

        compose.onNodeWithTag("remove-runtime-confirm").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("runtime-row-$offlineId").fetchSemanticsNodes().isEmpty()
        }
        assertEquals(listOf("/agent/devices/travel-laptop/agents/$offlineInstance?teamId=${team.id}&force=true"), deleteCalls.toList())
    }

    @Test fun failedRemovalShowsServerErrorAndKeepsRuntime() {
        failDeleteMessage = "Could not reach the computer."
        showRuntimes("runtime-row-$agyId")
        compose.onNodeWithTag("runtime-row-$agyId").performClick()

        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithTag("remove-runtime-confirm").performClick()

        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-error").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Could not reach the computer.").performScrollTo().assertIsDisplayed()
        assertEquals(1, deleteCalls.size)

        compose.onNodeWithContentDescription("Close runtime picker").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag("runtime-row-$agyId"))
        compose.onNodeWithTag("runtime-row-$agyId").assertExists()
    }

    /** Everyone a listed computer is shared with removes its runtimes, as on Desktop (#7593): `use` and an unnamed access level. */
    @Test fun sharedAndUnknownAccessComputersOfferRemove() {
        showRuntimes("runtime-row-$teammateId")
        compose.onNodeWithTag("runtime-row-$teammateId").performClick()
        try {
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isNotEmpty() }
        } catch (e: ComposeTimeoutException) {
            fail("A computer shared with you at use does not offer Remove runtime")
        }
        compose.onNodeWithText(compose.activity.getString(R.string.agent_ask_owner_sign_in)).assertDoesNotExist()
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithText("Remove Claude Code in Robin's Mac?").assertIsDisplayed()
        compose.onNodeWithTag("remove-runtime-confirm").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("runtime-row-$teammateId").fetchSemanticsNodes().isEmpty()
        }

        compose.onNodeWithTag("runtime-inventory").performScrollToNode(hasTestTag("runtime-row-$unknownId"))
        compose.onNodeWithTag("runtime-row-$unknownId").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("remove-runtime-button").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("remove-runtime-button").performScrollTo().performClick()
        compose.onNodeWithTag("remove-runtime-confirm").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("runtime-row-$unknownId").fetchSemanticsNodes().isEmpty() }
        assertEquals(
            listOf(
                "/agent/devices/teammate-mac/agents/claude-code?teamId=${team.id}",
                "/agent/devices/unknown-mac/agents/codex?teamId=${team.id}",
            ),
            deleteCalls.toList(),
        )
    }
}
