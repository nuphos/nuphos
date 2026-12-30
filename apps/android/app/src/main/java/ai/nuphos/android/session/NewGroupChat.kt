package ai.nuphos.android.session

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.TeamDirectoryMember
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.model.TeammateBot
import java.text.BreakIterator
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * The New Group Chat sheet (#5825), as on iOS and Desktop: an optional name, and the viewer's Bots
 * and teammates, with their public Bots, to bring in. Nothing exists until [create]; a failed one keeps the name and picks.
 */
class NewGroupChat(private val transport: Transport, private val viewerId: String?, private val bots: List<AgentConversation>) {
    interface Transport {
        suspend fun members(): List<TeamMember>
        suspend fun directory(): List<TeamDirectoryMember>
        /** The new chat's id, or null if the workspace moved on. Throws when no chat was made. */
        suspend fun create(title: String, people: List<String>, bots: List<String>): String?
    }

    var name by mutableStateOf(""); private set
    var picked by mutableStateOf<Set<String>>(emptySet()); private set
    var members by mutableStateOf<List<TeamMember>?>(null); private set
    private var teammateBots by mutableStateOf<List<TeammateBot>?>(null)
    var creating by mutableStateOf(false); private set
    /** Why the last Create made nothing. */
    var failure by mutableStateOf<String?>(null); private set

    fun rename(value: String) { name = cut(value) }
    fun toggle(id: String) { picked = if (id in picked) picked - id else picked + id }
    fun dismissFailure() { failure = null }

    /** Teammates who could join: everyone still in the team but the viewer. */
    val others: List<TeamMember> get() = members.orEmpty().filter { !it.isRemoved && it.id != viewerId }
    /** No Bot to add and nobody else in the team: the chat starts with just the viewer. */
    val alone get() = members != null && teammateBots?.isEmpty() == true && bots.isEmpty() && others.isEmpty()
    fun bots(query: String) = bots.filter { matches(query, it.displayTitle) }
    fun teammateBots(query: String) = teammateBots.orEmpty().filter { matches(query, it.name, it.ownerEmail) }
    /** A teammate's Bot is among the picks, whether or not a search still lists it. */
    val teammateBotPicked get() = teammateBots.orEmpty().any { it.sessionId in picked }
    fun people(query: String) = others.filter { matches(query, it.displayName, it.email) }

    /** Who could be added is read once; a failed read leaves the viewer's Bots, so the chat can still be made. */
    suspend fun load() {
        if (members != null) return
        coroutineScope {
            launch { teammateBots = TeammateBot.read(viewerId, transport::directory).orEmpty() }
            launch { members = try { transport.members() } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() } }
        }
    }

    /** The new chat's id, or null when it wasn't made. */
    suspend fun create(): String? {
        if (creating) return null
        creating = true; failure = null
        val botIds = (bots.map { it.sessionId } + teammateBots.orEmpty().map { it.sessionId }).toSet()
        return try {
            transport.create(name.trim(), (picked - botIds).sorted(), picked.filter { it in botIds }.sorted())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            failure = e.message.orEmpty()
            null
        } finally { creating = false }
    }

    companion object {
        const val NAME_LIMIT = 200

        /** At most [NAME_LIMIT] UTF-16 units, cut between whole characters, as iOS and Desktop cut it. */
        fun cut(value: String): String {
            if (value.length <= NAME_LIMIT) return value
            val characters = BreakIterator.getCharacterInstance().apply { setText(value) }
            return value.substring(0, characters.preceding(NAME_LIMIT + 1).coerceAtLeast(0))
        }

        private fun matches(query: String, vararg fields: String): Boolean {
            val q = query.trim()
            return q.isEmpty() || fields.any { it.contains(q, ignoreCase = true) }
        }
    }
}
