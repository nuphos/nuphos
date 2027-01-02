package ai.nuphos.android.session

import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.ui.inbox.MentionExcerpt
import ai.nuphos.android.vault.TeamText
import ai.nuphos.android.widget.BotWidgetSnapshot
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

/**
 * Finds words in the whole history of one chat, as Desktop's ⌘F does. Its messages are read back from
 * the newest and matched here: the server cannot read an encrypted chat. Nothing read outlives it.
 */
class ChannelSearch(private val readBefore: suspend (Int) -> AgentConversationDetail) {
    internal class Hit(val id: String, val name: String, val sentAt: Instant?, val excerpt: MentionExcerpt)

    /** [words] as it reads first, then as written, which has its links' addresses. */
    private class Line(val post: ChannelPost, val words: List<String>)

    /** Newest first. */
    internal var hits by mutableStateOf<List<Hit>>(emptyList())
        private set
    /** [hits] are from the whole history. */
    var complete by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    /** Some messages did not decrypt here, so they were not searched. */
    var unreadable by mutableStateOf(false)
        private set
    /** The index the next page ends before: past any chat's end at first, 0 once all is read. */
    var next by mutableIntStateOf(Int.MAX_VALUE)
        private set
    /** Everything read, oldest first. */
    private var posts = emptyList<ChannelPost>()
    /** What people and Bots said, newest first. */
    private var lines = emptyList<Line>()

    /** Reads on to the chat's first message, or until it fails or is cancelled; called again, it goes on from there. */
    suspend fun read() {
        failed = false
        while (next > 0) try {
            val page = readBefore(next)
            val read = withContext(Dispatchers.Default) { page.messages.mapNotNull(ChannelPost::from) }
            val (sealed, open) = read.partition { TeamText.UNREADABLE in it.text }
            val more = withContext(Dispatchers.Default) {
                open.asReversed().filter { !it.isRecord && it.text.isNotEmpty() }
                    .map { Line(it, listOf(BotWidgetSnapshot.unmarked(it.text), it.text).map { words -> words.trim().replace(SPACES, " ") }) }
            }
            posts = read + posts
            lines = lines + more
            unreadable = unreadable || sealed.isNotEmpty()
            next = page.messagesFirstIndex ?: 0
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
            return
        }
    }

    suspend fun match(query: String) {
        val whole = next == 0
        val among = lines
        hits = if (query.isEmpty()) emptyList() else withContext(Dispatchers.Default) {
            among.mapNotNull { line ->
                ensureActive()
                line.words.firstNotNullOfOrNull { words ->
                    val at = words.indexOf(query, ignoreCase = true)
                    if (at < 0) null else Hit(line.post.id, line.post.name, line.post.sentAt, MentionExcerpt.around(words, at until at + query.length))
                }
            }
        }
        complete = whole
    }

    /** The posts read from a little before [id] on, for the chat to show it among. */
    fun postsAround(id: String): List<ChannelPost> {
        val found = posts.indexOfFirst { it.id == id }
        return if (found < 0) emptyList() else posts.drop(maxOf(0, found - 50))
    }

    private companion object { val SPACES = Regex("\\s+") }
}
