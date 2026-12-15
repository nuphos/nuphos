package ai.nuphos.android

import ai.nuphos.android.phone.DownloadStatus
import ai.nuphos.android.phone.PhoneAccount
import ai.nuphos.android.phone.PhoneCodexState
import ai.nuphos.android.phone.PhoneRuntimeController
import ai.nuphos.android.phone.PhoneRuntimeHost
import ai.nuphos.android.phone.PhoneRuntimeProcess
import ai.nuphos.android.phone.PhoneRuntimeState
import ai.nuphos.android.phone.PhoneRuntimeStore
import ai.nuphos.android.phone.RuntimeDelivery
import ai.nuphos.android.phone.RuntimeDelivery.Session
import ai.nuphos.android.phone.RuntimeDelivery.Stage
import ai.nuphos.android.phone.StopReason
import java.io.IOException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PhoneRuntimeControllerTest {
    private class FakeProcess : PhoneRuntimeProcess {
        val sent = mutableListOf<String>()
        private val output = Channel<String>(Channel.UNLIMITED)
        var stopped = false

        override fun send(line: String): Boolean {
            sent += line
            return true
        }

        override suspend fun readLines(onLine: suspend (String) -> Unit) {
            for (line in output) onLine(line)
        }

        override fun stop(graceMillis: Long) {
            stopped = true
            output.close()
        }

        fun connected(up: Boolean) = output.trySend("""{"state":"${if (up) "online" else "offline"}","connected":$up}""")
        fun exit() = output.close()
        fun line(json: String) = output.trySend(json)
        fun commands() = sent.map { Json.parseToJsonElement(it).jsonObject["cmd"]!!.jsonPrimitive.content }
    }

    private class FakeHost : PhoneRuntimeHost {
        override var available = true
        var failNext = false
        val launched = mutableListOf<FakeProcess>()

        override fun launch(account: PhoneAccount): PhoneRuntimeProcess {
            if (failNext) {
                failNext = false
                throw IOException("cannot start")
            }
            return FakeProcess().also { launched += it }
        }
    }

    private class MemoryStore : PhoneRuntimeStore {
        override var enabledFor: String? = null
    }

    private val alice = PhoneAccount("https://nuphos.example", "alice", "token-a")
    private val bob = PhoneAccount("https://nuphos.example", "bob", "token-b")

    private class Harness(test: TestScope, background: Boolean, delivery: RuntimeDelivery? = null) {
        val host = FakeHost()
        val store = MemoryStore()
        var account: PhoneAccount? = null
        val dispatcher = StandardTestDispatcher(test.testScheduler)
        val controller = PhoneRuntimeController(
            scope = test.backgroundScope,
            io = dispatcher,
            host = host,
            store = store,
            label = "Nuphos · Test",
            client = "nuphos-android/1.0.0",
            keepsRunningInBackground = background,
            delivery = delivery,
        ) { account }
        val state get() = controller.state.value
        val last get() = host.launched.last()
    }

    private fun TestScope.harness(
        account: PhoneAccount? = null,
        visible: Boolean = true,
        background: Boolean = false,
    ) = Harness(this, background).also {
        it.account = account
        it.controller.foregroundChanged(visible)
        runCurrent()
    }

    @Test
    fun startSendsTheAccountAndBecomesReadyWhenConnected() = runTest {
        val h = harness(alice)
        h.controller.start()
        assertEquals(PhoneRuntimeState.Starting, h.state)
        runCurrent()
        val start = Json.parseToJsonElement(h.last.sent.single()).jsonObject
        assertEquals("start", start["cmd"]!!.jsonPrimitive.content)
        assertEquals(alice.origin, start["base"]!!.jsonPrimitive.content)
        assertEquals(alice.token, start["token"]!!.jsonPrimitive.content)
        assertEquals("Nuphos · Test", start["label"]!!.jsonPrimitive.content)
        assertEquals("nuphos-android/1.0.0", start["client"]!!.jsonPrimitive.content)
        h.last.connected(true)
        runCurrent()
        assertEquals(PhoneRuntimeState.Ready, h.state)
        assertEquals(alice.key, h.store.enabledFor)
    }

    @Test
    fun accountKeyNeverContainsTheToken() {
        assertFalse(alice.key.contains("token"))
        assertFalse(alice.toString().contains(alice.token))
        assertTrue(alice.key != bob.key)
    }

    @Test
    fun startWithoutExecutablesReportsUnavailableAndRemembersNothing() = runTest {
        val h = harness(alice)
        h.host.available = false
        h.controller.start()
        runCurrent()
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Unavailable), h.state)
        assertNull(h.store.enabledFor)
        assertTrue(h.host.launched.isEmpty())
    }

    @Test
    fun userStopEndsTheProcessAndKeepsItStopped() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.controller.stop()
        runCurrent()
        assertTrue(h.last.stopped)
        assertEquals(PhoneRuntimeState.Stopped(StopReason.User), h.state)
        assertNull(h.store.enabledFor)
        h.controller.foregroundChanged(false)
        h.controller.foregroundChanged(true)
        h.controller.networkAvailable()
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun leavingTheScreenStopsAfterTheGracePeriodAndReopeningStartsAgain() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.controller.foregroundChanged(false)
        advanceTimeBy(PhoneRuntimeController.BACKGROUND_GRACE_MS - 1)
        runCurrent()
        assertFalse(h.last.stopped)
        advanceTimeBy(2)
        runCurrent()
        assertTrue(h.last.stopped)
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Background), h.state)
        assertEquals(alice.key, h.store.enabledFor)

        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(2, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Starting, h.state)
    }

    @Test
    fun returningWithinTheGracePeriodKeepsTheSameProcess() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.controller.foregroundChanged(false)
        advanceTimeBy(1_000)
        h.controller.foregroundChanged(true)
        advanceTimeBy(PhoneRuntimeController.BACKGROUND_GRACE_MS * 2)
        runCurrent()
        assertFalse(h.last.stopped)
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun coldStartResumesOnlyForTheAccountTheUserEnabled() = runTest {
        val h = harness(bob, visible = false)
        h.store.enabledFor = alice.key
        h.controller.foregroundChanged(true)
        runCurrent()
        assertTrue(h.host.launched.isEmpty())

        h.account = alice
        h.controller.foregroundChanged(false)
        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun anUnexpectedExitRestartsWithBackoffWhileOpen() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.last.connected(true)
        runCurrent()
        h.last.exit()
        runCurrent()
        assertEquals(PhoneRuntimeState.Reconnecting, h.state)
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[0] + 1)
        runCurrent()
        assertEquals(2, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Reconnecting, h.state)

        h.last.exit()
        runCurrent()
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[0] + 1)
        runCurrent()
        assertEquals(2, h.host.launched.size)
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[1])
        runCurrent()
        assertEquals(3, h.host.launched.size)

        h.last.connected(true)
        runCurrent()
        assertEquals(PhoneRuntimeState.Ready, h.state)
    }

    @Test
    fun aFailedLaunchIsRetried() = runTest {
        val h = harness(alice)
        h.host.failNext = true
        h.controller.start()
        runCurrent()
        assertEquals(PhoneRuntimeState.Reconnecting, h.state)
        assertTrue(h.host.launched.isEmpty())
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[0] + 1)
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun anExitInTheBackgroundWaitsForNuphosToOpen() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.controller.foregroundChanged(false)
        h.last.exit()
        runCurrent()
        advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() * 2)
        runCurrent()
        assertEquals(1, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Background), h.state)
    }

    @Test
    fun aRuntimeThatKeepsExitingBeforeReportingStopsAsFailed() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        for (attempt in 0 until PhoneRuntimeController.MAX_START_FAILURES) {
            h.last.exit()
            runCurrent()
            advanceTimeBy(PhoneRuntimeController.RETRY_MS[attempt] + 1)
            runCurrent()
        }
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Failed), h.state)
        assertEquals(PhoneRuntimeController.MAX_START_FAILURES, h.host.launched.size)
        assertEquals(alice.key, h.store.enabledFor)

        // It no longer restarts by itself, not even when the network returns.
        h.controller.networkAvailable()
        advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() * 2)
        runCurrent()
        assertEquals(PhoneRuntimeController.MAX_START_FAILURES, h.host.launched.size)

        // Starting it again gets the full number of attempts.
        h.controller.start()
        runCurrent()
        assertEquals(PhoneRuntimeState.Starting, h.state)
        h.last.exit()
        runCurrent()
        assertEquals(PhoneRuntimeState.Reconnecting, h.state)
    }

    @Test
    fun reopeningNuphosAfterFailedGetsTheFullNumberOfAttempts() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        for (attempt in 0 until PhoneRuntimeController.MAX_START_FAILURES) {
            h.last.exit()
            runCurrent()
            advanceTimeBy(PhoneRuntimeController.RETRY_MS[attempt] + 1)
            runCurrent()
        }
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Failed), h.state)

        h.controller.foregroundChanged(false)
        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(PhoneRuntimeController.MAX_START_FAILURES + 1, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Starting, h.state)
        h.last.exit()
        runCurrent()
        assertEquals(PhoneRuntimeState.Reconnecting, h.state)
    }

    @Test
    fun aRuntimeThatCannotReachNuphosKeepsRetryingAndStartsWhenTheNetworkReturns() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        // Offline from the start: every run says it cannot reach Nuphos, then exits before reporting any state.
        repeat(PhoneRuntimeController.MAX_START_FAILURES * 2) {
            h.last.line("""{"unreachable":true}""")
            h.last.exit()
            runCurrent()
            assertEquals(PhoneRuntimeState.Reconnecting, h.state)
            advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() + 1)
            runCurrent()
        }
        val launches = h.host.launched.size
        assertEquals(PhoneRuntimeController.MAX_START_FAILURES * 2 + 1, launches)

        // The network returns during a backoff: it starts now, without waiting it out.
        h.last.line("""{"unreachable":true}""")
        h.last.exit()
        runCurrent()
        h.controller.networkAvailable()
        runCurrent()
        assertEquals(launches + 1, h.host.launched.size)
        h.last.connected(true)
        runCurrent()
        assertEquals(PhoneRuntimeState.Ready, h.state)
    }

    @Test
    fun withBackgroundModeARuntimeThatCannotReachNuphosKeepsItsServiceAndReconnects() = runTest {
        val h = harness(alice, background = true)
        h.controller.start()
        runCurrent()
        h.last.connected(true)
        runCurrent()
        h.controller.foregroundChanged(false)
        // The phone goes offline in the background and the runtime restarts while it is.
        h.last.exit()
        runCurrent()
        repeat(PhoneRuntimeController.MAX_START_FAILURES * 2) {
            advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() + 1)
            runCurrent()
            h.last.line("""{"unreachable":true}""")
            h.last.exit()
            runCurrent()
            assertEquals(PhoneRuntimeState.Reconnecting, h.state)
        }
        val launches = h.host.launched.size
        h.controller.networkAvailable()
        runCurrent()
        assertEquals(launches + 1, h.host.launched.size)
        h.last.connected(true)
        runCurrent()
        assertEquals(PhoneRuntimeState.Ready, h.state)
    }

    @Test
    fun anAuthStateUpdateKeepsAPendingRestartsBackoff() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.last.connected(true)
        runCurrent()
        h.last.exit()
        runCurrent()
        h.controller.accountChanged()
        runCurrent()
        assertEquals(1, h.host.launched.size)
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[0] + 1)
        runCurrent()
        assertEquals(2, h.host.launched.size)

        // The next exit waits the second step, not the first again.
        h.last.exit()
        runCurrent()
        h.controller.accountChanged()
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[0] + 1)
        runCurrent()
        assertEquals(2, h.host.launched.size)
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[1])
        runCurrent()
        assertEquals(3, h.host.launched.size)
    }

    @Test
    fun exitsAfterTheRuntimeReportedItsStateKeepRetrying() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        repeat(PhoneRuntimeController.MAX_START_FAILURES * 2) {
            h.last.connected(false)
            h.last.exit()
            runCurrent()
            assertEquals(PhoneRuntimeState.Reconnecting, h.state)
            advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() + 1)
            runCurrent()
        }
        assertEquals(PhoneRuntimeController.MAX_START_FAILURES * 2 + 1, h.host.launched.size)
    }

    @Test
    fun aDroppedConnectionReconnectsWhenTheNetworkReturns() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.last.connected(true)
        h.last.connected(false)
        runCurrent()
        assertEquals(PhoneRuntimeState.Reconnecting, h.state)
        h.controller.networkAvailable()
        runCurrent()
        assertEquals("reconnect", Json.parseToJsonElement(h.last.sent.last()).jsonObject["cmd"]!!.jsonPrimitive.content)
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun theNetworkReturningSkipsTheBackoffAfterAnExit() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.last.exit()
        runCurrent()
        h.controller.networkAvailable()
        runCurrent()
        assertEquals(2, h.host.launched.size)
    }

    @Test
    fun signingOutStopsServingAndAnotherAccountDoesNotInheritIt() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.controller.identityReset()
        runCurrent()
        assertTrue(h.last.stopped)
        assertEquals(PhoneRuntimeState.Stopped(StopReason.AccountChanged), h.state)

        h.account = bob
        h.controller.foregroundChanged(false)
        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun aChangedTokenRestartsWithTheNewOne() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        h.account = PhoneAccount(alice.origin, alice.userId, "token-a2")
        h.controller.foregroundChanged(false)
        h.controller.foregroundChanged(true)
        runCurrent()
        assertTrue(h.host.launched.first().stopped)
        assertEquals(2, h.host.launched.size)
        val start = Json.parseToJsonElement(h.last.sent.single()).jsonObject
        assertEquals("token-a2", start["token"]!!.jsonPrimitive.content)
    }

    @Test
    fun withBackgroundModeLeavingTheScreenKeepsTheProcess() = runTest {
        val h = harness(alice, background = true)
        h.controller.start()
        runCurrent()
        h.last.connected(true)
        h.controller.foregroundChanged(false)
        advanceTimeBy(PhoneRuntimeController.BACKGROUND_GRACE_MS * 2)
        runCurrent()
        assertFalse(h.last.stopped)
        assertEquals(PhoneRuntimeState.Ready, h.state)

        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun withBackgroundModeAnExitRestartsInTheBackground() = runTest {
        val h = harness(alice, background = true)
        h.controller.start()
        runCurrent()
        h.last.exit()
        runCurrent()
        // Leaving the screen while a restart is pending keeps its timer.
        h.controller.foregroundChanged(false)
        advanceTimeBy(PhoneRuntimeController.RETRY_MS[0] + 1)
        runCurrent()
        assertEquals(2, h.host.launched.size)
        h.last.connected(true)
        runCurrent()
        assertEquals(PhoneRuntimeState.Ready, h.state)
    }

    @Test
    fun withBackgroundModeTheNetworkReturningReconnectsInTheBackground() = runTest {
        val h = harness(alice, background = true)
        h.controller.start()
        runCurrent()
        h.controller.foregroundChanged(false)
        h.last.exit()
        runCurrent()
        h.controller.networkAvailable()
        runCurrent()
        assertEquals(2, h.host.launched.size)
    }

    @Test
    fun withBackgroundModeAUserStopStaysStopped() = runTest {
        val h = harness(alice, background = true)
        h.controller.start()
        runCurrent()
        h.controller.foregroundChanged(false)
        h.controller.stop()
        runCurrent()
        assertTrue(h.last.stopped)
        h.controller.networkAvailable()
        h.controller.foregroundChanged(true)
        advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() * 2)
        runCurrent()
        assertEquals(1, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Stopped(StopReason.User), h.state)
    }

    private fun TestScope.readyWithCodex(signedIn: Boolean, background: Boolean = false): Harness {
        val h = harness(alice, background = background)
        h.controller.start()
        runCurrent()
        h.last.line("""{"state":true,"connected":true,"authenticated":$signedIn,"apiKey":false}""")
        runCurrent()
        return h
    }

    @Test
    fun codexSignInStateFollowsTheRuntimesReports() = runTest {
        val h = harness(alice)
        h.controller.start()
        runCurrent()
        assertFalse(h.controller.codex.value.known)
        // Signing in happens on the runtime's sign-in sheet; the runtime reports the result.
        h.last.line("""{"state":true,"connected":true,"authenticated":false,"apiKey":false}""")
        runCurrent()
        assertEquals(PhoneCodexState(known = true, signedIn = false), h.controller.codex.value)
        h.last.line("""{"loginUrl":"https://auth.openai.com/codex/device","code":"ABCD-12345"}""")
        runCurrent()
        assertEquals(PhoneCodexState(known = true, signedIn = false), h.controller.codex.value)
        h.last.line("""{"state":true,"connected":true,"authenticated":true,"apiKey":false}""")
        runCurrent()
        assertEquals(PhoneCodexState(known = true, signedIn = true), h.controller.codex.value)
        assertEquals(listOf("start"), h.last.commands())
    }

    @Test
    fun codexStateIsForgottenWhenTheRuntimeStops() = runTest {
        val h = readyWithCodex(signedIn = true)
        h.controller.stop()
        runCurrent()
        assertEquals(PhoneCodexState(), h.controller.codex.value)
    }

    @Test
    fun anAccountThatLoadsLaterStartsTheRuntimeTheUserLeftEnabled() = runTest {
        // Opening Nuphos from a cold start: the account loads after Nuphos came to the screen.
        val h = harness(null, background = true)
        h.store.enabledFor = alice.key
        h.controller.foregroundChanged(true)
        h.controller.accountChanged()
        runCurrent()
        assertTrue(h.host.launched.isEmpty())
        h.account = alice
        h.controller.accountChanged()
        runCurrent()
        assertEquals(1, h.host.launched.size)
        h.controller.accountChanged()
        runCurrent()
        assertEquals(1, h.host.launched.size)
        h.account = bob
        h.controller.accountChanged()
        runCurrent()
        assertEquals(PhoneRuntimeState.Stopped(StopReason.AccountChanged), h.state)
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun anAccountThatLoadsInTheBackgroundDoesNotStartTheRuntime() = runTest {
        // A widget update or a push brought the process up with no activity, and the account loaded.
        val h = harness(null, visible = false, background = true)
        h.store.enabledFor = alice.key
        h.account = alice
        h.controller.accountChanged()
        runCurrent()
        assertTrue(h.host.launched.isEmpty())
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Off), h.state)

        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun withBackgroundModeAProcessStartedInTheBackgroundDoesNotStartTheRuntime() = runTest {
        // The user enabled it earlier; a widget update or a push now brings the process up with no activity.
        val h = harness(alice, visible = false, background = true)
        h.store.enabledFor = alice.key
        h.controller.networkAvailable()
        advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() * 2)
        runCurrent()
        assertTrue(h.host.launched.isEmpty())
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Off), h.state)

        // Opening Nuphos starts it as usual.
        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(1, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Starting, h.state)
    }

    @Test
    fun aRefusedForegroundServiceStopsTheRuntimeAndOpeningNuphosStartsItAgain() = runTest {
        val h = harness(alice, background = true)
        h.controller.start()
        runCurrent()
        h.controller.foregroundServiceRefused()
        runCurrent()
        assertTrue(h.last.stopped)
        assertEquals(PhoneRuntimeState.Stopped(StopReason.Background), h.state)
        assertEquals(alice.key, h.store.enabledFor)

        // Nothing restarts it from the background.
        h.controller.foregroundChanged(false)
        h.controller.networkAvailable()
        advanceTimeBy(PhoneRuntimeController.RETRY_MS.last() * 2)
        runCurrent()
        assertEquals(1, h.host.launched.size)

        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(2, h.host.launched.size)
    }

    private fun TestScope.downloading(play: FakeDelivery) = Harness(this, true, play).also {
        it.account = alice
        it.host.available = false
        it.controller.foregroundChanged(true)
        it.controller.start()
        play.startResult(41)
    }

    @Test
    fun oneInstallStartsOneRuntimeOnlyAfterTheModuleIsAvailable() = runTest {
        val play = FakeDelivery()
        val h = downloading(play)
        h.controller.start()
        play.event(Session(41, Stage.Downloading, 30, 100))
        runCurrent()
        assertTrue(h.host.launched.isEmpty())
        assertEquals(1, play.starts)
        h.host.available = true
        play.event(Session(41, Stage.Installed))
        play.event(Session(41, Stage.Installed))
        runCurrent()
        assertEquals(1, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Starting, h.state)
        h.last.connected(true)
        runCurrent()
        assertEquals(PhoneRuntimeState.Ready, h.state)
    }

    @Test
    fun reportedInstallWithoutExecutablesCanRetryAfterFilesArrive() = runTest {
        val play = FakeDelivery()
        val h = downloading(play)
        val download = checkNotNull(h.controller.download)
        play.event(Session(41, Stage.Installed))
        runCurrent()
        assertEquals(DownloadStatus.Failed(RuntimeDelivery.Failure.Other), download.status.value)
        assertTrue(h.host.launched.isEmpty())
        h.host.available = true
        download.retry()
        download.retry()
        runCurrent()
        assertNull(download.status.value)
        assertEquals(1, play.starts)
        assertEquals(1, h.host.launched.size)
        assertEquals(PhoneRuntimeState.Starting, h.state)
    }

    @Test
    fun cancelAfterMissingFilesClearsOptInAndIgnoresLateInstallation() = runTest {
        val play = FakeDelivery()
        val h = downloading(play)
        play.event(Session(41, Stage.Installed))
        assertEquals(DownloadStatus.Failed(RuntimeDelivery.Failure.Other), h.controller.download?.status?.value)
        h.controller.stop()
        h.host.available = true
        play.event(Session(41, Stage.Installed))
        h.controller.foregroundChanged(true)
        runCurrent()
        assertNull(h.store.enabledFor)
        assertNull(h.controller.download?.status?.value)
        assertTrue(h.host.launched.isEmpty())
    }

    @Test
    fun changedAccountCannotInheritLateInstall() = runTest {
        val play = FakeDelivery()
        val h = downloading(play)
        h.account = bob
        h.controller.accountChanged()
        h.host.available = true
        play.event(Session(41, Stage.Installed))
        runCurrent()
        assertEquals(listOf(41), play.canceled)
        assertNull(h.store.enabledFor)
        assertTrue(h.host.launched.isEmpty())
    }

    @Test
    fun identityResetDuringDownloadPreventsRestart() = runTest {
        val play = FakeDelivery()
        val h = downloading(play)
        h.controller.identityReset()
        h.host.available = true
        play.event(Session(41, Stage.Installed))
        h.controller.foregroundChanged(true)
        runCurrent()
        assertNull(h.store.enabledFor)
        assertTrue(h.host.launched.isEmpty())
    }

    @Test
    fun installInBackgroundWaitsForForegroundEvenWithAService() = runTest {
        val play = FakeDelivery()
        val h = downloading(play)
        h.controller.foregroundChanged(false)
        h.host.available = true
        play.event(Session(41, Stage.Installed))
        h.controller.networkAvailable()
        runCurrent()
        assertTrue(h.host.launched.isEmpty())
        h.controller.foregroundChanged(true)
        runCurrent()
        assertEquals(1, h.host.launched.size)
    }

    @Test
    fun reopenedAppJoinsPlayInsteadOfStartingAnotherDownload() = runTest {
        val play = FakeDelivery().apply { existing = Session(24, Stage.Downloading, 5, 20) }
        val h = Harness(this, true, play)
        h.account = alice
        h.host.available = false
        h.store.enabledFor = alice.key
        h.controller.foregroundChanged(true)
        h.controller.accountChanged()
        h.controller.networkAvailable()
        runCurrent()
        assertEquals(0, play.starts)
        assertEquals(DownloadStatus.Progress(5, 20), h.controller.download?.status?.value)
        h.controller.stop()
        assertEquals(listOf(24), play.canceled)
    }
}
