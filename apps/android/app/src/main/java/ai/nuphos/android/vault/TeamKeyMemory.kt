package ai.nuphos.android.vault

import java.io.File
import java.security.SecureRandom
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** The keys a phone opened are not ones it can take: nothing ties them to what it accepted or to its own code. */
class TeamKeyUnproven : Exception()

/**
 * What this phone remembers of its teams' keys in [file], kept as long as its Vault key (nuphos/nuphos#7143).
 * It holds no key.
 */
class TeamKeyMemory(private val file: File) {
    /** [accepted] is the version taken last; [secret], while the phone waits, the part of its code only it knows. */
    @Serializable data class Team(val accepted: TeamKeyProof.Accepted? = null, val secret: String? = null)

    /** An unreadable file counts as none: the phone asks for the key again. */
    private fun teams(): Map<String, Team> = runCatching { Json.decodeFromString<Map<String, Team>>(file.readText()) }.getOrDefault(emptyMap())

    fun team(teamId: String): Team = synchronized(LOCK) { teams()[teamId] ?: Team() }

    private fun keep(teamId: String, team: Team) {
        val all = teams()
        if (all[teamId] == team) return
        // Replaced in one step: a half-written file would forget every team.
        val next = File(file.path + ".new")
        next.writeText(Json.encodeToString(all + (teamId to team)))
        check(next.renameTo(file)) { "could not keep the team key's state" }
    }

    /** The secret in this phone's code, made when it first shows one. */
    fun secret(teamId: String): ByteArray = synchronized(LOCK) {
        val team = team(teamId)
        team.secret?.let { return VaultCrypto.fromB64(it) }
        ByteArray(TeamKey.SECRET_BYTES).also(SecureRandom()::nextBytes).also { keep(teamId, team.copy(secret = VaultCrypto.b64(it))) }
    }

    /**
     * Takes the keys this phone opened, or throws: they continue from what it accepted, or they come with the
     * answer to its own code. It then remembers them instead.
     */
    fun accept(keys: Map<Int, ByteArray>, teamId: String, publicKey: ByteArray, link: String?, confirm: TeamKeyProof.Confirm?) = synchronized(LOCK) {
        if (link == null) throw TeamKeyUnproven()
        val was = team(teamId)
        val right = was.accepted?.let { TeamKeyProof.continues(keys, teamId, link, it) } == true ||
            (was.secret != null && confirm != null &&
                TeamKeyProof.confirms(keys, teamId, link, publicKey, VaultCrypto.fromB64(was.secret), confirm))
        if (right) return@synchronized keep(teamId, Team(TeamKeyProof.accepted(keys)))
        // A code is answered once. Asking again shows a new one.
        if (confirm != null) keep(teamId, was.copy(secret = null))
        throw TeamKeyUnproven()
    }

    private companion object { val LOCK = Any() }
}
