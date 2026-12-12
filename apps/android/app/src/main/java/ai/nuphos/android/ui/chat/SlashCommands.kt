package ai.nuphos.android.ui.chat

import ai.nuphos.android.data.JsonValue
import androidx.compose.ui.text.input.TextFieldValue

/** One of the agent's own slash commands, as its runtime lists them (ACP `available_commands_update`). */
data class AgentCommand(val name: String, val description: String, val hint: String? = null)

/**
 * The composer's `/` menu, as Desktop's (composerSlashCommands.ts): typing `/` at the start of the message or
 * after a space lists the agent's commands, and picking one writes `/name ` in place of what was typed.
 * Nothing runs on a pick; the agent reads the command when the message is sent.
 */
object SlashCommands {
    // `\z`, not `$`: on the JVM `$` also matches before a final line break, which must end the word.
    private val token = Regex("""(^|\s)/([^\s/]{0,64})\z""")
    private val wordBreak = Regex("""[:\-_./]+""")
    // The commands each runtime listed last, so a new conversation on it offers them before its own list arrives.
    private val remembered = mutableMapOf<String, List<AgentCommand>>()

    /** The commands a runtime snapshot lists; null when it lists none, so the last list stands in. */
    fun listed(snapshot: JsonValue?): List<AgentCommand>? {
        val rows = snapshot?.get("commands")?.arrayValue ?: return null
        return rows.mapNotNull { row ->
            val name = row["name"]?.stringValue?.trim()?.removePrefix("/")?.takeIf { it.isNotEmpty() && it.none(Char::isWhitespace) }
            name?.let { AgentCommand(it, row["description"]?.stringValue.orEmpty(), row["hint"]?.stringValue?.takeIf(String::isNotBlank)) }
        }.distinctBy { it.name }
    }

    /** What the composer offers: the snapshot's list, remembered for its runtime, or that runtime's last list. */
    @Synchronized
    fun offered(snapshot: JsonValue?, runtimeId: String?): List<AgentCommand> {
        val listed = listed(snapshot)
        if (runtimeId == null) return listed.orEmpty()
        if (listed != null) remembered[runtimeId] = listed
        return remembered[runtimeId].orEmpty()
    }

    /** The `/query` being typed at the end of [text], or null. */
    fun query(text: String): String? = token.find(text)?.groupValues?.get(2)

    /** Only with the caret at the end, as a mention: the menu never rewrites text behind the caret. */
    fun query(value: TextFieldValue): String? =
        if (!value.selection.collapsed || value.selection.end != value.text.length) null else query(value.text)

    /**
     * How well [name] answers [needle], lower is better, or -1 for no match: 0 when the name starts with it,
     * 1 when the name past a scope such as `team:` does, 2 when a later word does.
     */
    fun rank(name: String, needle: String): Int {
        val lower = name.lowercase()
        val wanted = needle.lowercase()
        if (lower.startsWith(wanted)) return 0
        if (lower.substringAfterLast(':').startsWith(wanted)) return 1
        if (wanted.isNotEmpty() && wanted.all { it in ":-_./" }) return -1
        return if (lower.split(wordBreak).any { it.startsWith(wanted) }) 2 else -1
    }

    /** The commands that answer [query]: best match first, then A to Z. */
    fun matches(commands: List<AgentCommand>, query: String): List<AgentCommand> =
        commands.map { it to rank(it.name, query) }.filter { it.second >= 0 }
            .sortedWith(compareBy<Pair<AgentCommand, Int>> { it.second }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.first.name })
            .map { it.first }

    /** [text] with the trailing `/query` replaced by the picked command and a space. */
    fun insert(text: String, command: AgentCommand): String {
        val found = token.find(text) ?: return text
        return text.substring(0, found.range.first + found.groupValues[1].length) + "/" + command.name + " "
    }

    /** Where a command [commands] knows starts the message, so the field can mark it; null otherwise. */
    fun leading(text: String, commands: List<AgentCommand>): IntRange? {
        if (!text.startsWith("/")) return null
        val end = text.indexOfFirst(Char::isWhitespace).let { if (it < 0) text.length else it }
        val name = text.substring(1, end)
        return if (commands.any { it.name == name }) 0 until end else null
    }
}
