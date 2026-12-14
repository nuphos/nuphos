package ai.nuphos.android

import ai.nuphos.android.phone.RuntimeDelivery
import ai.nuphos.android.phone.RuntimeDelivery.Failure
import ai.nuphos.android.phone.RuntimeDelivery.Network
import ai.nuphos.android.phone.RuntimeDelivery.Session
import ai.nuphos.android.phone.RuntimeDelivery.Stage
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.IntentSenderRequest

internal class FakeDelivery : RuntimeDelivery {
    override var supported = true
    var connection = Network.Unmetered
    var existing: Session? = null
    var starts = 0
    val canceled = mutableListOf<Int>()
    lateinit var startResult: (Int) -> Unit
    lateinit var startError: (Failure) -> Unit
    lateinit var event: (Session) -> Unit
    override fun network() = connection
    override fun find(callback: (Session?) -> Unit, failed: (Failure) -> Unit) = callback(existing)
    override fun start(callback: (Int) -> Unit, failed: (Failure) -> Unit) {
        starts++
        startResult = callback
        startError = failed
    }
    override fun observe(id: Int, update: (Session) -> Unit) {
        event = update
        existing?.let(update)
    }
    override fun cancel(id: Int) { canceled += id }
    override fun detach() {}
    var confirmations = 0
    var canConfirm = true
    override fun confirm(id: Int, launcher: ActivityResultLauncher<IntentSenderRequest>): Boolean {
        confirmations++
        return canConfirm
    }
}
