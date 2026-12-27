package ai.nuphos.android.model

import ai.nuphos.android.R
import ai.nuphos.android.data.Instants
import java.time.Instant
import java.time.ZoneId
import java.time.chrono.IsoChronology
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.time.format.FormatStyle
import java.util.Locale
import kotlinx.serialization.Serializable

/** An AI tool connected to the account over MCP, as `GET /auth/mcp-connections` lists it. */
@Serializable
data class ConnectedTool(
    val id: String,
    /** The name the tool gave itself. */
    val name: String? = null,
    /** Where it signs in from; null when unknown or [local]. */
    val host: String? = null,
    /** It runs on a computer. */
    val local: Boolean = false,
    /** Null when it connected before the date was recorded. */
    val connectedAt: String? = null,
    val lastUsedAt: String,
)

@Serializable
data class ConnectedToolsEnvelope(val connections: List<ConnectedTool>)

/** How a connected tool is labelled. Matches Desktop's connectedToolsPresentation.ts. */
object ConnectedTools {
    data class Row(
        val id: String,
        val name: String,
        val place: String?,
        /** Null when the date is not known. */
        val connected: String?,
        val lastUsed: String,
    )

    /**
     * Most recently used first. A tool names itself and may be listed more than once, so rows that
     * would read the same say more: the time next to the same connected day, then the exact time
     * each was last used.
     */
    fun rows(
        tools: List<ConnectedTool>,
        now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault(),
    ): List<Row> {
        val dates = Dates(now, zone, locale)
        val sorted = tools.sortedByDescending { Instants.parse(it.lastUsedAt) ?: Instant.MIN }
        val days = sorted.map { name(it) to it.connectedAt?.let { at -> dates.day(at) } }
        val rows = sorted.mapIndexed { index, tool ->
            val sameDay = days.count { it == days[index] } > 1
            Row(
                id = tool.id,
                name = name(tool),
                place = if (tool.local) Words(R.string.profile_tools_on_a_computer) else tool.host?.ifBlank { null },
                connected = tool.connectedAt?.let { if (sameDay) dates.dayAndTime(it) else dates.day(it) },
                lastUsed = Instants.parse(tool.lastUsedAt)?.let { ago(it, now) } ?: tool.lastUsedAt,
            )
        }
        return rows.mapIndexed { index, row ->
            if (rows.count { it.copy(id = row.id) == row } > 1) row.copy(lastUsed = dates.dayAndTime(sorted[index].lastUsedAt)) else row
        }
    }

    fun connected(row: Row): String =
        row.connected?.let { Words(R.string.profile_tools_connected, it) } ?: Words(R.string.profile_tools_connected_unknown)

    fun lastUsed(row: Row): String = Words(R.string.profile_tools_last_used, row.lastUsed)

    /** What disconnecting the tool does. */
    fun disconnectMessage(row: Row): String {
        val effect = if (row.connected != null) Words(R.string.profile_tools_disconnect_body, row.connected, row.lastUsed)
            else Words(R.string.profile_tools_disconnect_body_no_date, row.lastUsed)
        return effect + "\n\n" + Words(R.string.profile_tools_disconnect_body_kept)
    }

    /** "3 hrs ago", or "just now" in the last minute. */
    private fun ago(at: Instant, now: Instant): String =
        if (now.epochSecond - at.epochSecond < 60) Words(R.string.profile_tools_just_now)
        else Words(R.string.profile_tools_ago, HistoryTime.format(at, now))

    private fun name(tool: ConnectedTool) = tool.name?.trim()?.ifEmpty { null } ?: Words(R.string.profile_tools_unnamed)

    /** The locale's own dates; an unreadable one is shown as it came. */
    private class Dates(now: Instant, private val zone: ZoneId, private val locale: Locale) {
        private val year = now.atZone(zone).year

        /** The year only when it is not this one. */
        fun day(raw: String): String {
            val date = Instants.parse(raw)?.atZone(zone) ?: return raw
            val full = DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.MEDIUM, null, IsoChronology.INSTANCE, locale)
            val pattern = if (date.year == year) full.replace(Regex("^y+[^Md]*|[^Md]*y+[^Md]*$"), "") else full
            return DateTimeFormatter.ofPattern(pattern, locale).format(date)
        }

        fun dayAndTime(raw: String): String {
            val date = Instants.parse(raw)?.atZone(zone) ?: return raw
            val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(date)
            return day(raw) + (if (locale.language in setOf("zh", "ja", "ko")) " " else ", ") + time
        }
    }
}
