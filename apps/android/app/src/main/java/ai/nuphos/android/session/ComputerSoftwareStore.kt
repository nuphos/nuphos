package ai.nuphos.android.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.ComputerUpdate
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.RuntimeDevice
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope

/** A computer's software is read, and updated, through any one runtime on it: each reports the same host. */
data class SoftwareTarget(val deviceId: String, val runtimeId: String)

/** One target per listed computer that has a runtime, as iOS's Runtimes page picks them. */
fun softwareTargets(runtimes: List<AgentRuntime>, devices: List<RuntimeDevice>): List<SoftwareTarget> = devices.mapNotNull { device ->
    runtimes.firstOrNull { it.local?.deviceId == device.id }?.let { SoftwareTarget(device.id, it.id) }
}

/**
 * The software on each listed computer and the restarts asked here, for the Runtimes page and its
 * sheet. The page reads it again while an update runs, whether the sheet is open or not (#7115).
 */
class ComputerSoftwareStore(
    private val sourceCurrent: () -> Boolean,
    private val readStatus: suspend (runtimeId: String) -> ComputerUpdate.Update?,
    private val requestUpdate: suspend (runtimeId: String, target: String) -> Unit,
    private val expired: () -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** By device id. */
    var updates by mutableStateOf<Map<String, ComputerUpdate.Update>>(emptyMap()); private set
    /** The computers Nuphos restarts on for an Update asked here, by device id. */
    var restarts by mutableStateOf<Map<String, ComputerUpdate.Restart>>(emptyMap()); private set

    /** Reads every target at once. A failed or cancelled read, or a computer away, keeps what was last read. */
    suspend fun load(targets: List<SoftwareTarget>) {
        val reads = coroutineScope { targets.map { target -> async { target.deviceId to read(target.runtimeId) } }.awaitAll() }
        if (!sourceCurrent()) return
        val fresh = reads.mapNotNull { (deviceId, update) -> update?.let { deviceId to it } }
        if (fresh.isNotEmpty()) updates = updates + fresh
    }

    private suspend fun read(runtimeId: String): ComputerUpdate.Update? = try {
        readStatus(runtimeId)
    } catch (e: Exception) {
        if (e is CancellationException) throw e
        if (e is NuphosApi.Failure.Unauthorized && sourceCurrent()) expired()
        null
    }

    /** Lets go of the restarts that came back on their version or gave up. True when one did, so the page reads its runtimes again. */
    fun settle(): Boolean {
        val underway = ComputerUpdate.restarting(restarts, updates, now())
        val ended = underway.size < restarts.size
        if (ended) restarts = underway
        return ended
    }

    /** Asks for [row] on [target]'s computer; a refusal is thrown to the caller as it came. */
    suspend fun update(target: SoftwareTarget, row: String) {
        val latest = updates[target.deviceId]?.let(ComputerUpdate::rows)?.firstOrNull { it.id == row }?.latest
        try {
            requestUpdate(target.runtimeId, row)
        } catch (_: NuphosApi.Failure.Unauthorized) {
            if (sourceCurrent()) expired()
            throw CancellationException()
        }
        if (!sourceCurrent()) return
        if (row == ComputerUpdate.RUNTIME && latest != null) restarts = restarts + (target.deviceId to ComputerUpdate.Restart(latest, now()))
        // The host notes a CLI's update before the backend answers, so this read already shows it.
        load(listOf(target))
    }
}
