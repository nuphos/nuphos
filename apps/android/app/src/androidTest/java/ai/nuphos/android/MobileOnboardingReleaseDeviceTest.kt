package ai.nuphos.android

import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.ui.LocalAuthSession
import android.content.Context
import android.content.ContextWrapper
import ai.nuphos.android.session.MobileOnboardingSwitch
import ai.nuphos.android.ui.onboarding.MobileOnboardingEntry
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.InputStream
import java.net.ServerSocket
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * The mobile onboarding a new account is routed to after sign-in (#5679), as iOS
 * `MobileOnboardingReleaseUITests`: the entry as a release build decides it (no test switch), against
 * a local fixture backend on this device, never production. Sign-in itself is covered elsewhere, so
 * each account comes in signed in with a token bound to the fixture.
 */
@RunWith(AndroidJUnit4::class)
class MobileOnboardingReleaseDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private val run = UUID.randomUUID().toString().take(8)
    private val requests = CopyOnWriteArrayList<String>()
    /** Each request's query and body, by "METHOD path"; a ZIP body is kept as its size. */
    private val sent = java.util.concurrent.ConcurrentHashMap<String, Pair<String, String>>()
    /** The manifest.json of each ZIP body, by "METHOD path". */
    private val manifests = java.util.concurrent.ConcurrentHashMap<String, JSONObject>()
    /** The free computer's Box state, and what the Bot import's apply answers. */
    @Volatile private var boxState = "running"
    @Volatile private var applied = APPLIED
    @Volatile private var devicePolls = 0
    /** Claiming makes the account's team, as the backend does; an applied import makes its Bot. */
    @Volatile private var teamMade = false
    @Volatile private var botMade = false
    /** How many reads of the face list fail before it is answered, the faces it lists, and how the face change is answered. */
    @Volatile private var facesFailures = 0
    @Volatile private var facesListed = PICKABLE
    @Volatile private var avatarStatus = 200
    private lateinit var server: ServerSocket
    private lateinit var origin: String
    private var launch by mutableIntStateOf(0)
    private var account by mutableStateOf<Pair<NuphosUser, String>?>(null)

    init {
        InstrumentationRegistry.getInstrumentation().uiAutomation
            .grantRuntimePermission(app.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
    }

    @Before fun startBackend() {
        // As a release build: no test override, with iOS's NUPHOS_ONBOARDING_ANY_SERVER for the local server.
        MobileOnboardingSwitch.enabledForTests = null
        MobileOnboardingSwitch.capture(anyServerExtra = "1", tourPageExtra = null)
        server = ServerSocket(0, 16, java.net.InetAddress.getByName("127.0.0.1"))
        origin = "http://127.0.0.1:${server.localPort}"
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                socket.use { client ->
                    val input = BufferedInputStream(client.getInputStream())
                    val line = readLine(input) ?: return@use
                    var auth = ""
                    var length = 0
                    while (true) {
                        val header = readLine(input) ?: break
                        if (header.isEmpty()) break
                        if (header.startsWith("Authorization:", ignoreCase = true)) auth = header.substringAfter(":").trim()
                        if (header.startsWith("Content-Length:", ignoreCase = true)) length = header.substringAfter(":").trim().toInt()
                    }
                    val raw = ByteArray(length).also { DataInputStream(input).readFully(it) }
                    val method = line.substringBefore(" ")
                    val target = line.split(" ").getOrElse(1) { "/" }
                    val path = target.substringBefore("?").trimStart('/')
                    val token = auth.removePrefix("Bearer ")
                    val body = if (raw.size >= 2 && raw[0] == 'P'.code.toByte() && raw[1] == 'K'.code.toByte()) "<zip ${raw.size} bytes>" else String(raw)
                    sent["$method $path"] = target.substringAfter("?", "") to body
                    if (body.startsWith("<zip ")) java.util.zip.ZipInputStream(raw.inputStream()).use { zip ->
                        generateSequence { zip.nextEntry }.firstOrNull { it.name == "manifest.json" }
                            ?.let { manifests["$method $path"] = JSONObject(String(zip.readBytes())) }
                    }
                    requests += "$method $path"
                    val (status, answer) = answer(method, path, token)
                    val bytes = answer.toByteArray()
                    client.getOutputStream().apply {
                        write("HTTP/1.1 $status OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        write(bytes)
                        flush()
                    }
                }
            }
        }
    }

    private fun readLine(input: InputStream): String? {
        val out = ByteArrayOutputStream()
        while (true) {
            val byte = input.read()
            if (byte < 0) return if (out.size() == 0) null else out.toString()
            if (byte == '\n'.code) return out.toString().trimEnd('\r')
            out.write(byte)
        }
    }

    /** The backend routes the onboarding uses, with fictional data. */
    private fun answer(method: String, path: String, token: String): Pair<Int, String> = when ("$method $path") {
        "GET teams" -> 200 to (if (teamMade) """{"teams":[{"id":"$NEW_TEAM","name":"My workspace","isOwner":true}]}""" else if (token.startsWith("team-")) """{"teams":[{"id":"6650c0ffee0000000000000a","name":"Hooli","isOwner":true}]}""" else """{"teams":[]}""")
        "GET invitations" -> 200 to (if (token.startsWith("invited-")) """{"invitations":[{"id":"inv"}]}""" else """{"invitations":[]}""")
        "POST teams" -> (201 to """{"team":{"id":"$NEW_TEAM","name":"My workspace","isOwner":true,"role":"ADMINISTRATOR"}}""").also { teamMade = true }
        "GET agent/conversations" -> 200 to (if (botMade) """{"conversations":[{"sessionId":"bot-1","title":"Ada"}]}""" else """{"conversations":[]}""")
        // The Box is listed first while it starts, then with OpenCode on it.
        "GET agent/devices" -> 200 to (++devicePolls).let { poll ->
            val state = if (boxState == "running" && poll == 1) "starting" else boxState
            """{"devices":[{"deviceId":"box-1","label":"Computer 1","online":true,"access":"owner","box":{"state":"$state"}}]}"""
        }
        "GET teams/$NEW_TEAM/agent-runtimes" -> 200 to (if (boxState == "running" && devicePolls >= 2)
            """{"runtimes":[{"id":"rt-opencode","provider":"opencode","label":"OpenCode","status":"active","kind":"external","local":{"deviceId":"box-1","signedIn":true}},{"id":"rt-codex","provider":"codex","label":"Codex","status":"active","kind":"external","local":{"deviceId":"box-1","signedIn":true}}]}"""
        else """{"runtimes":[]}""")
        // The faces this workspace can pick: a few of the bundled ones, and never the seasonal one that is closed.
        "GET agent/bot-faces" -> if (facesFailures-- > 0) 500 to """{"error":"fixture"}"""
            else 200 to facesListed.joinToString(",", "{\"faces\":[", "]}") { "\"$it\"" }
        "PATCH agent/conversations/bot-1/avatar" -> avatarStatus to (if (avatarStatus == 200) "{}" else """{"error":"That avatar is not available"}""")
        "POST agent/bot-imports/preview" -> 200 to """{"id":"batch-1","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"staged"}]}"""
        "POST agent/bot-imports/batch-1/apply" -> (200 to applied).also { if (applied == APPLIED) botMade = true }
        "PATCH agent/conversations/bot-1/title" -> 200 to """{"title":"Ada"}"""
        else -> 200 to "{}"
    }

    @After fun stopBackend() {
        server.close()
        AiAccess.clear()
        MobileOnboardingSwitch.enabledForTests = false
        MobileOnboardingSwitch.capture(anyServerExtra = null, tourPageExtra = null)
    }

    private fun signedIn(kind: String): Pair<NuphosUser, String> {
        val token = "$kind-$run"
        assertTrue("never production", origin != BackendOrigin.DEFAULT)
        BackendOrigin.bind(token, origin)
        // Signed in and agreed to AI data sharing, which comes before the entry.
        AiAccess.activate(token); AiAccess.grant(token)
        return NuphosUser(id = "$kind-user-$run") to token
    }

    private fun show(user: NuphosUser, token: String) {
        account = user to token
        // The Connect AI step reads the signed-in session, as the app provides it.
        val auth = AuthSession(app.applicationContext as NuphosApplication, TokenStore(object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("release_fixture_$name", mode)
        }))
        compose.runOnUiThread { auth.adoptSynthetic(token, user) }
        compose.setContent {
            NuphosTheme {
              CompositionLocalProvider(LocalAuthSession provides auth) {
                key(launch) {
                    account?.let { (shownUser, shownToken) ->
                        MobileOnboardingEntry(shownUser, shownToken, currentToken = { account?.second }, onSignOut = {}) { chat ->
                            Text("home")
                            chat?.let { Text("bot ${it.sessionId}") }
                        }
                    }
                }
              }
            }
        }
    }

    /** As a relaunch: the entry starts over with what it saved. */
    private fun relaunch() {
        compose.runOnIdle { launch++ }
    }

    private fun count(tag: String) = compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().size
    private fun homeShown() = compose.onAllNodes(hasText("home")).fetchSemanticsNodes().isNotEmpty()

    /** True once [shown] holds, false if [never] holds first. */
    private fun waitFor(timeout: Long = 30_000, never: () -> Boolean, shown: () -> Boolean): Boolean {
        var result = false
        compose.waitUntil(timeout) {
            if (never()) true else shown().also { result = it }
        }
        return result
    }

    private fun tourShown() = compose.onAllNodes(hasTestTag("onboarding.page.0")).fetchSemanticsNodes().isNotEmpty()

    /** Moves through the tour to the free computer, then chooses the person's own computer. */
    private fun skipTour() {
        walkToClaim()
        compose.onNodeWithText(app.getString(R.string.onboarding_claim_skip)).performClick()
    }

    /** Moves through the tour, choosing no tools, to the free computer's offer. */
    private fun walkToClaim() {
        val own = app.getString(R.string.onboarding_claim_skip)
        repeat(40) {
            if (compose.onAllNodes(hasTestTag("onboarding.claim.skip") and isEnabled()).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodes(hasTestTag("onboarding.page.4")).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodes(hasTestTag("onboarding.next") and hasText(app.getString(R.string.onboarding_claim_claim)))
                    .fetchSemanticsNodes().isNotEmpty()) {
                return
            }
            for (tag in listOf("onboarding.continue", "onboarding.next")) {
                if (count(tag) > 0) {
                    compose.onAllNodes(hasTestTag(tag))[0].performClick()
                    break
                }
            }
            compose.mainClock.advanceTimeBy(2_000)
            compose.waitForIdle()
        }
        throw AssertionError("the tour never offered “$own”")
    }

    @Test fun newAccountSeesTheTourAndSkippingItLeadsHomeOnRelaunch() {
        val (user, token) = signedIn("new")
        show(user, token)
        assertTrue("a new account with no workspace landed on Home instead of the onboarding tour: $requests",
            waitFor(never = ::homeShown, shown = ::tourShown))
        skipTour()
        compose.waitUntil(20_000) { homeShown() }
        relaunch()
        compose.waitForIdle()
        assertTrue("a relaunch after skipping the tour did not go straight Home", homeShown())
        assertEquals(0, count("onboarding.checking"))
        // Skip never creates a workspace or a Bot: only the gate's two reads reached the backend.
        assertEquals(setOf("GET teams", "GET invitations"), requests.toSet())
    }

    @Test fun accountWithATeamGoesHomeWithNoTourAndLaterLaunchesSkipTheCheck() {
        val (user, token) = signedIn("team")
        show(user, token)
        assertTrue("an account with a workspace was shown the onboarding tour", waitFor(never = ::tourShown, shown = ::homeShown))
        val checks = requests.size
        relaunch()
        compose.waitForIdle()
        assertTrue(homeShown())
        assertEquals("a settled account waited on the onboarding check", 0, count("onboarding.checking"))
        assertEquals(checks, requests.size)
    }

    @Test fun invitedAccountGoesHomeAndASecondAccountIsDecidedOnItsOwn() {
        val (invited, invitedToken) = signedIn("invited")
        show(invited, invitedToken)
        assertTrue("an invited account with no workspace was shown the onboarding tour", waitFor(never = ::tourShown, shown = ::homeShown))
        // A second, new account on the same device.
        val second = signedIn("new")
        compose.runOnIdle { account = second }
        assertTrue("a new second account on the same device was not shown the onboarding tour",
            waitFor(never = ::homeShown, shown = ::tourShown))
    }

    private fun enabledButton(text: String) =
        compose.onAllNodes(hasTestTag("onboarding.next") and hasText(text) and isEnabled()).fetchSemanticsNodes().isNotEmpty()

    /** A new account claims the free computer and waits for it to come up. */
    private fun claim() {
        val (user, token) = signedIn("new")
        show(user, token)
        assertTrue("a new account landed on Home instead of the onboarding tour: $requests", waitFor(never = ::homeShown, shown = ::tourShown))
        walkToClaim()
        compose.onNodeWithTag("onboarding.next").performClick()
    }

    /** Claimed and named "Ada", with Create the next tap. */
    private fun claimAndName(free: Boolean = false) {
        claim()
        // The play takes about fourteen seconds; the computer is polled meanwhile.
        compose.waitUntil(60_000) { enabledButton(app.getString(R.string.onboarding_continue)) }
        compose.onNodeWithTag("onboarding.next").performClick()
        // The Box already has a signed-in runtime, so the required AI step shows it as connected.
        compose.waitUntil(30_000) { count("onboarding.ai.continue") > 0 }
        if (free) {
            compose.onNodeWithText(app.getString(R.string.onboarding_ai_connect_another)).performClick()
            compose.onNodeWithTag("onboarding.ai.none").performScrollTo().performClick()
            compose.onNodeWithTag("onboarding.ai.nosub.free").assertExists("Someone without a subscription has no way on").performClick()
        } else compose.onNodeWithTag("onboarding.ai.continue").performClick()
        compose.waitUntil(5_000) { enabledButton(app.getString(R.string.onboarding_claim_create)) }
        compose.onNodeWithTag("onboarding.claim.name").performClick().performTextInput("Ada")
    }

    private fun botShown() = compose.onAllNodes(hasText("bot channel-1")).fetchSemanticsNodes().isNotEmpty()

    @Test fun claimingCreatesTheWorkspaceWaitsForOpenCodeAndOpensTheBotsChat() {
        claimAndName()
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { botShown() }

        assertEquals("the gate's two reads come first", setOf("GET teams", "GET invitations"), requests.take(2).toSet())
        val polls = requests.drop(2).filter { it == "GET agent/devices" || it == "GET teams/$NEW_TEAM/agent-runtimes" }
        assertTrue("the computer was not polled until OpenCode came up: $requests", polls.count { it == "GET agent/devices" } >= 2 &&
            "GET teams/$NEW_TEAM/agent-runtimes" in polls)
        assertEquals(listOf(
            "GET teams",
            "POST teams",
            "GET agent/bot-faces",
            "POST agent/bot-imports/preview",
            "POST agent/bot-imports/batch-1/apply",
            // Whether the team is end-to-end encrypted, which decides how the name leaves the phone.
            "GET teams/$NEW_TEAM",
            "PATCH agent/conversations/bot-1/title",
            "PATCH agent/conversations/bot-1/avatar",
        ), requests.drop(2) - polls.toSet())

        assertEquals("My workspace", JSONObject(sent.getValue("POST teams").second).getString("name"))
        for (route in listOf("POST agent/bot-imports/preview", "POST agent/bot-imports/batch-1/apply")) {
            val query = sent.getValue(route).first
            for (item in listOf("teamId=$NEW_TEAM", "runtimeId=rt-codex", "agentRuntime=codex")) assertTrue("$route lacks $item: $query", item in query)
        }
        assertTrue(sent.getValue("POST agent/bot-imports/preview").second.startsWith("<zip "))
        // Apply starts the Bot's first turn, which introduces it by the previewed name (#7009).
        val bot = manifests.getValue("POST agent/bot-imports/preview").getJSONArray("bots").getJSONObject(0)
        assertEquals("the Bot was previewed under another name than the one picked", "Ada", bot.getString("name"))
        assertFalse("the Bot's instructions name it \"Nubie the First\"", "Nubie the First" in bot.getString("instructions"))
        val selection = JSONObject(sent.getValue("POST agent/bot-imports/batch-1/apply").second)
        assertEquals("nuphos-guide", selection.getJSONArray("botKeys").getString(0))
        assertEquals(1, selection.getJSONArray("botKeys").length())
        assertEquals(0, selection.getJSONArray("chatKeys").length())
        assertFalse(selection.getBoolean("enableSchedules"))
        assertEquals("Ada", JSONObject(sent.getValue("PATCH agent/conversations/bot-1/title").second).getString("title"))
        val avatar = JSONObject(sent.getValue("PATCH agent/conversations/bot-1/avatar").second).getString("avatar")
        assertTrue("the Bot wears $avatar, a face this workspace can't pick", avatar.removeSuffix(".svg") in PICKABLE)
    }

    /** Claimed, named and created: true once the Bot's chat opens, false if the page shows an error first. */
    private fun createdBotOpens(): Boolean {
        claimAndName()
        compose.onNodeWithTag("onboarding.next").performClick()
        return waitFor(never = { count("onboarding.claim.error") > 0 }, shown = ::botShown)
    }

    @Test fun aFaceTheBackendRefusesStillOpensTheBotsChat() {
        avatarStatus = 400
        assertTrue("a refused face failed the import the Bot was already made by: $requests", createdBotOpens())
        assertEquals("the Bot was imported again", 1, requests.count { it == "POST agent/bot-imports/batch-1/apply" })
    }

    @Test fun aFaceListReadOnRetryIsTheOneTheBotWears() {
        facesFailures = 1
        assertTrue("the Bot's chat did not open: $requests", createdBotOpens())
        assertEquals("the face list was not read again: $requests", 2, requests.count { it == "GET agent/bot-faces" })
        val avatar = JSONObject(sent.getValue("PATCH agent/conversations/bot-1/avatar").second).getString("avatar")
        assertTrue("the Bot wears $avatar, a face this workspace can't pick", avatar in PICKABLE)
    }

    @Test fun aFaceListThatCannotBeReadGivesTheBotNoFace() {
        facesFailures = Int.MAX_VALUE
        assertTrue("the Bot's chat did not open: $requests", createdBotOpens())
        assertFalse("a face was sent with no list to check it against: $requests", "PATCH agent/conversations/bot-1/avatar" in requests)
        assertEquals("the face list was not read three times: $requests", 3, requests.count { it == "GET agent/bot-faces" })
    }

    @Test fun aWorkspaceThatCanPickNoFaceGivesTheBotNone() {
        facesListed = emptyList()
        assertTrue("the Bot's chat did not open: $requests", createdBotOpens())
        assertFalse("a face was sent though the workspace can pick none: $requests", "PATCH agent/conversations/bot-1/avatar" in requests)
    }

    @Test fun aBoxThatFailsSaysSoAndSkipCreatesNoBot() {
        boxState = "error"
        claim()
        val failed = app.getString(R.string.onboarding_claim_failed)
        compose.waitUntil(60_000) { compose.onAllNodes(hasText(failed)).fetchSemanticsNodes().isNotEmpty() }
        assertTrue("the primary button is enabled after the Box failed",
            compose.onAllNodes(hasTestTag("onboarding.next") and isEnabled()).fetchSemanticsNodes().isEmpty())
        compose.waitUntil(10_000) { compose.onAllNodes(hasTestTag("onboarding.claim.skip") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("onboarding.claim.skip").performClick()
        compose.waitUntil(20_000) { homeShown() }
        assertFalse(botShown())
        assertTrue("skip after a failed Box reached the Bot import: $requests", requests.none { "bot-imports" in it || "agent/conversations" in it })
    }

    @Test fun aBoxStillStartingAMinuteInOffersContinueAndCreatesNoBot() {
        boxState = "creating"
        val (user, token) = signedIn("new")
        show(user, token)
        assertTrue("a new account landed on Home instead of the onboarding tour: $requests", waitFor(never = ::homeShown, shown = ::tourShown))
        walkToClaim()
        // The page's minute runs on the test clock from the tap.
        compose.mainClock.autoAdvance = false
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.mainClock.advanceTimeBy(55_000)
        assertEquals("Continue or Skip was offered before the minute was up", 0, count("onboarding.next") + count("onboarding.claim.skip"))
        compose.mainClock.advanceTimeBy(10_000)
        assertTrue("a Box still starting a minute in offered no Continue: $requests", enabledButton(app.getString(R.string.onboarding_continue)))
        assertTrue("a Box still starting a minute in was not called slow",
            compose.onAllNodes(hasText("Taking longer than usual")).fetchSemanticsNodes().isNotEmpty())
        assertTrue("the Box was never polled: $requests", "GET agent/devices" in requests)
        compose.mainClock.autoAdvance = true
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(20_000) { homeShown() }
        assertFalse(botShown())
        assertTrue("Continue while the Box was starting reached the Bot import: $requests", requests.none { "bot-imports" in it || "agent/conversations" in it })
    }

    /**
     * Claiming makes the account's team, so an app closed before the first Bot has one when it opens
     * again. It returns to the free computer until the onboarding is finished, not to an empty Home.
     */
    @Test fun reopeningAfterTheClaimReturnsToTheFreeComputerUntilFinished() {
        boxState = "creating"
        claim()
        compose.waitUntil(30_000) { teamMade }
        relaunch()
        val starting = app.getString(R.string.onboarding_claim_title_starting)
        assertTrue("reopening after the claim left the onboarding for a Home with no Bots: $requests",
            waitFor(never = ::homeShown) { compose.onAllNodes(hasText(starting)).fetchSemanticsNodes().isNotEmpty() })
        compose.onNodeWithTag("onboarding.page.4").assertExists()
        assertEquals("the claimed computer offers a way back into the tour", 0, count("onboarding.back"))
        assertEquals("the resumed claim made a second workspace: $requests", 1, requests.count { it == "POST teams" })
        assertEquals("teamId=$NEW_TEAM&limit=1&sort=activity&scope=mine&archived=exclude&bots=true", sent.getValue("GET agent/conversations").first)

        // Once the Bot is made the onboarding is finished, so the next launch goes Home without asking.
        devicePolls = 0
        boxState = "running"
        compose.waitUntil(60_000) { enabledButton(app.getString(R.string.onboarding_continue)) }
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { count("onboarding.ai.continue") > 0 }
        compose.onNodeWithTag("onboarding.ai.continue").performClick()
        compose.waitUntil(5_000) { enabledButton(app.getString(R.string.onboarding_claim_create)) }
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { botShown() }
        val reads = requests.size
        relaunch()
        compose.waitForIdle()
        assertTrue("a finished onboarding opened again", homeShown())
        assertEquals("a finished onboarding was checked again: $requests", reads, requests.size)
    }

    /** Without a subscription the first Bot runs on the free computer's own OpenCode (#8508). */
    @Test fun withoutASubscriptionTheFirstBotUsesTheFreeOpenCode() {
        claimAndName(free = true)
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { botShown() }
        for (route in listOf("POST agent/bot-imports/preview", "POST agent/bot-imports/batch-1/apply")) {
            val query = sent.getValue(route).first
            for (item in listOf("teamId=$NEW_TEAM", "runtimeId=rt-opencode", "agentRuntime=opencode")) assertTrue("$route lacks $item: $query", item in query)
        }
    }

    @Test fun aFirstBotThatFailsCanBeSkipped() {
        applied = """{"id":"batch-1","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"failed","error":"The fixture refused this import."}]}"""
        claimAndName()
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { count("onboarding.claim.error") > 0 }
        // The computer is already theirs, so it is not "I'll use my own computer" any more.
        val skip = hasTestTag("onboarding.claim.skip") and hasText(app.getString(R.string.onboarding_skip)) and isEnabled()
        val offered = runCatching { compose.waitUntil(5_000) { compose.onAllNodes(skip).fetchSemanticsNodes().isNotEmpty() } }.isSuccess
        assertTrue("a first Bot that could not be created left no way out", offered)
        compose.onNode(skip).performClick()
        compose.waitUntil(20_000) { homeShown() }
        assertFalse(botShown())
        relaunch()
        compose.waitForIdle()
        assertTrue("a skipped first Bot opened the onboarding again", homeShown())
    }

    @Test fun anImportThatFailsShowsWhyAndCreateCanBeRetried() = importFailsThenRetries(
        """{"id":"batch-1","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"failed","error":"The fixture refused this import."}]}""")

    @Test fun anImportAppliedWithoutAChatShowsAnErrorAndCreateCanBeRetried() = importFailsThenRetries(
        """{"id":"batch-1","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"applied"}]}""")

    private fun importFailsThenRetries(failure: String) {
        applied = failure
        claimAndName()
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { count("onboarding.claim.error") > 0 }
        assertFalse(homeShown())
        assertTrue("a failed import renamed the Bot: $requests", requests.none { "agent/conversations" in it })
        compose.waitUntil(5_000) { enabledButton(app.getString(R.string.onboarding_claim_create)) }
        applied = APPLIED
        compose.onNodeWithTag("onboarding.next").performClick()
        compose.waitUntil(30_000) { botShown() }
        assertEquals(2, requests.count { it == "POST agent/bot-imports/batch-1/apply" })
    }

    private companion object {
        const val NEW_TEAM = "6650c0ffee0000000000000b"
        /** Two of the bundled faces, so a face drawn from every bundled one would almost never be among them. */
        val PICKABLE = listOf("07-ada", "29-amelia-earhart")
        const val APPLIED = """{"id":"batch-1","items":[{"key":"nuphos-guide","sessionId":"bot-1","state":"applied","privateChatId":"channel-1"}]}"""
    }
}
