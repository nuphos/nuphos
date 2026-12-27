package ai.nuphos.android.vault

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.R
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.TeamKeyVersion
import ai.nuphos.android.data.TeamKeyWrap
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.vault.TeamKeyPage
import android.app.KeyguardManager
import android.content.Context
import android.graphics.Bitmap
import android.os.ParcelFileDescriptor
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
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
 * That key needs a screen lock: with a PIN of 1234 every test runs, without one only the first does.
 */
@RunWith(AndroidJUnit4::class)
class TeamKeyFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context: Context = instrumentation.targetContext
    private val user = NuphosUser.preview
    private val team = "64b5f1c2e4b0a1d2c3e4f501"
    private val teamKeys = mapOf(1 to ByteArray(32) { 1 }, 2 to ByteArray(32) { 2 })
    private val studio = VaultCrypto.generateDeviceKey()
    private val laptop = VaultCrypto.generateDeviceKey()
    private var dark by mutableStateOf(false)

    /** The phone's Vault device once set up, as JSON for the Vault routes. */
    @Volatile private var phone: JSONObject? = null
    @Volatile private var state = TeamKeyState(
        listOf(recipient("studio", "Studio Mac", studio.publicKey, "approved")), teamKeys.keys.map { TeamKeyVersion(it) },
    )
    private val approvals = mutableListOf<JSONObject>()

    private fun recipient(id: String, name: String, key: ByteArray, state: String, user: String = "u-hiro") =
        TeamKeyRecipient(id, user, "d-$id", name, VaultCrypto.b64(key), state)

    private fun put(added: TeamKeyRecipient) { state = state.copy(recipients = state.recipients.filter { it.id != added.id } + added) }

    /** What an administrator's computer does: the phone becomes a holder of every version. */
    private fun approvePhone() {
        val mine = state.recipients.single { it.id == "phone" }
        put(mine.copy(state = "approved"))
        state = state.copy(versions = teamKeys.map { (v, key) ->
            TeamKeyVersion(v, listOf(TeamKeyWrap("phone", TeamKey.wrap(key, team, v, VaultCrypto.fromB64(mine.publicKey)))))
        })
    }

    private val client = OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val body = request.body?.let { okio.Buffer().also { b -> it.writeTo(b) }.readUtf8() }?.let(::JSONObject)
        val base = "/teams/$team/vault/team-key"
        val reply = synchronized(this) {
            when (val call = "${request.method} ${request.url.encodedPath}") {
                "GET /vault/devices" -> JSONObject().put("devices", JSONArray(listOfNotNull(phone))).toString()
                "POST /vault/devices" -> {
                    phone = JSONObject().put("id", "d-phone").put("name", "Pixel").put("publicKey", body!!.getString("publicKey")).put("state", "enrolled")
                    JSONObject().put("device", phone).toString()
                }
                "GET /vault/items" -> """{"items":[]}"""
                "GET $base" -> Http.json.encodeToString(TeamKeyState.serializer(), state)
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

    private fun open(role: String) {
        val app = context.applicationContext as NuphosApplication
        val auth = AuthSession(app, app.tokenStore)
        fun set(name: String, value: Any?) = AuthSession::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(auth, value)
        set("token", "synthetic-team-key-token")
        set("state\$delegate", mutableStateOf<AuthSession.State>(AuthSession.State.SignedIn(user)))
        compose.setContent {
            NuphosTheme(dark) {
                CompositionLocalProvider(LocalAuthSession provides auth) {
                    TeamKeyPage(Team(team, "Acme", role = role), onDismiss = {}, newApi = { VaultApi(it, client) },
                        readMembers = { listOf(TeamMember("u-hiro", "Hiro Tanaka"), TeamMember(user.id, "Ada Lin")) })
                }
            }
        }
    }

    /** Sets up the phone's Vault from the page, asks for the key and has an administrator approve it. */
    private fun hold() {
        awaitText(str(R.string.team_key_needs_vault))
        shot("1-needs-vault")
        click(R.string.team_key_open_vault)
        awaitText(str(R.string.vault_set_up))
        compose.onNodeWithText(str(R.string.vault_set_up)).performClick()
        awaitText(str(R.string.vault_empty))
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        awaitText(str(R.string.team_key_can_request))
        shot("2-can-request")
        click(R.string.team_key_request)
        awaitTag("team-key-phone:Waiting")
        val own = VaultCrypto.fromB64(checkNotNull(VaultKeys(context, user.id).device()).publicKey)
        compose.onNodeWithText(VaultCrypto.fingerprint(own)).assertExists()
        shot("3-waiting")
        synchronized(this) { approvePhone() }
        awaitTag("team-key-phone:Holds")
    }

    private fun askFromLaptop() {
        synchronized(this) { put(recipient("laptop", "Hiro’s MacBook Air", laptop.publicKey, "pending")) }
        awaitTag("team-key-recipient:laptop")
    }

    /** Light and dark, for a review; a person reads them, no assertion does. */
    private fun shot(name: String) {
        // The additional test output is what CI uploads with the report.
        val folder = File(InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return, "team-key").apply { mkdirs() }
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

    @Test fun aTeamWithoutAKeySaysWhereItIsMade() {
        state = TeamKeyState(emptyList(), emptyList())
        open("ADMINISTRATOR")
        awaitText(str(R.string.team_key_none_admin))
        compose.onNodeWithText(str(R.string.team_key_request)).assertDoesNotExist()
        shot("0-no-key")
    }

    @Test fun thePhoneGetsTheKeyThenApprovesAnotherDevice() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("ADMINISTRATOR")
        hold()
        askFromLaptop()
        shot("4-request")
        compose.onNodeWithTag("team-key-approve:laptop").performScrollTo().performClick()
        awaitText(VaultCrypto.fingerprint(laptop.publicKey))
        shot("5-approve")
        assertTrue("approved before it was confirmed", approvals.isEmpty())
        compose.onNodeWithTag("team-key-approve-confirm").performClick()
        await("the approval") { approvals.isNotEmpty() }
        val wraps = approvals.single().getJSONArray("wraps")
        assertEquals(teamKeys.size, wraps.length())
        for (i in 0 until wraps.length()) wraps.getJSONObject(i).let {
            val version = it.getInt("version")
            assertArrayEquals(teamKeys[version], TeamKey.unwrap(it.getString("wrapped"), team, version, laptop.privateKey))
        }
        await("the request to go") { compose.onAllNodesWithTag("team-key-approve:laptop").fetchSemanticsNodes().isEmpty() }
        shot("6-holders")
    }

    @Test fun aKeySwappedAfterTheComparisonGetsNothing() {
        assumeTrue(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        open("ADMINISTRATOR")
        hold()
        askFromLaptop()
        compose.onNodeWithTag("team-key-approve:laptop").performScrollTo().performClick()
        awaitText(VaultCrypto.fingerprint(laptop.publicKey))
        synchronized(this) { put(recipient("laptop", "Hiro’s MacBook Air", VaultCrypto.generateDeviceKey().publicKey, "pending")) }
        compose.onNodeWithTag("team-key-approve-confirm").performClick()
        awaitText(str(R.string.team_key_request_changed))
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
