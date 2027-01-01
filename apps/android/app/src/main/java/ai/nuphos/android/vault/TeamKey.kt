package ai.nuphos.android.vault

import java.security.MessageDigest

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

    private const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    private const val PRINT_BYTES = 10

    /** The bytes of a device's code that only the device knows. */
    const val SECRET_BYTES = 5

    private fun print(publicKey: ByteArray) = MessageDigest.getInstance("SHA-256").digest(publicKey).copyOf(PRINT_BYTES)

    /** What a waiting device shows: its key's fingerprint, then [secret], in Crockford base32 and groups of four. */
    fun code(publicKey: ByteArray, secret: ByteArray): String {
        val bits = (print(publicKey) + secret).joinToString("") { (it.toInt() and 0xff).toString(2).padStart(8, '0') }
        return bits.chunked(5).map { ALPHABET[it.toInt(2)] }.joinToString("").chunked(4).joinToString("-")
    }

    /** The bytes of a [typed] code, forgiving case, spaces, dashes and the usual look-alikes; null when it is not one. */
    fun codeBytes(typed: String): ByteArray? {
        val values = typed.uppercase(java.util.Locale.ROOT).filterNot { it.isWhitespace() || it == '-' }
            .map { ALPHABET.indexOf(when (it) { 'O' -> '0'; 'I', 'L' -> '1'; else -> it }) }
        if (values.size != (PRINT_BYTES + SECRET_BYTES) * 8 / 5 || -1 in values) return null
        return values.joinToString("") { it.toString(2).padStart(5, '0') }.chunked(8).map { it.toInt(2).toByte() }.toByteArray()
    }

    /** The secret in the bytes of a code, or null when it is the code of another key. */
    fun secretIn(code: ByteArray, publicKey: ByteArray): ByteArray? =
        if (code.copyOf(PRINT_BYTES).contentEquals(print(publicKey))) code.copyOfRange(PRINT_BYTES, code.size) else null
}
