package ai.nuphos.android.session

import ai.nuphos.android.data.ChangelogEntry
import ai.nuphos.android.data.ChangelogFeed
import android.content.SharedPreferences
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.IOException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** Account › What's New: the changelog, kept on this phone, and the newest article its owner has seen. Main thread only. */
class WhatsNew(
    private val preferences: SharedPreferences,
    private val download: suspend () -> String = ChangelogFeed::download,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** Newest first, as published; null until a feed has been read. */
    var entries: List<ChangelogEntry>? by mutableStateOf(preferences.getString(FEED, null)?.let(ChangelogFeed::parse))
        private set

    /** Whether the latest attempt failed; [entries] is then what was saved before it. */
    var failed by mutableStateOf(false)
        private set
    var seenSlug: String? by mutableStateOf(preferences.getString(SEEN, null))
        private set

    val unread: Boolean get() = entries?.firstOrNull()?.let { it.slug != seenSlug } == true

    private val refreshing = Mutex()

    /** Reads the feed again unless the last good copy is recent. [force] is Try again. */
    suspend fun refresh(force: Boolean = false) = refreshing.withLock {
        val age = now() - preferences.getLong(FETCHED_AT, 0)
        if (!force && entries != null && age in 0 until FRESH_MILLIS) return@withLock
        if (entries == null) failed = false
        try {
            val text = download()
            entries = ChangelogFeed.parse(text) ?: throw IOException("Unreadable changelog feed")
            failed = false
            preferences.edit().putString(FEED, text).putLong(FETCHED_AT, now()).apply()
        } catch (_: IOException) {
            failed = true
        }
    }

    /** The list has been shown, saved copy or not. */
    fun markSeen() {
        val newest = entries?.firstOrNull()?.slug ?: return
        if (newest == seenSlug) return
        seenSlug = newest
        preferences.edit().putString(SEEN, newest).apply()
    }

    companion object {
        private const val FEED = "feed"
        private const val FETCHED_AT = "fetchedAt"
        private const val SEEN = "seenSlug"
        const val FRESH_MILLIS = 6 * 60 * 60 * 1000L

        /** How many of the first [entries] came after [seen]. Only the first when [seen] is unknown or no longer listed. */
        fun newCount(entries: List<ChangelogEntry>, seen: String?): Int {
            if (entries.isEmpty()) return 0
            val index = entries.indexOfFirst { it.slug == seen }
            return if (index < 0) 1 else index
        }
    }
}
