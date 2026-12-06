package ai.nuphos.android.data

import android.content.Context
import android.content.SharedPreferences
import ai.nuphos.android.session.ComposerDrafts
import kotlinx.serialization.json.*

/**
 * Text drafts that earlier versions saved in app-private preferences. Drafts now live in memory only, like
 * iOS, so this file is only ever erased. It stays excluded from cloud backup and device-to-device transfer.
 */
class ComposerDraftPreferences internal constructor(private val prefs: SharedPreferences) {
    constructor(context: Context) : this(context.getSharedPreferences(NAME, Context.MODE_PRIVATE))
    private fun key(key: ComposerDrafts.Key): String = buildJsonArray {
        add(key.accountId); add(key.teamId)
        when (val destination = key.destination) {
            ComposerDrafts.Destination.NewChat -> { add("new"); add("") }
            is ComposerDrafts.Destination.Chat -> { add("chat"); add(destination.sessionId) }
        }
    }.toString()
    /** Retiring a shared journal tombstone must not reveal an older asynchronous text write. */
    fun erase(keys: Set<ComposerDrafts.Key>): Boolean = prefs.edit().apply {
        keys.forEach { remove(key(it)) }
    }.commit()
    /** Removes every saved draft, for every account. */
    fun clear() { if (prefs.all.isNotEmpty()) prefs.edit().clear().apply() }

    companion object { const val NAME = "nuphos.composer-drafts" }
}
