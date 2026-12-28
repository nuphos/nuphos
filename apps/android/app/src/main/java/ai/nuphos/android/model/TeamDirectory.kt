package ai.nuphos.android.model

import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/** `GET agent/team-directory`: the team's people, each with their public Bots, and all of the viewer's own. */
@Serializable
data class TeamDirectoryEnvelope(val members: List<TeamDirectoryMember> = emptyList())

@Serializable
data class TeamDirectoryMember(val id: String, val name: String = "", val email: String = "", val bots: List<TeamDirectoryBot> = emptyList())

@Serializable
data class TeamDirectoryBot(val sessionId: String, val name: String = "", val avatar: String? = null, val public: Boolean = false)

/** A teammate's public Bot, which anyone in the team may add to a chat, named with its owner as on Desktop. */
data class TeammateBot(val sessionId: String, val name: String, val ownerEmail: String) {
    companion object {
        /** The viewer's own Bots are listed apart, so none are teammates' until the viewer is known; a private Bot is never listed. */
        fun of(directory: List<TeamDirectoryMember>, viewerId: String?): List<TeammateBot> {
            if (viewerId == null) return emptyList()
            return directory.filter { it.id != viewerId }.flatMap { member ->
                member.bots.filter { it.public }.map { TeammateBot(it.sessionId, "${it.name} · ${member.name}", member.email) }
            }
        }

        /** Reads them and learns their faces. Null when the directory can't be read, which never holds up the viewer's own Bots. */
        suspend fun read(viewerId: String?, directory: suspend () -> List<TeamDirectoryMember>): List<TeammateBot>? {
            val members = try { directory() } catch (e: CancellationException) { throw e } catch (_: Exception) { return null }
            // The directory has no tint, so one learned from another list stays.
            members.flatMap { it.bots }.forEach { BotFaces.learn(it.sessionId, it.avatar, BotFaces.background(it.sessionId)) }
            return of(members, viewerId)
        }
    }
}
