package ai.nuphos.android.data

import kotlinx.serialization.json.*

/**
 * What a computer's software is and what Update brings, from any of its runtimes' status
 * (`GET .../agent-runtimes/:id/status`): the Nuphos runtime and each agent CLI its host runs,
 * installed and latest. Update (`POST .../update`) installs one of them by `target`. As iOS's
 * `ComputerUpdate`; plain Kotlin, so the tests check it without a device.
 */
object ComputerUpdate {
    /** `runtimeUpdate`: only a computer whose host reports, while it is online, has one. */
    data class Update(
        val currentVersion: String?,
        val latestVersion: String? = null,
        /** Absent from older backends. */
        val agents: List<Agent> = emptyList(),
        /** What one Update can name. Absent from older backends, so nothing is offered there. */
        val targets: List<String>? = null,
    )
    data class Agent(
        val provider: String,
        val currentVersion: String?,
        val latestVersion: String? = null,
        /** Its own update is installing it and restarting it in the host. */
        val updating: Boolean = false,
        /** Why its last own update failed, until the next one. */
        val error: String? = null,
    )

    /** One line of the sheet: the Nuphos runtime ([RUNTIME]) or an agent CLI by its provider. The id is also the `target` that updates it alone. */
    data class Row(val id: String, val current: String?, val latest: String?, val updating: Boolean = false, val error: String? = null) {
        val newer get() = newer(latest, current)
    }

    /** Nuphos restarting on a computer into [version], from an Update asked here at [since] (epoch milliseconds). */
    data class Restart(val version: String, val since: Long)

    const val RUNTIME = "runtime"
    /** How long the app waits for Nuphos to come back on its new version before offering Update again. */
    const val RESTART_LIMIT_MS = 5 * 60 * 1000L

    /** Grok updates itself, so it never gets a row. */
    fun rows(update: Update): List<Row> =
        listOf(Row(RUNTIME, update.currentVersion, update.latestVersion)) +
            update.agents.filter { it.provider != "grok" }.map { Row(it.provider, it.currentVersion, it.latestVersion, it.updating, it.error) }

    /** Anything to update, for the header's chip. */
    fun outdated(update: Update): Boolean = rows(update).any { it.newer }

    /** The row whose own update is running; one update runs at a time. */
    fun updating(update: Update?): Row? = update?.let { rows(it).firstOrNull(Row::updating) }

    /** What the page polls for: the CLI updating on each listed computer. A computer that left the list keeps its last read, which must not keep the poll going. */
    fun updating(updates: Map<String, Update>, deviceIds: List<String>): List<String> =
        deviceIds.mapNotNull { id -> updating(updates[id])?.let { "$id:${it.id}" } }

    /** Whether [target] can be updated on its own. */
    fun individually(update: Update?, target: String): Boolean = update?.targets?.contains(target) == true

    /**
     * The restarts still underway: not back on their version yet, for at most [RESTART_LIMIT_MS], after
     * which one that has not come back will not on its own and Update is offered again.
     */
    fun restarting(restarts: Map<String, Restart>, updates: Map<String, Update>, now: Long): Map<String, Restart> =
        restarts.filter { (id, restart) -> updates[id]?.currentVersion != restart.version && now - restart.since < RESTART_LIMIT_MS }

    /** The backend's `newerRuntimeVersion`: only two stable versions compare. */
    fun newer(candidate: String?, current: String?): Boolean {
        val a = stable(candidate) ?: return false
        val b = stable(current) ?: return false
        for (i in 0 until 3) if (a[i] != b[i]) return a[i] > b[i]
        return false
    }

    private fun stable(version: String?): List<Long>? =
        version?.takeIf { it.matches(Regex("""\d+\.\d+\.\d+""")) }?.split('.')?.map { it.toLongOrNull() ?: return null }

    /** `runtimeUpdate` from a status body, or null when the computer reports none. Only display fields are kept. */
    fun decode(status: JsonObject): Update? {
        val obj = status["runtimeUpdate"] as? JsonObject ?: return null
        fun JsonObject.text(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val agents = (obj["agents"] as? JsonArray)?.mapNotNull { item ->
            val agent = item as? JsonObject ?: return@mapNotNull null
            val provider = agent.text("provider")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            Agent(provider, agent.text("currentVersion"), agent.text("latestVersion"),
                (agent["updating"] as? JsonPrimitive)?.booleanOrNull == true, agent.text("error"))
        }.orEmpty()
        val targets = (obj["targets"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
        return Update(obj.text("currentVersion"), obj.text("latestVersion"), agents, targets)
    }
}
