package ai.nuphos.android.vault

import java.nio.ByteBuffer
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable

/**
 * What the team key itself vouches for (nuphos/nuphos#7143), as Desktop (`apps/desktop/electron/vault/team-proof.ts`),
 * the CLI and iOS work it out: which versions belong together, which devices hold the newest one, and that an
 * approval came from a device that holds it. Each value is an HMAC under a key derived from the newest version.
 */
object TeamKeyProof {
    /** The newest version a device accepted, and the hash of its key. */
    @Serializable data class Accepted(val version: Int, val hash: String)

    /** The answer to a device's code, under the version it was approved at. */
    @Serializable data class Confirm(val version: Int, val proof: String)

    /** Ties every earlier version to the newest. */
    fun link(keys: Map<Int, ByteArray>, teamId: String): String {
        val all = ordered(keys)
        return mac(all, teamId, "link", all.dropLast(1).fold(ByteArray(0), ByteArray::plus))
    }

    /** Says the device with [publicKey] holds the newest version. */
    fun holder(keys: Map<Int, ByteArray>, teamId: String, publicKey: ByteArray) = mac(ordered(keys), teamId, "holder", publicKey)

    /** Answers a new device's code: [secret] is the part of it that only the device showed. */
    fun confirm(keys: Map<Int, ByteArray>, teamId: String, publicKey: ByteArray, secret: ByteArray) =
        mac(ordered(keys), teamId, "confirm", publicKey + secret)

    /** What a device keeps once it accepted [keys]. */
    fun accepted(keys: Map<Int, ByteArray>) = ordered(keys).let { Accepted(it.size, hash(it.last())) }

    /** Whether [keys] continue from what this device accepted before, and belong together. */
    fun continues(keys: Map<Int, ByteArray>, teamId: String, link: String, from: Accepted): Boolean {
        val known = keys[from.version] ?: return false
        return same(hash(known), from.hash) && same(link(keys, teamId), link)
    }

    /** Whether [confirm], made at its version, answers the code this device showed with [secret]. */
    fun confirms(keys: Map<Int, ByteArray>, teamId: String, link: String, publicKey: ByteArray, secret: ByteArray, confirm: Confirm): Boolean {
        if (confirm.version !in keys) return false
        val then = keys.filterKeys { it <= confirm.version }
        return same(confirm(then, teamId, publicKey, secret), confirm.proof) && same(link(keys, teamId), link)
    }

    /** Every version from the first, oldest first. */
    private fun ordered(keys: Map<Int, ByteArray>): List<ByteArray> {
        val all = (1..keys.size).mapNotNull { v -> keys[v]?.takeIf { it.size == 32 } }
        if (all.isEmpty() || all.size != keys.size) throw TeamKeyUnproven()
        return all
    }

    private fun hmac(key: ByteArray, data: ByteArray) =
        Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

    // The key is HKDF-SHA256 (RFC 5869) for 32 bytes, one block, so Expand is one HMAC.
    private fun mac(keys: List<ByteArray>, teamId: String, label: String, data: ByteArray): String {
        val derived = hmac(hmac(teamId.toByteArray(), keys.last()), "nuphos-team-key/v1 $label".toByteArray() + byteArrayOf(1))
        return VaultCrypto.b64(hmac(derived, ByteBuffer.allocate(4).putInt(keys.size).array() + data))
    }

    private fun hash(key: ByteArray) = VaultCrypto.b64(MessageDigest.getInstance("SHA-256").digest(key))

    private fun same(one: String, other: String) = MessageDigest.isEqual(one.toByteArray(), other.toByteArray())
}
