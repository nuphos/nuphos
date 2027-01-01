package ai.nuphos.android.session

import ai.nuphos.android.data.ChannelMention
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException

/**
 * The Inbox's Mentions, as on Desktop. The server drops one once the viewer posts there or, in a
 * chat, reads it.
 */
class ChannelMentions(private val read: suspend () -> List<ChannelMention>) {
    var list by mutableStateOf<List<ChannelMention>>(emptyList())
        private set
    /** A first read has ended, even if it failed: until then an empty list may not be the whole answer. */
    var tried by mutableStateOf(false)
        private set

    /** Keeps the list as it was after a failed read; a backend without the route lists none. */
    suspend fun refresh() {
        try {
            list = read()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
        tried = true
    }
}
