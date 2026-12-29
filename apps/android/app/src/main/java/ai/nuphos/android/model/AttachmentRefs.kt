package ai.nuphos.android.model

// `[Image #N]` / `[Video #N]` in a message point at its Nth attached image or video. Images and
// videos are numbered separately, in the order attached (as Desktop's `attachmentRefs.ts`).

enum class RefKind { Image, Video }

data class AttachmentRef(val kind: RefKind, val number: Int) {
    /** A fragment, so it never leaves the app. */
    val href: String get() = "$ATTACHMENT_HREF${kind.name.lowercase()}:$number"
}

const val ATTACHMENT_HREF = "#attachment:"

private val ATTACHMENT_REF = Regex("""\[(Image|Video) #(\d{1,4})]""")
private val IMAGE_NAME = Regex("""\.(png|jpe?g|gif|webp|bmp)$""", RegexOption.IGNORE_CASE)
private val VIDEO_NAME = Regex("""\.(mp4|mov|m4v|webm)$""", RegexOption.IGNORE_CASE)
private val CODE_SPAN_OR_FENCE = Regex("""(?ms)^ {0,3}(`{3,}(?=[^`\n]*$)|~{3,}).*?(^ {0,3}\1[`~]*[ \t]*$|\z)|(`+)[^`]*\3""")

fun refKind(name: String?): RefKind? = when {
    name == null -> null
    IMAGE_NAME.containsMatchIn(name) -> RefKind.Image
    VIDEO_NAME.containsMatchIn(name) -> RefKind.Video
    else -> null
}

/** Each file's reference, at its index in [names]; null for a file that is neither image nor video. */
fun numberAttachments(names: List<String?>): List<AttachmentRef?> {
    val counts = IntArray(RefKind.entries.size)
    return names.map { name -> refKind(name)?.let { AttachmentRef(it, ++counts[it.ordinal]) } }
}

/** A run of message text: plain words, or a token that has an attachment. */
sealed interface RefPiece {
    data class Words(val text: String) : RefPiece
    data class Token(val raw: String, val ref: AttachmentRef) : RefPiece
}

/**
 * Cuts [text] at the tokens that have an attachment among [refs]. One without (removed, packed into
 * a zip, typed by hand) stays as typed, and so does code.
 */
fun splitAttachmentRefs(text: String, refs: Collection<AttachmentRef>): List<RefPiece> {
    if (refs.isEmpty() || '#' !in text) return listOf(RefPiece.Words(text))
    val code = CODE_SPAN_OR_FENCE.findAll(text).map { it.range }.toList()
    val pieces = mutableListOf<RefPiece>()
    var cursor = 0
    for (match in ATTACHMENT_REF.findAll(text)) {
        if (code.any { match.range.first in it }) continue
        val ref = AttachmentRef(RefKind.valueOf(match.groupValues[1]), match.groupValues[2].toInt())
        if (ref !in refs) continue
        if (match.range.first > cursor) pieces += RefPiece.Words(text.substring(cursor, match.range.first))
        pieces += RefPiece.Token(match.value, ref)
        cursor = match.range.last + 1
    }
    if (cursor < text.length) pieces += RefPiece.Words(text.substring(cursor))
    return pieces.ifEmpty { listOf(RefPiece.Words(text)) }
}

/** [text] with each matched token as a Markdown link, which the renderer draws as a chip. */
fun linkAttachmentRefs(text: String, refs: Collection<AttachmentRef>): String =
    splitAttachmentRefs(text, refs).joinToString("") {
        when (it) {
            is RefPiece.Words -> it.text
            is RefPiece.Token -> "[${it.ref.kind.name} ${it.ref.number}](${it.ref.href})"
        }
    }
