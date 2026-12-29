package ai.nuphos.android.model

/** A post cut into its top-level tables and the prose between them. */
data class TextSegment(val table: Boolean, val text: String)

private val DEFINITION = Regex("""(?m)^ {0,3}\[[^\]\n]+]:""")
private val DELIMITER_CELL = Regex(""":?-+:?""")
private val UNESCAPED_PIPE = Regex("""(?<!\\)\|""")
private val FENCE = Regex("""^ {0,3}(`{3,}(?=[^`]*$)|~{3,})""")

private fun cellsOf(row: String) = row.trim().removePrefix("|").removeSuffix("|").split(UNESCAPED_PIPE)

private fun startsTable(header: String, delimiter: String): Boolean {
    if (header.startsWith("    ") || header.startsWith("\t") || '|' !in header || '|' !in delimiter) return false
    val cells = cellsOf(delimiter)
    return cells.size == cellsOf(header).size && cells.all { DELIMITER_CELL.matches(it.trim()) }
}

/** As Desktop's `splitAtTables`: tables inside code stay put, and a message with definitions stays whole. */
fun splitAtTables(markdown: String): List<TextSegment> {
    val whole = listOf(TextSegment(false, markdown))
    if ('|' !in markdown || DEFINITION.containsMatchIn(markdown)) return whole
    val lines = markdown.split('\n')
    val segments = mutableListOf<TextSegment>()
    val prose = mutableListOf<String>()
    var fence: String? = null
    fun flush() {
        val text = prose.joinToString("\n").trim()
        if (text.isNotEmpty()) segments += TextSegment(false, text)
        prose.clear()
    }
    var index = 0
    while (index < lines.size) {
        val line = lines[index]
        val mark = FENCE.find(line)?.groupValues?.get(1)
        val open = fence
        if (open != null) {
            if (mark != null && mark[0] == open[0] && mark.length >= open.length && line.trim() == mark) fence = null
        } else if (mark != null) {
            fence = mark
        } else if (index + 1 < lines.size && startsTable(line, lines[index + 1])) {
            var end = index + 2
            while (end < lines.size && lines[end].isNotBlank() && '|' in lines[end]) end++
            flush()
            segments += TextSegment(true, lines.subList(index, end).joinToString("\n"))
            index = end
            continue
        }
        prose += line
        index++
    }
    flush()
    return if (segments.any { it.table }) segments else whole
}
