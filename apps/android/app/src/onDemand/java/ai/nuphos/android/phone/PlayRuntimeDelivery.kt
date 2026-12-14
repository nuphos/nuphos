package ai.nuphos.android.phone

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest
import com.google.android.play.core.splitinstall.SplitInstallException
import com.google.android.play.core.splitinstall.SplitInstallManagerFactory
import com.google.android.play.core.splitinstall.SplitInstallRequest
import com.google.android.play.core.splitinstall.SplitInstallSessionState
import com.google.android.play.core.splitinstall.SplitInstallStateUpdatedListener
import com.google.android.play.core.splitinstall.model.SplitInstallErrorCode as ErrorCode
import com.google.android.play.core.splitinstall.model.SplitInstallSessionStatus as Status
import ai.nuphos.android.phone.RuntimeDelivery.Failure
import ai.nuphos.android.phone.RuntimeDelivery.Network
import ai.nuphos.android.phone.RuntimeDelivery.Session
import ai.nuphos.android.phone.RuntimeDelivery.Stage

internal fun runtimeDelivery(context: Context): RuntimeDelivery = PlayRuntimeDelivery(context.applicationContext)

private const val MODULE = "phoneruntime"

private fun failure(code: Int) = when (code) {
    ErrorCode.NETWORK_ERROR -> Failure.Network
    ErrorCode.INSUFFICIENT_STORAGE -> Failure.Storage
    ErrorCode.MODULE_UNAVAILABLE, ErrorCode.API_NOT_AVAILABLE -> Failure.Unsupported
    else -> Failure.Other
}

private fun Exception.reason() = failure((this as? SplitInstallException)?.errorCode ?: 0)

private fun SplitInstallSessionState.snapshot() = Session(
    sessionId(),
    when (status()) {
        Status.PENDING -> Stage.Pending
        Status.REQUIRES_USER_CONFIRMATION -> Stage.Confirm
        Status.DOWNLOADING -> Stage.Downloading
        Status.DOWNLOADED, Status.INSTALLING -> Stage.Installing
        Status.INSTALLED -> Stage.Installed
        Status.CANCELED, Status.CANCELING -> Stage.Canceled
        else -> Stage.Failed
    },
    bytesDownloaded(), totalBytesToDownload(), failure(errorCode()),
)

private class PlayRuntimeDelivery(context: Context) : RuntimeDelivery {
    private val play = SplitInstallManagerFactory.create(context)
    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private var listener: SplitInstallStateUpdatedListener? = null
    private var pending: SplitInstallSessionState? = null
    override val supported = "arm64-v8a" in Build.SUPPORTED_ABIS

    override fun network() = when {
        connectivity.activeNetwork == null -> Network.Offline
        connectivity.isActiveNetworkMetered -> Network.Metered
        else -> Network.Unmetered
    }

    override fun find(callback: (Session?) -> Unit, failed: (Failure) -> Unit) {
        play.sessionStates.addOnSuccessListener { sessions ->
            callback(sessions.firstOrNull { MODULE in it.moduleNames() && !it.hasTerminalStatus() }?.snapshot())
        }.addOnFailureListener { failed(it.reason()) }
    }

    override fun start(callback: (Int) -> Unit, failed: (Failure) -> Unit) {
        play.startInstall(SplitInstallRequest.newBuilder().addModule(MODULE).build())
            .addOnSuccessListener { callback(it) }
            .addOnFailureListener { failed(it.reason()) }
    }

    override fun observe(id: Int, update: (Session) -> Unit) {
        detach()
        // Subscribe before reading the current state. A newer event must win over a delayed snapshot.
        var receivedEvent = false
        lateinit var subscription: SplitInstallStateUpdatedListener
        subscription = SplitInstallStateUpdatedListener { state ->
            if (listener === subscription && state.sessionId() == id && MODULE in state.moduleNames()) {
                receivedEvent = true
                pending = state
                update(state.snapshot())
            }
        }
        listener = subscription
        play.registerListener(subscription)
        play.getSessionState(id).addOnSuccessListener { state ->
            if (listener === subscription && !receivedEvent) {
                pending = state
                update(state.snapshot())
            }
        }.addOnFailureListener {
            if (listener === subscription && !receivedEvent) {
                val stage = if (MODULE in play.installedModules) Stage.Installed else Stage.Failed
                update(Session(id, stage, failure = it.reason()))
            }
        }
    }

    override fun confirm(id: Int, launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean {
        val state = pending?.takeIf { it.sessionId() == id && it.status() == Status.REQUIRES_USER_CONFIRMATION }
            ?: return false
        return try {
            play.startConfirmationDialogForResult(state, launcher)
        } catch (_: android.content.IntentSender.SendIntentException) {
            false
        }
    }

    override fun detach() {
        listener?.let(play::unregisterListener)
        listener = null
        pending = null
    }

    override fun cancel(id: Int) {
        play.cancelInstall(id)
    }
}
