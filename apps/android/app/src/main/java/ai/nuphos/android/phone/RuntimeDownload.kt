package ai.nuphos.android.phone

import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/** An install session belongs to Play, and can outlive the screen or app process. */
interface RuntimeDelivery {
    val supported: Boolean
    fun network(): Network
    fun find(callback: (Session?) -> Unit, failed: (Failure) -> Unit)
    fun start(callback: (Int) -> Unit, failed: (Failure) -> Unit)
    fun observe(id: Int, update: (Session) -> Unit)
    fun detach()
    fun cancel(id: Int)
    fun confirm(id: Int, launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean

    enum class Network { Offline, Metered, Unmetered }
    enum class Failure { Network, Storage, Unsupported, Other }
    enum class Stage { Pending, Confirm, Downloading, Installing, Installed, Canceled, Failed }
    data class Session(
        val id: Int,
        val stage: Stage,
        val received: Long = 0,
        val total: Long = 0,
        val failure: Failure = Failure.Other,
    )
}

sealed interface DownloadStatus {
    data object Checking : DownloadStatus
    data object Waiting : DownloadStatus
    data object Metered : DownloadStatus
    data class Confirm(val id: Int, val total: Long) : DownloadStatus
    data class Progress(val received: Long, val total: Long) : DownloadStatus {
        val fraction: Float? get() = if (total > 0) (received.toFloat() / total).coerceIn(0f, 1f) else null
    }
    data object Installing : DownloadStatus
    data class Failed(val reason: RuntimeDelivery.Failure) : DownloadStatus
}

/** Called on the main thread. A generation invalidates late results even before Play returns a session id. */
class RuntimeDownload(
    private val delivery: RuntimeDelivery,
    private val installed: () -> Boolean,
    private val finished: (Boolean) -> Unit,
) {
    private val current = MutableStateFlow<DownloadStatus?>(null)
    val status: StateFlow<DownloadStatus?> = current
    private var generation = 0
    private var session: Int? = null
    private enum class Confirmation { None, Waiting, Accepted }
    private var confirmation = Confirmation.None
    private var meteredApproved = false

    fun begin() {
        if (current.value != null) return
        if (!delivery.supported) return fail(RuntimeDelivery.Failure.Unsupported)
        checkSessions()
    }

    fun retry() {
        val failure = current.value as? DownloadStatus.Failed ?: return
        if (failure.reason != RuntimeDelivery.Failure.Unsupported) checkSessions()
    }

    fun networkChanged() {
        when (current.value) {
            DownloadStatus.Waiting -> checkSessions()
            DownloadStatus.Metered -> if (delivery.network() != RuntimeDelivery.Network.Metered) checkSessions()
            else -> Unit
        }
    }

    /** Re-read an existing download after backgrounding, without issuing a second start. */
    fun foregrounded() {
        if (current.value == null || current.value is DownloadStatus.Failed || confirmation == Confirmation.Waiting) return
        val id = session
        when {
            installed() -> complete(true)
            id != null -> {
                generation++
                observe(id)
            }
            else -> networkChanged()
        }
    }

    fun approveMetered() {
        if (current.value != DownloadStatus.Metered) return
        meteredApproved = true
        checkSessions()
    }

    private fun checkSessions() {
        if (installed()) return complete(true)
        val ticket = ++generation
        current.value = DownloadStatus.Checking
        delivery.find({ existing ->
            if (ticket != generation) return@find
            when {
                installed() -> complete(true)
                existing != null -> observe(existing.id)
                else -> request(ticket)
            }
        }, { if (ticket == generation) fail(it) })
    }

    private fun request(ticket: Int) {
        session = null
        when (delivery.network()) {
            RuntimeDelivery.Network.Offline -> { current.value = DownloadStatus.Waiting; return }
            RuntimeDelivery.Network.Metered -> if (!meteredApproved) { current.value = DownloadStatus.Metered; return }
            RuntimeDelivery.Network.Unmetered -> Unit
        }
        delivery.start({ id ->
            if (ticket != generation) {
                if (id > 0 && session != id) delivery.cancel(id)
            } else if (id == 0) checkInstalled() else observe(id)
        }, { if (ticket == generation) fail(it) })
    }

    private fun observe(id: Int) {
        session = id
        val ticket = generation
        // Play can still report the old confirmation on the first read after returning from its sheet.
        var firstReadAfterApproval = confirmation == Confirmation.Accepted
        delivery.observe(id) update@{ event ->
            if (ticket != generation || event.id != id || confirmation == Confirmation.Waiting) return@update
            val stale = firstReadAfterApproval && event.stage == RuntimeDelivery.Stage.Confirm
            firstReadAfterApproval = false
            if (stale) return@update
            when (event.stage) {
                RuntimeDelivery.Stage.Pending -> current.value = DownloadStatus.Checking
                RuntimeDelivery.Stage.Confirm -> if (confirmation == Confirmation.Accepted) {
                    confirmationFailed()
                } else {
                    current.value = DownloadStatus.Confirm(id, event.total)
                }
                RuntimeDelivery.Stage.Downloading -> current.value = DownloadStatus.Progress(event.received.coerceAtLeast(0), event.total)
                RuntimeDelivery.Stage.Installing -> current.value = DownloadStatus.Installing
                RuntimeDelivery.Stage.Failed -> fail(event.failure)
                RuntimeDelivery.Stage.Canceled -> complete(false)
                RuntimeDelivery.Stage.Installed -> checkInstalled()
            }
        }
    }

    /** Only a tap can open Play. Repeated state broadcasts never launch the sheet. */
    fun confirm(id: Int, launcher: ActivityResultLauncher<IntentSenderRequest>) {
        if (id != (current.value as? DownloadStatus.Confirm)?.id || confirmation != Confirmation.None) return
        confirmation = Confirmation.Waiting
        current.value = DownloadStatus.Checking
        if (!delivery.confirm(id, launcher)) confirmationFailed()
    }

    fun confirmationResult(id: Int, accepted: Boolean) {
        if (session != id || confirmation != Confirmation.Waiting) return
        if (!accepted) {
            cancel()
            finished(false)
            return
        }
        confirmation = Confirmation.Accepted
        // Reconcile changes that arrived while the user was deciding, even if onStart ran first.
        foregrounded()
    }

    private fun confirmationFailed() {
        // The Play session is still pending. Keep its id so Cancel reaches it, even if the sheet failed.
        generation++
        delivery.detach()
        confirmation = Confirmation.None
        current.value = DownloadStatus.Failed(RuntimeDelivery.Failure.Other)
    }

    fun cancel() {
        val id = session
        clear()
        if (id != null) delivery.cancel(id)
    }

    private fun fail(reason: RuntimeDelivery.Failure) {
        clear()
        current.value = DownloadStatus.Failed(reason)
    }

    private fun checkInstalled() {
        // A completed Play session does not guarantee that Android exposed the executables.
        if (installed()) complete(true) else fail(RuntimeDelivery.Failure.Other)
    }

    private fun complete(success: Boolean) {
        clear()
        finished(success)
    }

    private fun clear() {
        generation++
        delivery.detach()
        session = null
        meteredApproved = false
        confirmation = Confirmation.None
        current.value = null
    }
}
