package ai.nuphos.android.vault

/**
 * The team key of an end-to-end encrypted team (nuphos/nuphos#7145), as Desktop
 * (`apps/desktop/electron/vault/team-key.ts`) and the CLI hold it: each version is wrapped per
 * recipient with the Vault item-key wrap, bound to the team and version instead of an item name.
 * [VaultCrypto.validName] refuses `|`, so a team key and an item key never open as each other.
 */
object TeamKey {
    /** A recipient of `GET /teams/:teamId/vault/team-key`. */
    data class Recipient(val id: String, val deviceId: String, val approved: Boolean)

    /** One version, with the wraps for the caller's own recipients: recipient id to wrapped key. */
    data class Version(val version: Int, val wraps: Map<String, String>)

    private fun bound(teamId: String, version: Int) = "nuphos-team-key/v1|$teamId|$version"

    fun wrap(key: ByteArray, teamId: String, version: Int, to: ByteArray) = VaultCrypto.wrap(key, bound(teamId, version), to)

    fun unwrap(wrapped: String, teamId: String, version: Int, privateKey: ByteArray) =
        VaultCrypto.unwrap(wrapped, bound(teamId, version), privateKey)

    /** Every version, by number, opened with the key of this device once its recipient is approved. */
    fun open(teamId: String, deviceId: String, recipients: List<Recipient>, versions: List<Version>, privateKey: ByteArray): Map<Int, ByteArray> {
        val mine = requireNotNull(recipients.find { it.deviceId == deviceId && it.approved }) { "this device does not hold the team key" }
        return versions.associate { v ->
            v.version to unwrap(requireNotNull(v.wraps[mine.id]) { "version ${v.version} is not wrapped for this device" }, teamId, v.version, privateKey)
        }
    }
}
