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
}
