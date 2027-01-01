package ai.nuphos.android.data

import kotlinx.serialization.json.*

/** How the conversation's computer stands right now, as its chat tells it. */
sealed interface ComputerPresence {
    data object Online : ComputerPresence
    data object Offline : ComputerPresence
    /** The computer is connected, but the agent is not available on it. */
    data class Unavailable(val reason: String) : ComputerPresence
    /** A paused Box: sending a message resumes it. */
    data class Paused(val label: String) : ComputerPresence
    /** A Box that is still coming up: it goes online by itself. */
    data class Starting(val label: String) : ComputerPresence

    companion object {
        /** Only the device list says an offline Box is paused or starting. A runtime with no computer is online. */
        fun of(host: RuntimeHost?, devices: List<RuntimeDevice>): ComputerPresence {
            if (host?.online != false) return Online
            host.unavailableReason?.let { return Unavailable(it) }
            val device = devices.firstOrNull { it.id == host.deviceId }
            return when (device?.box?.state) {
                "paused" -> Paused(device.label)
                "creating", "connecting" -> Starting(device.label)
                else -> Offline
            }
        }

        /**
         * The workspace's Box that brings its runtime by itself, while it has no runtime yet: one coming
         * up, or one whose host is up but whose runtime is not listed yet, as a host goes online before
         * its runtime is listed (#4839). A running Box whose host is down is not on its way.
         */
        fun starting(devices: List<RuntimeDevice>): Starting? = devices.firstOrNull {
            it.box?.state in listOf("creating", "connecting") || (it.box?.state == "running" && it.online)
        }?.let { Starting(it.label) }
    }
}

data class RuntimeHost(
    val deviceId: String?,
    val deviceLabel: String?,
    val online: Boolean?,
    val agentLabel: String? = null,
    val instanceId: String? = null,
    val box: Boolean = false,
    /** Why its agent cannot run, as the computer or Nuphos says it. */
    val probeError: String? = null,
    /** Claude Code or Codex signed in with an API key rather than an account. */
    val apiKey: Boolean = false,
    /** The host of the custom endpoint it runs on, instead of an account. */
    val customProvider: String? = null,
) {
    /** Set when the computer is connected but the agent is not available on it, so it is not offline. */
    val unavailableReason: String? get() = probeError?.takeIf { online == false }
}
/** `box`: present only for a Box. */
data class RuntimeDevice(val id: String, val label: String, val online: Boolean, val box: Box?,
    val metricsStatus: String, val cpuPercent: Double?, val memory: Capacity?, val disk: Capacity?, val access: String? = null, val desktopRuntimeId: String? = null,
    /** Whether the viewer may delete it; from its access when the backend is older. */
    val canDelete: Boolean = access == "owner",
    /** The agents whose custom endpoint it lets a phone set; none on an older computer. */
    val customProviders: Set<String> = emptySet(),
    /** Its owner turned on adding a Custom ACP runtime from elsewhere. */
    val customAgentRemote: Boolean = false,
    /** Node's `process.platform` of the computer, such as `win32`. */
    val platform: String? = null) {
    /** Connected, and running when it is a Box: what Desktop calls `boxState(device) == "running"`. */
    val running get() = online && (box == null || box.state == "running")
    val canAddRuntime get() = running
    /** `state`: what instabox says of its machine, such as `paused`. */
    data class Box(val state: String?)
    data class Capacity(val used: Double, val total: Double) {
        val percent get() = (used / total * 100).toInt().coerceIn(0, 100)
    }
}

/** Only display fields are retained. No host address, account or Box credentials. */
fun decodeRuntimeDevices(value: JsonObject): List<RuntimeDevice> {
    val devices = value["devices"] as? JsonArray ?: throw NuphosApi.Failure.InvalidResponse
    return devices.map { entry ->
        val obj = entry as? JsonObject ?: throw NuphosApi.Failure.InvalidResponse
        fun text(key: String) = (obj[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val id = text("deviceId")?.takeIf { it.isNotBlank() && it.length <= 200 } ?: throw NuphosApi.Failure.InvalidResponse
        val online = (obj["online"] as? JsonPrimitive)?.booleanOrNull == true
        val status = text("metricsStatus") ?: "unavailable"
        val metrics = (obj["metrics"] as? JsonObject)?.takeIf { online && status == "live" }
        fun capacity(key: String): RuntimeDevice.Capacity? {
            val capacity = metrics?.get(key) as? JsonObject ?: return null
            val used = (capacity["used"] as? JsonPrimitive)?.doubleOrNull ?: return null
            val total = (capacity["total"] as? JsonPrimitive)?.doubleOrNull ?: return null
            return if (used.isFinite() && total.isFinite() && used >= 0 && total > 0 && used <= total)
                RuntimeDevice.Capacity(used, total) else null
        }
        val box = (obj["box"] as? JsonObject)?.let { RuntimeDevice.Box((it["state"] as? JsonPrimitive)?.takeIf { state -> state.isString }?.content) }
        RuntimeDevice(id, text("label") ?: "Computer", online, box, status,
            (metrics?.get("cpuPercent") as? JsonPrimitive)?.doubleOrNull?.takeIf { it.isFinite() && it in 0.0..100.0 },
            capacity("memory"), capacity("disk"), text("access"),
            text("desktopRuntimeId")?.takeIf { it.isNotBlank() },
            (obj["canDelete"] as? JsonPrimitive)?.booleanOrNull ?: (text("access") == "owner"),
            (obj["customProviders"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty().toSet(),
            (obj["customAgentRemote"] as? JsonPrimitive)?.booleanOrNull == true,
            text("platform"))
    }.also { if (it.map(RuntimeDevice::id).distinct().size != it.size) throw NuphosApi.Failure.InvalidResponse }
}
