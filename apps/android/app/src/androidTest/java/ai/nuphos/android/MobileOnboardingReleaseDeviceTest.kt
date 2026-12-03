package ai.nuphos.android

import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.MobileOnboardingSwitch
import ai.nuphos.android.ui.onboarding.MobileOnboardingEntry
import ai.nuphos.android.ui.theme.NuphosTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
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
                    val input = client.getInputStream().bufferedReader()
                    val line = input.readLine() ?: return@use
                    var auth = ""
                    while (true) {
                        val header = input.readLine() ?: break
                        if (header.isEmpty()) break
                        if (header.startsWith("Authorization:", ignoreCase = true)) auth = header.substringAfter(":").trim()
                    }
                    val path = line.split(" ").getOrElse(1) { "/" }.substringBefore("?").trimStart('/')
                    val token = auth.removePrefix("Bearer ")
                    requests += "${line.substringBefore(" ")} $path"
                    val body = when (path) {
                        "teams" -> if (token.startsWith("team-")) """{"teams":[{"id":"6650c0ffee0000000000000a","name":"Hooli","isOwner":true}]}""" else """{"teams":[]}"""
                        "invitations" -> if (token.startsWith("invited-")) """{"invitations":[{"id":"inv"}]}""" else """{"invitations":[]}"""
                        else -> "{}"
                    }
                    val bytes = body.toByteArray()
                    client.getOutputStream().apply {
                        write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        write(bytes)
                        flush()
                    }
                }
            }
        }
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
        compose.setContent {
            NuphosTheme {
                key(launch) {
                    account?.let { (shownUser, shownToken) ->
                        MobileOnboardingEntry(shownUser, shownToken, currentToken = { account?.second }, onSignOut = {}) { Text("home") }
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
        val own = app.getString(R.string.onboarding_claim_skip)
        repeat(40) {
            if (compose.onAllNodes(hasTestTag("onboarding.claim.skip") and isEnabled()).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodes(hasTestTag("onboarding.page.4")).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodes(hasTestTag("onboarding.next") and hasText(app.getString(R.string.onboarding_claim_claim)))
                    .fetchSemanticsNodes().isNotEmpty()) {
                compose.onNodeWithText(own).performClick()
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
}
