package ai.nuphos.android.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.TeamKeyRecipient
import ai.nuphos.android.data.TeamKeyState
import ai.nuphos.android.data.VaultApi
import ai.nuphos.android.data.VaultDevice
import androidx.annotation.StringRes

/** Where this phone stands with a team's key. */
enum class TeamKeyAccess {
    /** The team has no key: an administrator creates it on a computer. */
    NoTeamKey,
    /** The phone is not an approved Vault device yet, which asking for the key needs. */
    NeedsVault,
    CanRequest,
    Waiting,
    /** No device can take the newest version: an administrator makes the next one on a computer. */
    NeedsVersion,
    /** Approved, but it has not opened and checked its copies yet. */
    Unchecked,
    Holds,
    /** Approved, but without a copy of every version that it can check. */
    Incomplete,
}

/** [remembered] is what this phone keeps of the team's key. */
fun teamKeyAccess(state: TeamKeyState, devices: List<VaultDevice>, deviceId: String?, remembered: TeamKeyMemory.Team): TeamKeyAccess {
    val mine = state.recipients.firstOrNull { it.deviceId == deviceId }
    return when {
        state.versions.isEmpty() -> TeamKeyAccess.NoTeamKey
        devices.none { it.id == deviceId && it.enrolled } -> TeamKeyAccess.NeedsVault
        mine == null -> TeamKeyAccess.CanRequest
        !mine.approved -> TeamKeyAccess.Waiting
        state.link == null -> TeamKeyAccess.NeedsVersion
        !state.versions.all { v -> v.wraps.any { it.recipientId == mine.id } } -> TeamKeyAccess.Incomplete
        remembered.refused == state.newest -> TeamKeyAccess.Incomplete
        remembered.accepted?.version == state.newest -> TeamKeyAccess.Holds
        remembered.accepted == null && remembered.secret == null -> TeamKeyAccess.Incomplete
        else -> TeamKeyAccess.Unchecked
    }
}

private val TeamKeyState.newest get() = versions.maxOf { it.version }

/** Nothing was approved, and [reason] says why. */
class TeamKeyRefused(@StringRes val reason: Int) : Exception()

/** This phone's copy of the team key does not open. */
class TeamKeyUnusable(cause: Exception) : Exception(cause)

/** Every version of the team key, opened on this phone and checked against what [memory] keeps, which also learns when that fails. */
fun TeamKeyState.open(teamId: String, deviceId: String, privateKey: ByteArray, memory: TeamKeyMemory): Map<Int, ByteArray> =
    try { opened(teamId, deviceId, privateKey, memory) } catch (e: Exception) { memory.refuse(newest, teamId); throw e }

private fun TeamKeyState.opened(teamId: String, deviceId: String, privateKey: ByteArray, memory: TeamKeyMemory): Map<Int, ByteArray> {
    val keys = try {
        TeamKey.open(
            teamId, deviceId,
            recipients.map { TeamKey.Recipient(it.id, it.deviceId, it.approved) },
            versions.map { v -> TeamKey.Version(v.version, v.wraps.associate { it.recipientId to it.wrapped }) },
            privateKey,
        )
    } catch (e: Exception) { throw TeamKeyUnusable(e) }
    memory.accept(keys, teamId, VaultCrypto.publicKeyFromPrivate(privateKey), link, recipients.firstOrNull { it.deviceId == deviceId }?.confirm)
    return keys
}

/** Gives [recipient], which shows [code] while it waits, every version of the team key, wrapped for it on this phone. */
suspend fun VaultApi.approveTeamKeyRequest(
    teamId: String, recipient: TeamKeyRecipient, code: String, deviceId: String, privateKey: ByteArray, memory: TeamKeyMemory,
) {
    val state = teamKey(teamId)
    val target = state.recipients.firstOrNull { it.id == recipient.id && !it.approved } ?: throw TeamKeyRefused(R.string.team_key_request_changed)
    val bytes = TeamKey.codeBytes(code) ?: throw TeamKeyRefused(R.string.team_key_code_invalid)
    val to = VaultCrypto.fromB64(target.publicKey)
    val secret = TeamKey.secretIn(bytes, to) ?: throw TeamKeyRefused(R.string.team_key_code_other)
    val keys = state.open(teamId, deviceId, privateKey, memory)
    try {
        approveTeamKey(
            teamId, target.id, keys.mapValues { (version, key) -> TeamKey.wrap(key, teamId, version, to) },
            TeamKeyProof.holder(keys, teamId, to), TeamKeyProof.confirm(keys, teamId, to, secret),
        )
    } finally { keys.values.forEach { it.fill(0) } }
}
