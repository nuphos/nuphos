package ai.nuphos.android.vault

import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The envelope of an end-to-end encrypted team field (nuphos/nuphos#7146), byte for byte Desktop's
 * (`apps/desktop/electron/vault/envelope.ts`) and the CLI's: `e2e1.<keyVersion>.<base64url(salt ‖ nonce ‖ ct ‖ tag)>`,
 * sealed with AES-256-GCM under a key derived per value from the team key with HKDF-SHA256.
 */
object TeamEnvelope {
    private val KINDS = setOf("message", "event", "memory", "title")
    private val PREFIX = Regex("^e2e[0-9]+\\.")
    private val V1 = Regex("^e2e1\\.([1-9][0-9]{0,3})\\.([A-Za-z0-9_-]+)$")
    private const val SALT = 16
    private const val NONCE = 12
    private const val TAG = 16
    /** The team key's own bound on versions (`MAX_TEAM_KEY_VERSIONS` in the backend). */
    private const val MAX_VERSION = 1000

    /** Encryption adds this many bytes before base64. */
    const val OVERHEAD = SALT + NONCE + TAG

    private val random = SecureRandom()
    private val encoder = Base64.getUrlEncoder().withoutPadding()

    /** Where a value lives, bound as associated data so it opens nowhere else. */
    data class Place(val teamId: String, val kind: String, val recordId: String, val field: String)

    private fun associated(at: Place): ByteArray {
        val parts = listOf(at.teamId, at.kind, at.recordId, at.field)
        require(at.kind in KINDS && parts.none { it.isEmpty() || '|' in it }) { "invalid place" }
        return (listOf("nuphos-e2e/v1") + parts).joinToString("|").toByteArray()
    }

    private fun hmac(key: ByteArray, data: ByteArray) =
        Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

    // HKDF-SHA256 (RFC 5869) for 32 bytes, one block, so Expand is one HMAC.
    private fun recordKey(teamKey: ByteArray, salt: ByteArray, kind: String) =
        hmac(hmac(salt, teamKey), "nuphos-e2e/v1 $kind".toByteArray() + byteArrayOf(1))

    private fun gcm(mode: Int, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray) =
        Cipher.getInstance("AES/GCM/NoPadding").run {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG * 8, nonce))
            updateAAD(aad)
            doFinal(input)
        }

    /** Whether a stored value is an envelope; anything else is legacy plaintext. */
    fun isEnvelope(value: String) = PREFIX.containsMatchIn(value)

    /** [salt] and [nonce] are for tests. */
    fun seal(
        teamKey: ByteArray, version: Int, at: Place, plain: String,
        salt: ByteArray = ByteArray(SALT).also(random::nextBytes),
        nonce: ByteArray = ByteArray(NONCE).also(random::nextBytes),
    ): String {
        require(version in 1..MAX_VERSION) { "invalid key version" }
        val sealed = gcm(Cipher.ENCRYPT_MODE, recordKey(teamKey, salt, at.kind), nonce, associated(at), plain.toByteArray())
        return "e2e1.$version.${encoder.encodeToString(salt + nonce + sealed)}"
    }

    /** The team key version a value was sealed under, to find the key before opening it. */
    fun keyVersion(value: String): Int =
        V1.matchEntire(value)?.groupValues?.get(1)?.toInt()?.takeIf { it <= MAX_VERSION }
            ?: throw IllegalArgumentException("not an envelope this version reads")

    /** Opens a value with the team key of its version; a legacy value comes back as it is. */
    fun open(teamKey: (Int) -> ByteArray, at: Place, value: String): String {
        if (!isEnvelope(value)) return value
        val version = keyVersion(value)
        val encoded = value.substringAfterLast('.')
        val body = Base64.getUrlDecoder().decode(encoded)
        // Refuse stray trailing bits as Desktop and the CLI do, so all read the same values.
        require(encoder.encodeToString(body) == encoded) { "envelope not canonical" }
        require(body.size >= OVERHEAD) { "envelope too short" }
        val key = recordKey(teamKey(version), body.copyOfRange(0, SALT), at.kind)
        return String(gcm(Cipher.DECRYPT_MODE, key, body.copyOfRange(SALT, SALT + NONCE), associated(at), body.copyOfRange(SALT + NONCE, body.size)))
    }
}
