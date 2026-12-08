package ai.nuphos.android.model

import ai.nuphos.android.data.JsonValue

/**
 * What `render_artifact`, `render_chart` and a Bot's `update_self` made, shown as a card in the chat
 * as on the desktop. A call that errored or whose payload does not parse stays a tool row.
 */
sealed class ToolCard {
    abstract val id: String

    data class Artifact(override val id: String, val title: String, val kind: String, val content: String) : ToolCard()

    data class Chart(
        override val id: String,
        val type: String,
        val title: String,
        val description: String?,
        val xKey: String,
        val series: List<Pair<String, String>>,
        val rows: List<Map<String, JsonValue>>,
    ) : ToolCard() {
        /** The scale always holds zero, so bars grow up for gains and down for losses. */
        val bounds: ClosedFloatingPointRange<Double>
            get() {
                val values = rows.flatMap { row -> series.mapNotNull { (key, _) -> row[key]?.numberValue } }
                val low = minOf(0.0, values.minOrNull() ?: 0.0)
                val high = maxOf(0.0, values.maxOrNull() ?: 0.0)
                return if (high > low) low..high else low..low + 1
            }
    }

    /** What a Bot changed about itself in one call, field by field. */
    data class SettingsChange(override val id: String, val changes: List<Change>) : ToolCard() {
        data class Change(val field: String, val from: String, val to: String)
    }

    companion object {
        private val UPDATE_SELF = Regex("(^|__|: )update_self$")
        private val FIELDS = listOf("name", "avatar", "instructions")

        /** The result arrives as an object, as JSON text, or as MCP text content. */
        private fun result(output: JsonValue?): JsonValue? = when (output) {
            is JsonValue.Str -> JsonValue.parse(output.value)?.let(::result)
            is JsonValue.Arr -> output.value.firstOrNull { it["type"]?.stringValue == "text" }?.get("text")?.stringValue
                ?.let { JsonValue.parse(it) }?.let(::result)
            else -> output
        }

        private fun settingsChange(part: ChatPart.Tool): SettingsChange? {
            if (!UPDATE_SELF.containsMatchIn(part.toolName) || part.state != ChatPart.Tool.State.OutputAvailable) return null
            val changes = result(part.output)?.get("changes")?.objectValue ?: return null
            val list = FIELDS.mapNotNull { field ->
                val entry = changes[field] ?: return@mapNotNull null
                val from = entry["from"]?.stringValue ?: return@mapNotNull null
                val to = entry["to"]?.stringValue ?: return@mapNotNull null
                SettingsChange.Change(field, from, to)
            }
            return list.takeIf { it.isNotEmpty() }?.let { SettingsChange(part.toolCallId, it) }
        }

        fun from(part: ChatPart.Tool): ToolCard? {
            if (part.state == ChatPart.Tool.State.OutputError) return null
            settingsChange(part)?.let { return it }
            return when (part.toolName) {
                "render_artifact" -> {
                    val input = part.input ?: return null
                    Artifact(part.toolCallId, input["title"]?.stringValue ?: return null,
                        input["kind"]?.stringValue ?: return null, input["content"]?.stringValue ?: return null)
                }
                "render_chart" -> {
                    // The tool echoes its validated input, so a chart draws before its result lands.
                    val payload = listOfNotNull(part.output, part.input).firstOrNull { it["xKey"]?.stringValue != null } ?: return null
                    val series = payload["series"]?.arrayValue.orEmpty().mapNotNull { entry ->
                        entry["key"]?.stringValue?.let { key -> key to (entry["label"]?.stringValue ?: key) }
                    }
                    val rows = payload["data"]?.arrayValue.orEmpty().mapNotNull { it.objectValue }
                    if (series.isEmpty() || rows.isEmpty()) return null
                    Chart(part.toolCallId, payload["type"]?.stringValue ?: return null, payload["title"]?.stringValue ?: return null,
                        payload["description"]?.stringValue, payload["xKey"]?.stringValue ?: return null, series, rows)
                }
                else -> null
            }
        }
    }
}
