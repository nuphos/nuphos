package ai.nuphos.android.vault

import ai.nuphos.android.BuildConfig
import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.R
import ai.nuphos.android.data.AccountApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.TeamKeyVersion
import ai.nuphos.android.data.TeamKeyWrap
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.profile.ProfileSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.vault.TeamKeyHost
import ai.nuphos.android.ui.vault.TeamKeyPage
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onChildren
import androidx.compose.ui.test.onNodeWithTag
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/**
 * The Team key page on a real device against an in-memory backend, with the phone's real Vault key.
 * That key needs a screen lock: with a PIN of 1234 every test runs, without one only those that never unlock it do.
 *
 * [aRealBackendAndTheDesktopVaultCodeAgree] needs `scripts/e2e/android-team-key-stack.ts` instead: a build with
 * `-PnuphosDebugApiBaseUrl` on that backend, `adb reverse` for its port, and its `team-key.json` as the arguments
 * `teamKeyToken`, `teamKeyUser`, `teamKeyTeam`, `teamKeySealed`, `teamKeyWords` and `teamKeyLaptopCode`. The code
 * the phone shows is logged as `team-key-code`, for the stack's `phone-code`. Skipped without them.
 */
@RunWith(AndroidJUnit4::class)
class TeamKeyFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context: Context = instrumentation.targetContext
    private val args = InstrumentationRegistry.getArguments()
    private val liveToken: String? = args.getString("teamKeyToken")
    private val user = args.getString("teamKeyUser")?.let { NuphosUser(it) } ?: NuphosUser.preview
    private val team = args.getString("teamKeyTeam") ?: "64b5f1c2e4b0a1d2c3e4f501"
    private val teamKeys = mapOf(1 to ByteArray(32) { 1 }, 2 to ByteArray(32) { 2 })
    private val studio = VaultCrypto.generateDeviceKey()
    private val laptop = VaultCrypto.generateDeviceKey()
    private val laptopSecret = byteArrayOf(1, 2, 3, 4, 5)
    private val laptopCode = TeamKey.code(laptop.publicKey, laptopSecret)
    private lateinit var store: AgentStore
    private var dark by mutableStateOf(false)
    private var chat by mutableStateOf<String?>(null)
    private var task by mutableStateOf<ChatSession?>(null)

    /** The phone's Vault device once set up, as JSON for the Vault routes. */
    @Volatile private var phone: JSONObject? = null
    @Volatile private var state = TeamKeyState(
        listOf(recipient("studio", "Studio Mac", studio.publicKey, "approved")), teamKeys.keys.map { TeamKeyVersion(it) },
        link = TeamKeyProof.link(teamKeys, team),
    )
    /** The backend answers nothing. */
    @Volatile private var down = false
    private val approvals = mutableListOf<JSONObject>()

    private fun recipient(id: String, name: String, key: ByteArray, state: String, user: String = "u-hiro") =
        TeamKeyRecipient(id, user, "d-$id", name, VaultCrypto.b64(key), state)

    private fun put(added: TeamKeyRecipient) { state = state.copy(recipients = state.recipients.filter { it.id != added.id } + added) }

    /** What an administrator's computer does with the [code] the phone shows: the phone becomes a holder of every version. */
    private fun approvePhone(code: String) {
        val mine = state.recipients.single { it.id == "phone" }
        val key = VaultCrypto.fromB64(mine.publicKey)
        val secret = checkNotNull(TeamKey.secretIn(checkNotNull(TeamKey.codeBytes(code)), key)) { "$code is not the phone's code" }
        put(mine.copy(state = "approved", confirm = TeamKeyProof.Confirm(teamKeys.size, TeamKeyProof.confirm(teamKeys, team, key, secret))))
        state = state.copy(versions = copies(teamKeys, key))
    }

    private fun copies(keys: Map<Int, ByteArray>, to: ByteArray) =
        keys.map { (v, key) -> TeamKeyVersion(v, listOf(TeamKeyWrap("phone", TeamKey.wrap(key, team, v, to)))) }

    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val body = request.body?.let { okio.Buffer().also { b -> it.writeTo(b) }.readUtf8() }?.let(::JSONObject)
        val base = "/teams/$team/vault/team-key"
        val reply = if (down) null else synchronized(this) {
            when (val call = "${request.method} ${request.url.encodedPath}") {
                "GET /vault/devices" -> JSONObject().put("devices", JSONArray(listOfNotNull(phone))).toString()
                "POST /vault/devices" -> {
                    phone = JSONObject().put("id", "d-phone").put("name", "Pixel").put("publicKey", body!!.getString("publicKey")).put("state", "enrolled")
                    JSONObject().put("device", phone).toString()
                }
                "GET /vault/items" -> """{"items":[]}"""
                // Like the backend, it names the link also when there is none.
                "GET $base" -> JSONObject(Http.json.encodeToString(TeamKeyState.serializer(), state)).put("link", state.link ?: JSONObject.NULL).toString()
                "POST $base/recipients" -> {
                    assertEquals("d-phone", body!!.getString("deviceId"))
                    put(recipient("phone", "Pixel", VaultCrypto.fromB64(phone!!.getString("publicKey")), "pending", user.id))
                    "{}"
                }
                "POST $base/recipients/laptop/approve" -> {
                    approvals += body!!
                    put(state.recipients.single { it.id == "laptop" }.copy(state = "approved"))
                    "{}"
                }
                "DELETE $base/recipients/phone", "DELETE $base/recipients/laptop" -> {
                    state = state.copy(recipients = state.recipients.filter { it.id != call.substringAfterLast('/') })
                    "{}"
                }
                else -> null
            }
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (reply == null) 404 else 200).message("fixture")
            .body((reply ?: "{}").toResponseBody(Http.jsonMedia)).build()
    }.build()

    @Before fun before() = VaultKeys(context, user.id).forget()
    @After fun after() = VaultKeys(context, user.id).forget()

    private fun str(id: Int, vararg args: Any) = context.getString(id, *args)
    private fun shell(command: String) =
        ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use { it.readBytes() }

    /** Waits for [ready], typing the PIN when the system's own prompt is in front. */
    private fun await(what: String, ready: () -> Boolean) {
        val end = System.currentTimeMillis() + 45_000
        var typedAt = 0L
        while (System.currentTimeMillis() < end) {
            // The page's own refresh waits on this clock.
            compose.mainClock.advanceTimeBy(1_000)
            if (ready()) return
            val front = instrumentation.uiAutomation.rootInActiveWindow?.packageName?.toString()
            // One try per prompt: a second PIN typed while it closes counts as a wrong one.
            if (front != null && front != context.packageName && System.currentTimeMillis() - typedAt > 10_000) {
                Thread.sleep(1_500)
                shell("input text 1234"); shell("input keyevent 66")
                typedAt = System.currentTimeMillis()
            }
            Thread.sleep(300)
        }
        throw AssertionError("never showed: $what\n" + runCatching { compose.onRoot().printToString(60) }.getOrDefault("?"))
    }

    private fun awaitText(text: String) = await(text) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun awaitTag(tag: String) = await(tag) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    private fun click(id: Int) = compose.onNodeWithText(str(id)).performScrollTo().performClick()

    /** Types [words] into the conversation in front, sends them and waits until they stand in it, readable. */
    private fun say(words: String) {
        await("the composer") { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasSetTextAction()).performTextInput(words)
        compose.onNodeWithTag("composer-send").performClick()
        await(words) { compose.onAllNodes(hasText(words, substring = true) and !hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("e2e1.", substring = true).assertDoesNotExist()
    }

    private fun open(role: String) {
        val app = context.applicationContext as NuphosApplication
        val auth = AuthSession(app, app.tokenStore)
        fun set(name: String, value: Any?) = AuthSession::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(auth, value)
        set("token", liveToken ?: "synthetic-team-key-token")
        liveToken?.let {
            // A new account accepts the data sharing notice before the app sends anything for it.
            AiAccess.activate(it)
            runBlocking { AccountApi(it).setConsent(true) }
            AiAccess.grant(it)
        }
        set("state\$delegate", mutableStateOf<AuthSession.State>(AuthSession.State.SignedIn(user)))
        compose.setContent {
            NuphosTheme(dark) {
                CompositionLocalProvider(LocalAuthSession provides auth) {
                    // The live run comes to the page the way a person does, from Account.
                    val shown = chat
                    if (shown != null) Surface(Modifier.fillMaxSize().systemBarsPadding()) {
                        TeamKeyHost()
                        CompositionLocalProvider(LocalAgentStore provides store) {
                            task?.let { ConversationScreen(it.sessionId, fresh = true, onBack = {}, nav = rememberNavController()) }
                                ?: ChannelScreen(shown, onBack = {}, onLink = {})
                        }
                    } else if (liveToken != null) ProfileSheet(user, Team(team, "Acme", role = role), teamSwitcher = {}, teamId = team, membersPage = {}, onDismiss = {})
                    else TeamKeyPage(Team(team, "Acme", role = role), onDismiss = {}, newApi = { VaultApi(it, client) },
                        readMembers = { listOf(TeamMember("u-hiro", "Hiro Tanaka"), TeamMember(user.id, "Ada Lin")) })
                }
            }
        }
    }

    private fun shownCode() = compose.onNodeWithTag("team-key-code").fetchSemanticsNode().config[SemanticsProperties.Text].single().text

    /** Sets up the phone's Vault from the page and asks for the key. */
    private fun request() {
        awaitText(str(R.string.team_key_needs_vault))
        shot("1-needs-vault")
        click(R.string.team_key_open_vault)
        awaitText(str(R.string.vault_set_up))
        compose.onNodeWithText(str(R.string.vault_set_up)).performClick()
        awaitText(str(R.string.vault_empty))
        compose.onAllNodesWithTag("account-page-back").onLast().performClick()
        awaitText(str(R.string.team_key_can_request))
        shot("2-can-request")
        click(R.string.team_key_request)
        awaitTag("team-key-phone:Waiting")
        shot("3-waiting")
    }

    /** Asks for the key, has an administrator [approve] the code shown and checks the answer on this phone. */
    private fun hold(approve: (code: String) -> Unit = { synchronized(this) { approvePhone(it) } }) {
        request()
        approve(shownCode())
        awaitTag("team-key-phone:Unchecked")
        shot("3-approved")
        click(R.string.team_key_check)
        awaitTag("team-key-phone:Holds")
    }

    private fun approveWith(code: String, shown: String? = null) {
        compose.onNodeWithTag("team-key-approval-code").performTextReplacement(code)
        // What was wrong with the code before it is not said of this one.
        compose.onNodeWithText(str(R.string.team_key_code_other)).assertDoesNotExist()
        shown?.let(::shot)
        compose.onNodeWithTag("team-key-approve-confirm").assertIsEnabled().performClick()
    }

    private fun askFromLaptop() {
        synchronized(this) { put(recipient("laptop", "Hiro’s MacBook Air", laptop.publicKey, "pending")) }
        awaitTag("team-key-recipient:laptop")
    }

    /** Light and dark, for a review; a person reads them, no assertion does. */
    private fun shot(name: String) {
        // The additional test output is what CI uploads with the report.
        val folder = File(args.getString("additionalTestOutputDir") ?: return, "team-key").apply { mkdirs() }
        for (mode in listOf("light", "dark")) {
            dark = mode == "dark"
            compose.waitForIdle()
            Thread.sleep(700)
            val image = checkNotNull(instrumentation.uiAutomation.takeScreenshot())
            File(folder, "team-key-android-$name-$mode.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        dark = false
        compose.waitForIdle()
    }

    /** The header floats over the page, so what comes first has to start under its back button. */
    private fun assertBelowHeader(first: SemanticsNodeInteraction) {
        val header = compose.onNodeWithTag("account-page-back").getUnclippedBoundsInRoot()
        val top = first.getUnclippedBoundsInRoot().top
        assertTrue("starts at $top, the header ends at ${header.bottom}", top >= header.bottom)
    }

    @Test fun aTeamWithoutAKeySaysWhereItIsMade() {
        state = TeamKeyState(emptyList(), emptyList())
        open("ADMINISTRATOR")
        awaitText(str(R.string.team_key_none_admin))
        compose.onNodeWithText(str(R.string.team_key_request)).assertDoesNotExist()
        assertBelowHeader(compose.onNodeWithTag("team-key-page").onChildren()[0])
        shot("0-no-key")
    }

    @Test fun thisPhoneShowsTheCodeOfTheKeyItHolds() {
        val held = VaultCrypto.generateDeviceKey().publicKey
        val listed = VaultCrypto.generateDeviceKey().publicKey
        val keys = VaultKeys(context, user.id)
        keys.store("d-phone", VaultCrypto.b64(held), ByteArray(0))
        phone = JSONObject().put("id", "d-phone").put("name", "Pixel").put("publicKey", VaultCrypto.b64(listed)).put("state", "enrolled")
        put(recipient("phone", "Pixel", listed, "pending", user.id))
        open("EDITOR")
        awaitTag("team-key-phone:Waiting")
        val code = shownCode()
        assertEquals(TeamKey.code(held, keys.teams.secret(team)), code)
        // Coming back shows the same one: the administrator may be typing it.
        put(recipient("phone", "Pixel again", listed, "pending", user.id))
        awaitTag("team-key-phone:Waiting")
        assertEquals(code, shownCode())
        synchronized(this) {
            put(state.recipients.single { it.id == "phone" }.copy(state = "approved"))
            state = state.copy(versions = copies(teamKeys, listed))
        }
        awaitTag("team-key-phone:Unchecked")
        compose.onNodeWithText(VaultCrypto.fingerprint(held)).assertExists()
        compose.onNodeWithText(VaultCrypto.fingerprint(listed)).assertDoesNotExist()
        shot("3-approved")
    }

    @Test fun thePhoneGetsTheKeyThenApprovesAnotherDevice() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("ADMINISTRATOR")
        hold()
        askFromLaptop()
        shot("4-request")
        compose.onNodeWithTag("team-key-approve:laptop").performScrollTo().performClick()
        awaitTag("team-key-approve-confirm")
        shot("5-approve")
        compose.onNodeWithTag("team-key-approve-confirm").assertIsNotEnabled()
        // Another device's code is refused, and the dialog stays for the right one.
        approveWith(TeamKey.code(studio.publicKey, laptopSecret))
        awaitText(str(R.string.team_key_code_other))
        shot("5-approve-other-code")
        assertTrue("approved with another device's code", approvals.isEmpty())
        approveWith(laptopCode, shown = "5-approve-code")
        await("the approval") { approvals.isNotEmpty() }
        val proofs = approvals.single().getJSONObject("proofs")
        assertEquals(TeamKeyProof.holder(teamKeys, team, laptop.publicKey), proofs.getString("holder"))
        assertEquals(TeamKeyProof.confirm(teamKeys, team, laptop.publicKey, laptopSecret), proofs.getString("confirm"))
        val wraps = approvals.single().getJSONArray("wraps")
        assertEquals(teamKeys.size, wraps.length())
        for (i in 0 until wraps.length()) wraps.getJSONObject(i).let {
            val version = it.getInt("version")
            assertArrayEquals(teamKeys[version], TeamKey.unwrap(it.getString("wrapped"), team, version, laptop.privateKey))
        }
        await("the request to go") { compose.onAllNodesWithTag("team-key-approve:laptop").fetchSemanticsNodes().isEmpty() }
        shot("6-holders")
    }

    @Test fun aKeyThatNeedsRotationAndAFailedLoadSaySo() {
        state = state.copy(rotationRequired = true)
        open("ADMINISTRATOR")
        awaitText(str(R.string.team_key_rotate))
        shot("7-rotate")
        down = true
        awaitText(str(R.string.team_key_load_failed))
        shot("8-load-failed")
    }

    @Test fun aNewVersionIsCheckedAndOneItDoesNotTakeAsksAgain() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("ADMINISTRATOR")
        hold()
        val next = teamKeys + (3 to ByteArray(32) { 3 })
        val own = VaultCrypto.fromB64(VaultKeys(context, user.id).device()!!.publicKey)
        synchronized(this) { state = state.copy(versions = copies(next, own), link = TeamKeyProof.link(next, team)) }
        askFromLaptop()
        awaitTag("team-key-phone:Unchecked")
        compose.onNodeWithTag("team-key-approve:laptop").assertDoesNotExist()
        click(R.string.team_key_check)
        awaitTag("team-key-phone:Holds")
        synchronized(this) { state = state.copy(versions = copies(next + (4 to ByteArray(32) { 4 }), own)) }
        awaitTag("team-key-phone:Unchecked")
        click(R.string.team_key_check)
        awaitTag("team-key-phone:Incomplete")
        shot("9-incomplete")
        click(R.string.vault_remove)
        awaitTag("team-key-phone:CanRequest")
    }

    @Test fun aVersionWithoutALinkWaitsForTheNextOne() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("EDITOR")
        hold()
        synchronized(this) { state = state.copy(link = null) }
        awaitTag("team-key-phone:NeedsVersion")
        shot("11-needs-version")
    }

    @Test fun aCodeThatWasNotAnsweredAsksAgainWithANewOne() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("EDITOR")
        request()
        val code = shownCode()
        synchronized(this) {
            approvePhone(code)
            put(state.recipients.single { it.id == "phone" }.copy(confirm = TeamKeyProof.Confirm(2, "AAAA")))
        }
        awaitTag("team-key-phone:Unchecked")
        click(R.string.team_key_check)
        awaitTag("team-key-phone:Incomplete")
        click(R.string.vault_remove)
        awaitTag("team-key-phone:CanRequest")
        click(R.string.team_key_request)
        awaitTag("team-key-phone:Waiting")
        assertTrue("showed the same code again", shownCode() != code)
    }

    @Test fun aRealBackendAndTheDesktopVaultCodeAgree() {
        assumeTrue("Needs the team key stack's arguments", liveToken != null)
        assertTrue("built for another backend", BuildConfig.API_BASE_URL.startsWith("http://127.0.0.1:"))
        open("ADMINISTRATOR")
        awaitTag("account-team-current")
        compose.onNodeWithTag("account-team-current").performScrollTo().performClick()
        awaitTag("team-key")
        shot("live-team-page")
        compose.onNodeWithTag("team-key").performClick()
        // The stack's administrator approves on their computer.
        hold(approve = { Log.i("team-key-code", it) })
        // Its teammate's computer then asks, and this phone approves it.
        val api = VaultApi(liveToken!!)
        var laptop: TeamKeyRecipient? = null
        await("the teammate's request") {
            laptop = runBlocking { api.teamKey(team) }.recipients.singleOrNull { !it.approved }
            laptop?.let { compose.onAllNodesWithTag("team-key-approve:${it.id}").fetchSemanticsNodes().isNotEmpty() } == true
        }
        val asking = laptop!!
        compose.onNodeWithTag("team-key-approve:${asking.id}").performScrollTo().performClick()
        awaitTag("team-key-approve-confirm")
        shot("live-approve")
        approveWith(args.getString("teamKeyLaptopCode")!!)
        await("the approval") { runBlocking { api.teamKey(team) }.recipients.single { it.id == asking.id }.approved }
        // The approval unlocked the phone's vault key a moment ago: it opens what the Desktop code sealed.
        val keys = VaultKeys(context, user.id)
        val teamKeys = runBlocking { api.teamKey(team) }.open(team, keys.device()!!.deviceId, keys.privateKey(), keys.teams)
        assertEquals(args.getString("teamKeyWords"), TeamEnvelope.open(teamKeys::getValue,
            TeamEnvelope.Place(team, "message", "team-key-check", "text"), args.getString("teamKeySealed")!!))
        shot("live-holders")
        // The stack turns encryption on and posts, sealed, from the administrator's computer.
        // Signing in does this in the app: the composer takes no draft before it.
        runBlocking { (context.applicationContext as NuphosApplication).incomingShares.bindAccount(user.id) }
        compose.runOnUiThread {
            store = AgentStore(liveToken!!, context)
            store.acceptMemberships(listOf(Team(team, "Acme", role = "ADMINISTRATOR")), team)
            chat = args.getString("teamKeyChat")
        }
        // Both sentences as the stack has them.
        awaitText("The studio is booked for Friday.")
        say("Thanks, I will bring the drafts.")
        shot("live-chat")
        // Search reads the same chat back from the server and matches what this phone opened.
        compose.onNodeWithTag("chat-more").performClick()
        compose.onNodeWithTag("chat-search").performClick()
        awaitTag("chat-search-sheet")
        compose.onNode(hasSetTextAction() and hasAnyAncestor(hasTestTag("chat-search-sheet"))).performTextInput("STUDIO is")
        awaitTag("chat-search-hit")
        compose.onAllNodesWithTag("chat-search-hit").assertCountEquals(1)
        shot("live-search")
        compose.onNodeWithTag("chat-search-hit").performClick()
        await("the search to close") { compose.onAllNodesWithTag("chat-search-sheet").fetchSemanticsNodes().isEmpty() }
        // A Task on the computer the stack put online. Its agent gets the words, the backend never does.
        runBlocking { store.loadCredentialOptions() }
        compose.runOnUiThread { task = store.newSession() }
        say("Draft the launch note.")
        awaitText("The launch note is ready.")
        compose.onNodeWithText("e2e1.", substring = true).assertDoesNotExist()
        shot("live-turn")
        compose.runOnUiThread { chat = null; store.disposeForConsent() }
    }

    @Test fun aRequestThatIsGoneGetsNothing() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("ADMINISTRATOR")
        hold()
        askFromLaptop()
        compose.onNodeWithTag("team-key-approve:laptop").performScrollTo().performClick()
        awaitTag("team-key-approve-confirm")
        synchronized(this) { state = state.copy(recipients = state.recipients.filter { it.id != "laptop" }) }
        approveWith(laptopCode)
        awaitText(str(R.string.team_key_request_changed))
        shot("10-request-changed")
        assertTrue(approvals.isEmpty())
    }

    @Test fun aMemberWhoIsNoAdministratorCannotApprove() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("EDITOR")
        hold()
        askFromLaptop()
        compose.onNodeWithTag("team-key-approve:laptop").assertDoesNotExist()
        compose.onNodeWithTag("team-key-decline:laptop").assertDoesNotExist()
    }
}
