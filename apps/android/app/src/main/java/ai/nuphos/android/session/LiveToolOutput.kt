package ai.nuphos.android.session

import ai.nuphos.android.data.JsonValue

/**
 * What the commands still running have printed, from the run's `tool-output-delta` frames, as Desktop's
 * `liveToolOutput` keeps it. Never stored: a command's text goes once it finishes or exits.
 */
internal data class LiveToolOutput(private val tools: Map<String, Streams> = emptyMap()) {
    internal data class Streams(val stdout: String = "", val stderr: String = "")

    fun text(toolCallId: String): String =
        tools[toolCallId]?.let { listOf(it.stdout, it.stderr).filter(String::isNotEmpty).joinToString("\n") }.orEmpty()

    /** Adds one frame's text. A replay's placeholder for text the server no longer holds names no command, and adds nothing. */
    fun receive(frame: JsonValue): LiveToolOutput {
        val id = frame["toolCallId"]?.stringValue.orEmpty()
        val delta = frame["delta"]?.stringValue.orEmpty()
        if (id.isEmpty() || delta.isEmpty()) return this
        val replace = frame["replace"]?.boolValue == true
        // Never half a character: the rest of one cut through goes too.
        fun next(held: String) = ((if (replace) "" else held) + delta).takeLast(MAX_CHARS)
            .let { if (it.firstOrNull()?.isLowSurrogate() == true) it.drop(1) else it }
        val held = tools[id] ?: Streams()
        val streams = when (frame["stream"]?.stringValue) {
            "stdout" -> held.copy(stdout = next(held.stdout))
            "stderr" -> held.copy(stderr = next(held.stderr))
            else -> return this
        }
        return LiveToolOutput(tools + (id to streams))
    }

    fun finish(toolCallId: String) = LiveToolOutput(tools - toolCallId)

    /** Drops the commands a runtime reading says are over. */
    fun prune(snapshot: JsonValue): LiveToolOutput {
        if (tools.isEmpty()) return this
        val terminals = snapshot["tools"]?.arrayValue.orEmpty().mapNotNull { tool ->
            tool["id"]?.stringValue?.let { it to tool["terminal"]?.get("status")?.stringValue }
        }
        if (snapshot["state"]?.stringValue == "idle" && terminals.none { it.second == "running" }) return LiveToolOutput()
        return LiveToolOutput(tools - terminals.filter { it.second == "exited" }.map { it.first }.toSet())
    }

    private companion object {
        const val MAX_CHARS = 100_000
    }
}
