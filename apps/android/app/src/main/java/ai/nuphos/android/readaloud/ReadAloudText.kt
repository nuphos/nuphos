package ai.nuphos.android.readaloud

import java.text.BreakIterator
import java.util.Locale

/**
 * What Read aloud says for a reply (#6007): its Markdown as plain speakable text, and the one language it is
 * read in. The same rules as iOS `ReadAloudText.swift`; pure, so `ReadAloudTextTest` checks it on the JVM.
 */
object ReadAloudText {
    /** A reply longer than this is cut, and the listener is told the rest is on screen. */
    const val MAX_CHARACTERS = 5_000

    /** Each utterance holds at most about this much, ending on a sentence where it can. */
    const val CHUNK_CHARACTERS = 1_000

    data class Speech(
        /** What to say, in order; empty when nothing in the reply can be read. */
        val chunks: List<String>,
        /** A BCP 47 tag such as `ja-JP`, `zh-TW` or `en-US`. */
        val language: String,
        /** The reply was longer than [MAX_CHARACTERS]. */
        val truncated: Boolean,
    )

    /**
     * The reply ready to speak. [preferredLanguages] are the device's language tags, first first, used only to
     * pick Traditional or Simplified Chinese and an English region.
     */
    fun speech(markdown: String, preferredLanguages: List<String>): Speech {
        val plain = speakable(markdown)
        val language = language(plain, preferredLanguages)
        val cues = Cues.of(language)
        var text = plain.replace(Marker.CODE, cues.code).replace(Marker.TABLE, cues.table)
        var truncated = false
        if (text.length > MAX_CHARACTERS) {
            text = cut(text, MAX_CHARACTERS) + "\n" + cues.truncated
            truncated = true
        }
        return Speech(chunks(text), language, truncated)
    }

    // Markdown to speakable text

    /** Placeholders the cues replace once the language is known; private-use characters, never letters of any script. */
    object Marker {
        const val CODE = ""
        const val TABLE = ""
    }

    private fun rx(pattern: String) = Regex(pattern)

    private val heading = rx("^#{1,6}\\s")
    private val listItem = rx("^([-*+]|\\d{1,3}[.)])\\s")
    private val blockMarks = listOf(rx("^#{1,6}\\s+"), rx("^([-*+]|\\d{1,3}[.)])\\s+"), rx("^\\[[ xX]\\]\\s+"))
    private val closingHashes = rx("\\s+#+$")

    // A word character of any script, as NSRegularExpression's `\w` on iOS; Android's ICU and the JVM's
    // `\w` differ, so it is spelled out.
    private val inlineRules: List<Pair<Regex, String>> = listOf(
        rx("!\\[[^\\]]*\\]\\([^)]*\\)") to "", // images
        rx("\\[([^\\]]*)\\]\\([^)]*\\)") to "$1", // links read as their text
        rx("\\[([^\\]]*)\\]\\[[^\\]]*\\]") to "$1", // reference links
        rx("<(https?|mailto|nuphos):[^>]*>") to "", // autolinks
        rx("</?[A-Za-z][^>]*>") to "", // HTML tags
        rx("(https?://|www\\.)[^\\s)>\\]]+") to "", // bare URLs
        rx("`+([^`]*)`+") to "$1", // inline code keeps its words
        rx("(\\*\\*|__|~~)") to "", // bold, strikethrough
        rx("(?<![\\p{L}\\p{N}_*])\\*(?!\\s)([^*]+)(?<!\\s)\\*(?![\\p{L}\\p{N}_*])") to "$1", // *italic*
        rx("(?<![\\p{L}\\p{N}_])_(?!\\s)([^_]+)(?<!\\s)_(?![\\p{L}\\p{N}_])") to "$1", // _italic_, not snake_case
    )
    private val spaces = rx("\\s{2,}")

    /**
     * Markdown marks dropped, links read as their text, images and URLs left out, code blocks and tables
     * reduced to one marker each, emoji removed. Paragraphs are separated by a newline.
     */
    fun speakable(markdown: String): String {
        val paragraphs = mutableListOf<String>()
        val current = mutableListOf<String>()
        var fence: String? = null
        var inTable = false

        fun flush() {
            val joined = current.joinToString(" ").trim(' ', '\t')
            if (joined.isNotEmpty()) paragraphs += joined
            current.clear()
        }

        for (raw in markdown.replace("\r\n", "\n").split("\n")) {
            val line = raw.trim(' ', '\t')
            val open = fence
            if (open != null) {
                if (line.startsWith(open)) fence = null
                continue
            }
            if (line.startsWith("```") || line.startsWith("~~~")) {
                flush()
                fence = line.take(3)
                paragraphs += Marker.CODE
                continue
            }
            if (line.startsWith("|")) {
                if (!inTable) {
                    flush()
                    paragraphs += Marker.TABLE
                    inTable = true
                }
                continue
            }
            inTable = false
            if (line.isEmpty() || isRule(line)) {
                flush()
                continue
            }
            val inline = stripInline(stripBlockMarks(line))
            if (heading.containsMatchIn(line) || listItem.containsMatchIn(line)) {
                // A heading or a list item reads as its own sentence.
                flush()
                if (inline.isNotEmpty()) paragraphs += inline
            } else if (inline.isNotEmpty()) {
                current += inline
            }
        }
        flush()
        // Two cues in a row say the same thing once.
        val result = mutableListOf<String>()
        for (paragraph in paragraphs) {
            if (paragraph == result.lastOrNull() && (paragraph == Marker.CODE || paragraph == Marker.TABLE)) continue
            result += paragraph
        }
        return result.joinToString("\n")
    }

    private fun isRule(line: String): Boolean {
        val compact = line.replace(" ", "")
        val first = compact.firstOrNull() ?: return false
        return compact.length >= 3 && first in "-*_" && compact.all { it == first }
    }

    private fun stripBlockMarks(line: String): String {
        var text = line
        // Quotes, possibly nested.
        while (text.startsWith(">")) text = text.drop(1).trim(' ', '\t')
        for (pattern in blockMarks) text = pattern.replace(text, "")
        // A heading's closing hashes.
        return closingHashes.replace(text, "")
    }

    private fun stripInline(line: String): String {
        var text = line
        for ((pattern, template) in inlineRules) text = pattern.replace(text, template)
        text = removingEmoji(text)
        return spaces.replace(text, " ").trim(' ', '\t')
    }

    /** Emoji and the joiners and modifiers that build them; digits and `#`, which Unicode also marks as emoji, stay. */
    fun removingEmoji(text: String): String {
        val out = StringBuilder(text.length)
        var i = 0
        while (i < text.length) {
            val cp = text.codePointAt(i)
            if (!isEmojiPart(cp)) out.appendCodePoint(cp)
            i += Character.charCount(cp)
        }
        return out.toString()
    }

    /**
     * The emoji iOS drops (`isEmojiPresentation`, or `isEmoji` above U+238C) and their glue, as code point
     * ranges, since neither the JVM nor Android before API 35 reads those Unicode properties.
     */
    private fun isEmojiPart(cp: Int): Boolean = when (cp) {
        0x200D, 0x20E3 -> true // zero-width joiner, combining keycap
        in 0xFE00..0xFE0F -> true // variation selectors
        in 0xE0020..0xE007F -> true // tag characters (flags of regions)
        0x231A, 0x231B, 0x2328, 0x23CF, 0x24C2, 0x25B6, 0x25C0, 0x2B50, 0x2B55, 0x3030, 0x303D, 0x3297, 0x3299 -> true
        in 0x23E9..0x23F3, in 0x23F8..0x23FA, in 0x25AA..0x25AB, in 0x25FB..0x25FE -> true
        in 0x2600..0x27BF -> true // miscellaneous symbols and dingbats
        in 0x2934..0x2935, in 0x2B05..0x2B07, in 0x2B1B..0x2B1C -> true
        in 0x1F000..0x1FAFF -> true // pictographs, emoticons, transport, flags' letters, skin tones
        else -> false
    }

    // Language

    /**
     * One language for the whole reply, from its content rather than the app's language: any kana reads it in
     * Japanese; more Han characters than Latin words reads it in Chinese; Hangul likewise in Korean; anything
     * else in English.
     */
    fun language(text: String, preferredLanguages: List<String>): String {
        var kana = 0
        var han = 0
        var hangul = 0
        var latinWords = 0
        var inLatinWord = false
        var i = 0
        while (i < text.length) {
            val v = text.codePointAt(i)
            i += Character.charCount(v)
            val isLatin = v in 0x41..0x5A || v in 0x61..0x7A || v in 0xC0..0x24F
            if (isLatin) {
                if (!inLatinWord) latinWords++
                inLatinWord = true
                continue
            }
            inLatinWord = false
            when (v) {
                in 0x3040..0x30FF, in 0x31F0..0x31FF, in 0xFF66..0xFF9F -> kana++
                in 0x3400..0x4DBF, in 0x4E00..0x9FFF, in 0xF900..0xFAFF, in 0x20000..0x2FA1F -> han++
                in 0xAC00..0xD7AF, in 0x1100..0x11FF, in 0x3130..0x318F -> hangul++
            }
        }
        return when {
            kana > 0 -> "ja-JP"
            han > 0 && han >= latinWords -> chinese(preferredLanguages)
            hangul > 0 && hangul >= latinWords -> "ko-KR"
            else -> english(preferredLanguages)
        }
    }

    /** Traditional Chinese unless the person's languages put Simplified first. */
    private fun chinese(preferred: List<String>): String {
        val zh = preferred.firstOrNull { it.lowercase(Locale.ROOT).startsWith("zh") }?.lowercase(Locale.ROOT) ?: return "zh-TW"
        return if ("hans" in zh || zh.endsWith("-cn") || zh.endsWith("-sg")) "zh-CN" else "zh-TW"
    }

    private fun english(preferred: List<String>): String {
        val en = preferred.firstOrNull { it.lowercase(Locale.ROOT).startsWith("en-") } ?: return "en-US"
        // `en-GB` or `en-Latn-GB` keep their region.
        val region = en.split("-").last()
        return if (region.length == 2) "en-${region.uppercase(Locale.ROOT)}" else "en-US"
    }

    // Cues and chunks

    /** Said in the reply's own language, so its voice can read them; the app language may differ from the reply's. */
    data class Cues(val code: String, val table: String, val truncated: String) {
        companion object {
            fun of(language: String): Cues = when {
                language == "ja-JP" -> Cues("コードは省略します。", "表は省略します。", "長いため、続きは画面でご覧ください。")
                language == "zh-CN" -> Cues("此处省略代码。", "此处省略表格。", "内容较长，其余部分请在屏幕上查看。")
                language.startsWith("zh") -> Cues("此處省略程式碼。", "此處省略表格。", "內容較長，其餘部分請在畫面上查看。")
                language == "ko-KR" -> Cues("코드는 생략합니다.", "표는 생략합니다.", "내용이 길어 나머지는 화면에서 확인하세요.")
                else -> Cues("Code omitted.", "Table omitted.", "The rest of this reply is on screen.")
            }
        }
    }

    /** Splits on paragraphs, then sentences, so no chunk passes [CHUNK_CHARACTERS] unless one sentence does. */
    fun chunks(text: String): List<String> {
        val result = mutableListOf<String>()
        var current = ""
        fun push(raw: String) {
            val piece = raw.trim()
            if (piece.isEmpty()) return
            if (current.isEmpty()) {
                current = piece
            } else if (current.length + 1 + piece.length <= CHUNK_CHARACTERS) {
                current += "\n" + piece
            } else {
                result += current
                current = piece
            }
        }
        for (paragraph in text.split("\n").filter { it.isNotEmpty() }) {
            if (paragraph.length <= CHUNK_CHARACTERS) {
                push(paragraph)
                continue
            }
            for (sentence in sentences(paragraph)) {
                var rest = sentence
                while (rest.length > CHUNK_CHARACTERS) {
                    val head = cut(rest, CHUNK_CHARACTERS)
                    push(head)
                    rest = rest.substring(head.length)
                }
                push(rest)
            }
        }
        if (current.isNotEmpty()) result += current
        return result
    }

    private fun sentences(paragraph: String): List<String> {
        val iterator = BreakIterator.getSentenceInstance(Locale.ROOT)
        iterator.setText(paragraph)
        val result = mutableListOf<String>()
        var start = iterator.first()
        var end = iterator.next()
        while (end != BreakIterator.DONE) {
            result += paragraph.substring(start, end)
            start = end
            end = iterator.next()
        }
        return result
    }

    /** At most [limit] characters, ending after a sentence or before a space when one is near the end. */
    private fun cut(text: String, limit: Int): String {
        var end = minOf(limit, text.length)
        // Never between the two halves of a surrogate pair.
        if (end in 1 until text.length && Character.isHighSurrogate(text[end - 1]) && Character.isLowSurrogate(text[end])) end--
        val head = text.substring(0, end)
        val floor = minOf(limit * 3 / 4, head.length)
        val stop = head.lastIndexOfAny(charArrayOf('。', '！', '？', '.', '!', '?', '\n'))
        if (stop >= floor) return head.substring(0, stop + 1)
        val space = head.lastIndexOf(' ')
        if (space >= floor) return head.substring(0, space)
        return head
    }
}
