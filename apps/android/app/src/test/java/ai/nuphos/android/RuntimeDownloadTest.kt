package ai.nuphos.android

import ai.nuphos.android.phone.DownloadStatus
import ai.nuphos.android.phone.RuntimeDelivery
import ai.nuphos.android.phone.RuntimeDelivery.Failure
import ai.nuphos.android.phone.RuntimeDelivery.Network
import ai.nuphos.android.phone.RuntimeDelivery.Session
import ai.nuphos.android.phone.RuntimeDelivery.Stage
import ai.nuphos.android.phone.RuntimeDownload
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.ActivityOptionsCompat
import org.junit.Assert.*
import org.junit.Test

class RuntimeDownloadTest {
    private val launcher = object : ActivityResultLauncher<IntentSenderRequest>() {
        override val contract = ActivityResultContracts.StartIntentSenderForResult()
        override fun launch(input: IntentSenderRequest, options: ActivityOptionsCompat?) = error("No Play UI in unit tests")
        override fun unregister() = Unit
    }
    private val play = FakeDelivery()
    private val outcomes = mutableListOf<Boolean>()
    private var installed = false
    private val download = RuntimeDownload(play, { installed }) { outcomes += it }
    private val state get() = download.status.value

    @Test fun reportsOnlyKnownProgressAndWaitsForInstallation() {
        download.begin()
        play.startResult(2)
        play.event(Session(2, Stage.Downloading, 11, 0))
        assertNull((state as DownloadStatus.Progress).fraction)
        play.event(Session(2, Stage.Downloading, 40, 100))
        assertEquals(0.4f, (state as DownloadStatus.Progress).fraction)
        play.event(Session(2, Stage.Installing))
        assertEquals(DownloadStatus.Installing, state)
        assertTrue(outcomes.isEmpty())
        installed = true
        play.event(Session(2, Stage.Installed))
        play.event(Session(2, Stage.Installed))
        assertEquals(listOf(true), outcomes)
    }

    @Test fun reconnectOnMeteredRequiresConsentBeforeDownload() {
        play.connection = Network.Offline
        download.begin()
        assertEquals(DownloadStatus.Waiting, state)
        play.connection = Network.Metered
        download.networkChanged()
        assertEquals(DownloadStatus.Metered, state)
        assertEquals(0, play.starts)
        download.approveMetered()
        download.approveMetered()
        assertEquals(1, play.starts)
    }

    @Test fun retryJoinsExistingAndIgnoresOldEvents() {
        download.begin()
        play.startResult(4)
        val old = play.event
        old(Session(4, Stage.Failed, failure = Failure.Network))
        assertEquals(DownloadStatus.Failed(Failure.Network), state)
        play.existing = Session(9, Stage.Downloading, 5, 15)
        download.retry()
        download.retry()
        old(Session(4, Stage.Installed))
        play.event(Session(4, Stage.Installed))
        assertEquals(DownloadStatus.Progress(5, 15), state)
        assertEquals(1, play.starts)
        assertTrue(outcomes.isEmpty())
    }

    @Test fun doubleRetryAfterStartFailureStartsOnlyOneRequest() {
        download.begin()
        play.startError(Failure.Storage)
        assertEquals(DownloadStatus.Failed(Failure.Storage), state)
        download.retry()
        download.retry()
        assertEquals(2, play.starts)
        installed = true
        play.startResult(0)
        assertEquals(listOf(true), outcomes)
    }

    @Test fun zeroSessionIdWithoutAnAvailableModuleAllowsManualRetry() {
        download.begin()
        play.startResult(0)
        assertEquals(DownloadStatus.Failed(Failure.Other), state)
        assertTrue(outcomes.isEmpty())
        assertEquals(1, play.starts)
        download.retry()
        download.retry()
        assertEquals(2, play.starts)
        installed = true
        play.startResult(0)
        assertEquals(listOf(true), outcomes)
    }

    @Test fun cancellationBeforeSessionIdCancelsLateStart() {
        download.begin()
        download.cancel()
        play.startResult(13)
        assertEquals(listOf(13), play.canceled)
        assertTrue(outcomes.isEmpty())
        assertNull(state)
    }

    @Test fun cancellationOfAttachedSessionDropsCompletion() {
        play.existing = Session(22, Stage.Downloading)
        download.begin()
        download.cancel()
        play.event(Session(22, Stage.Installed))
        assertEquals(0, play.starts)
        assertEquals(listOf(22), play.canceled)
        assertTrue(outcomes.isEmpty())
    }

    @Test fun missingPlayResolutionOffersRetryInsteadOfALoop() {
        play.existing = Session(1, Stage.Confirm, total = 100)
        download.begin()
        assertEquals(DownloadStatus.Confirm(1, 100), state)
        play.canConfirm = false
        download.confirm(1, launcher)
        assertEquals(DownloadStatus.Failed(Failure.Other), state)
        play.event(Session(1, Stage.Confirm))
        assertEquals(DownloadStatus.Failed(Failure.Other), state)
    }

    @Test fun unsupportedDeviceCannotStartOrRetry() {
        play.supported = false
        download.begin()
        download.retry()
        assertEquals(0, play.starts)
        assertEquals(DownloadStatus.Failed(Failure.Unsupported), state)
    }

    @Test fun anInstalledModuleSkipsTheMeteredPrompt() {
        installed = true
        play.connection = Network.Metered
        download.begin()
        assertEquals(0, play.starts)
        assertEquals(listOf(true), outcomes)
    }

    @Test fun playConfirmationIsOnlyShownOnceAndDeclineReturnsToOff() {
        play.existing = Session(3, Stage.Confirm)
        download.begin()
        download.confirm(3, launcher)
        play.event(Session(3, Stage.Confirm))
        download.foregrounded()
        download.confirm(3, launcher)
        assertEquals(1, play.confirmations)
        download.confirmationResult(3, false)
        assertEquals(listOf(3), play.canceled)
        assertEquals(listOf(false), outcomes)
        assertNull(state)
    }

    @Test fun repeatedConfirmationAfterApprovalLeavesManualRecovery() {
        play.existing = Session(6, Stage.Confirm)
        download.begin()
        download.confirm(6, launcher)
        download.confirmationResult(6, true)
        play.event(Session(6, Stage.Confirm))
        assertEquals(DownloadStatus.Failed(Failure.Other), state)
        assertEquals(1, play.confirmations)
        assertTrue(outcomes.isEmpty())
    }

    @Test fun foregroundRefreshDoesNotDuplicateAnUnacknowledgedRequest() {
        download.begin()
        download.foregrounded()
        download.begin()
        assertEquals(1, play.starts)
        play.startResult(4)
        play.existing = Session(4, Stage.Downloading, 10, 90)
        download.foregrounded()
        assertEquals(DownloadStatus.Progress(10, 90), state)
        installed = true
        download.foregrounded()
        assertEquals(1, play.starts)
        assertEquals(listOf(true), outcomes)
    }

    @Test fun declineMeteredDoesNotStartOnNextNetworkChange() {
        play.connection = Network.Metered
        download.begin()
        download.cancel()
        play.connection = Network.Unmetered
        download.networkChanged()
        assertEquals(0, play.starts)
        assertNull(state)
    }

    @Test fun successfulDialogCanReturnBeforePlayRefreshesItsSnapshot() {
        play.existing = Session(15, Stage.Confirm, total = 700)
        download.begin()
        download.confirm(15, launcher)
        download.confirmationResult(15, true)
        download.foregrounded()
        assertEquals(DownloadStatus.Checking, state)
        play.event(Session(15, Stage.Downloading, 7, 700))
        assertEquals(DownloadStatus.Progress(7, 700), state)
        assertEquals(1, play.confirmations)
        assertEquals(0, play.starts)
    }

    @Test fun declineWinsEvenIfInstallEventArrivesBeforeDialogResult() {
        play.existing = Session(17, Stage.Confirm)
        download.begin()
        download.confirm(17, launcher)
        installed = true
        play.event(Session(17, Stage.Installed))
        assertTrue(outcomes.isEmpty())
        download.confirmationResult(17, false)
        assertEquals(listOf(false), outcomes)
        assertNull(state)
    }

    @Test fun approvalRechecksInstallationWhenForegroundEventArrivedFirst() {
        play.existing = Session(18, Stage.Confirm)
        download.begin()
        download.confirm(18, launcher)
        installed = true
        download.foregrounded()
        assertTrue(outcomes.isEmpty())
        download.confirmationResult(18, true)
        assertEquals(listOf(true), outcomes)
        assertNull(state)
    }

    @Test fun retryAfterDialogFailureRejoinsSessionAndRejectsLateResults() {
        play.existing = Session(20, Stage.Confirm)
        download.begin()
        play.canConfirm = false
        download.confirm(20, launcher)
        val old = play.event
        play.canConfirm = true
        download.retry()
        download.retry()
        old(Session(20, Stage.Installed))
        assertEquals(DownloadStatus.Confirm(20, 0), state)
        download.confirm(20, launcher)
        download.cancel()
        installed = true
        download.confirmationResult(20, true)
        assertTrue(outcomes.isEmpty())
        assertEquals(listOf(20), play.canceled)
        assertEquals(0, play.starts)
        assertNull(state)
    }

    @Test fun cancelAfterFailedPlayDialogCancelsThePendingSession() {
        play.existing = Session(9, Stage.Confirm)
        play.canConfirm = false
        download.begin()
        download.confirm(9, launcher)
        download.cancel()
        assertEquals(listOf(9), play.canceled)
    }
}
