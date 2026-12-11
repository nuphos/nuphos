package ai.nuphos.android.model

/** iOS `ReasoningText`: what a reasoning summary shows on its folded line. */
object ReasoningText {
    private val markup = Regex("""(\*\*|__|\*|`|~~)""")
    private val link = Regex("""\[([^\]]*)]\([^)]*\)""")

    /** The summary's first non-blank line as plain text, without heading marks; null when there's none. */
    fun headline(markdown: String): String? {
        val line = markdown.lineSequence().firstOrNull { it.isNotBlank() } ?: return null
        val plain = markup.replace(link.replace(line, "$1"), "").trim().trim('#', ' ', '\t')
        return plain.ifEmpty { null }
    }

    /** The whole summary as plain text: lines of a paragraph joined by spaces, paragraphs on their own lines. */
    fun plain(markdown: String): String = markdown.lines()
        .map { markup.replace(link.replace(it, "$1"), "").trim().trimStart('#').trim() }
        .fold(mutableListOf(mutableListOf<String>())) { paragraphs, line ->
            if (line.isEmpty()) { if (paragraphs.last().isNotEmpty()) paragraphs.add(mutableListOf()) } else paragraphs.last().add(line)
            paragraphs
        }
        .filter { it.isNotEmpty() }
        .joinToString("\n") { it.joinToString(" ") }
}
