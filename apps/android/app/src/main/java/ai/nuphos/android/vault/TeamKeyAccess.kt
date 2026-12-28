package ai.nuphos.android.vault

import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.data.VaultDevice

/** Where this phone stands with a team's key. */
enum class TeamKeyAccess {
    /** The team has no key: an administrator creates it on a computer. */
    NoTeamKey,
    /** The phone is not an approved Vault device yet, which asking for the key needs. */
    NeedsVault,
    CanRequest,
    Waiting,
    Holds,
    /** Approved, but without a copy of every version. */
    Incomplete,
}

fun teamKeyAccess(state: TeamKeyState, devices: List<VaultDevice>, deviceId: String?): TeamKeyAccess {
    val mine = state.recipients.firstOrNull { it.deviceId == deviceId }
    return when {
        state.versions.isEmpty() -> TeamKeyAccess.NoTeamKey
        devices.none { it.id == deviceId && it.enrolled } -> TeamKeyAccess.NeedsVault
        mine == null -> TeamKeyAccess.CanRequest
        !mine.approved -> TeamKeyAccess.Waiting
        state.versions.all { v -> v.wraps.any { it.recipientId == mine.id } } -> TeamKeyAccess.Holds
        else -> TeamKeyAccess.Incomplete
    }
}

/** The recipient is no longer the one whose fingerprint was compared. */
class TeamKeyRequestChanged : Exception()

/** This phone's copy of the team key does not open. */
class TeamKeyUnusable(cause: Exception) : Exception(cause)

/** Every version of the team key, opened on this phone. */
fun TeamKeyState.open(teamId: String, deviceId: String, privateKey: ByteArray): Map<Int, ByteArray> = try {
    TeamKey.open(
        teamId, deviceId,
        recipients.map { TeamKey.Recipient(it.id, it.deviceId, it.approved) },
        versions.map { v -> TeamKey.Version(v.version, v.wraps.associate { it.recipientId to it.wrapped }) },
        privateKey,
    )
} catch (e: Exception) { throw TeamKeyUnusable(e) }

/**
 * Gives [compared] the team key: every version, wrapped for its public key on this phone. The state is read
 * again first, and only the key whose fingerprint the person compared is accepted; one swapped in since is refused.
 */
suspend fun VaultApi.approveTeamKeyRequest(teamId: String, compared: TeamKeyRecipient, deviceId: String, privateKey: ByteArray) {
    val state = teamKey(teamId)
    val target = state.recipients.firstOrNull { it.id == compared.id }
    if (target == null || target.approved || target.publicKey != compared.publicKey) throw TeamKeyRequestChanged()
    val keys = state.open(teamId, deviceId, privateKey)
    try {
        val to = VaultCrypto.fromB64(compared.publicKey)
        approveTeamKey(teamId, compared.id, keys.mapValues { (version, key) -> TeamKey.wrap(key, teamId, version, to) })
    } finally { keys.values.forEach { it.fill(0) } }
}
