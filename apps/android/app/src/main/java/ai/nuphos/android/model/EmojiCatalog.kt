package ai.nuphos.android.model

import ai.nuphos.android.data.JsonValue
import java.util.Locale

/**
 * The reaction picker's emoji, named in the app's language: the emojibase set Desktop offers,
 * written to `assets/emoji/<locale>.json` by `scripts/emoji-data.mjs`.
 */
class EmojiCatalog(val groups: List<Group>) {
    data class Emoji(val emoji: String, val label: String, val tags: String)
    data class Group(val name: String, val emoji: List<Emoji>)

    /** Every emoji whose name or keywords hold [query], in catalog order; the whole catalog for a blank one. */
    fun search(query: String): List<Group> {
        val words = query.trim().lowercase()
        if (words.isEmpty()) return groups
        return groups.mapNotNull { group ->
            val found = group.emoji.filter { it.label.lowercase().contains(words) || it.tags.lowercase().contains(words) }
            if (found.isEmpty()) null else group.copy(emoji = found)
        }
    }

    companion object {
        /** The asset an app language reads; emojibase has no Indonesian names, so Indonesian reads English. */
        fun asset(locale: Locale): String {
            val name = when (locale.language) {
                "zh" -> if (locale.script == "Hant" || locale.country in setOf("TW", "HK", "MO")) "zh-TW" else "zh-CN"
                "es", "fr", "ja", "ko", "th" -> locale.language
                else -> "en"
            }
            return "emoji/$name.json"
        }

        /**
         * Reads a catalog, keeping only the emoji [drawable] says this device can draw: an older
         * system font has no glyph for the newest ones, which would show as empty boxes.
         */
        fun parse(text: String, drawable: (String) -> Boolean = { true }): EmojiCatalog {
            val json = JsonValue.parse(text)
            val names = json?.get("groups")?.arrayValue.orEmpty().map { it.stringValue.orEmpty() }
            val byGroup = names.indices.associateWith { mutableListOf<Emoji>() }
            json?.get("emoji")?.arrayValue.orEmpty().forEach { entry ->
                val emoji = entry[0]?.stringValue ?: return@forEach
                val group = entry[1]?.numberValue?.toInt() ?: return@forEach
                if (!drawable(emoji)) return@forEach
                byGroup[group]?.add(Emoji(emoji, entry[2]?.stringValue.orEmpty(), entry[3]?.stringValue.orEmpty()))
            }
            return EmojiCatalog(names.mapIndexedNotNull { at, name ->
                byGroup[at]?.takeIf { it.isNotEmpty() }?.let { Group(name, it) }
            })
        }
    }
}
