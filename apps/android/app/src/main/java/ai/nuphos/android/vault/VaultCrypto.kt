package ai.nuphos.android.vault

import java.security.MessageDigest
import java.security.SecureRandom
import java.math.BigInteger
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The Vault formats, byte for byte Desktop's (`apps/desktop/electron/vault/crypto.ts`) and the CLI's, so
 * this app opens their items and they open this app's. Item keys are wrapped per device with HPKE base
 * mode (RFC 9180: DHKEM X25519, HKDF-SHA256, AES-256-GCM); values are sealed with AES-256-GCM under the
 * item key. Every constant of the format is here, so a later format change is an edit to this file.
 */
object VaultCrypto {
    const val MAX_VALUE = 64 * 1024

    private val WRAP_INFO = "nuphos-vault/v1 item-key".toByteArray()
    private const val ITEM_AAD = "nuphos-vault/v1 item:"
    private val NAME = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

    private val KEM_SUITE = byteArrayOf('K'.code.toByte(), 'E'.code.toByte(), 'M'.code.toByte(), 0, 0x20)
    private val HPKE_SUITE = "HPKE".toByteArray() + byteArrayOf(0, 0x20, 0, 1, 0, 2)
    private val VERSION = "HPKE-v1".toByteArray()

    private val random = SecureRandom()

    class DeviceKey(val privateKey: ByteArray, val publicKey: ByteArray)

    /** The backend's rule, checked here so a name never changes the URL path. */
    fun validName(name: String) = NAME.matches(name)

    fun generateDeviceKey(): DeviceKey {
        val privateKey = ByteArray(32).also(random::nextBytes)
        return DeviceKey(privateKey, publicKeyFromPrivate(privateKey))
    }

    /** The public half: the private key applied to the curve's base point (u = 9). */
    fun publicKeyFromPrivate(privateKey: ByteArray) = dh(privateKey, ByteArray(32).also { it[0] = 9 })

    /** What a person compares on both screens before approving a device. */
    fun fingerprint(publicKey: ByteArray): String {
        val hex = MessageDigest.getInstance("SHA-256").digest(publicKey).joinToString("") { "%02X".format(it) }
        return (0..16 step 4).joinToString("-") { hex.substring(it, it + 4) }
    }

    // X25519 (RFC 7748) by hand: the JCA has no X25519 provider before Android 14 (API 34), and minSdk is 33.
    // Not constant-time; the key only ever runs on this device, behind the Keystore unlock.
    private val P = BigInteger.ONE.shiftLeft(255) - BigInteger.valueOf(19)
    private val A24 = BigInteger.valueOf(121665)

    private fun littleEndian(bytes: ByteArray) = BigInteger(1, bytes.reversedArray())

    private fun dh(privateKey: ByteArray, publicKey: ByteArray): ByteArray {
        val k = privateKey.copyOf().also { it[0] = (it[0].toInt() and 248).toByte(); it[31] = ((it[31].toInt() and 127) or 64).toByte() }
        val scalar = littleEndian(k)
        val x1 = littleEndian(publicKey.copyOf().also { it[31] = (it[31].toInt() and 127).toByte() }).mod(P)
        var x2 = BigInteger.ONE; var z2 = BigInteger.ZERO
        var x3 = x1; var z3 = BigInteger.ONE
        var swap = false
        for (t in 254 downTo 0) {
            val bit = scalar.testBit(t)
            if (bit != swap) { x2 = x3.also { x3 = x2 }; z2 = z3.also { z3 = z2 } }
            swap = bit
            val a = (x2 + z2).mod(P); val aa = a * a % P
            val b = (x2 - z2).mod(P); val bb = b * b % P
            val e = (aa - bb).mod(P)
            val c = (x3 + z3).mod(P); val d = (x3 - z3).mod(P)
            val da = d * a % P; val cb = c * b % P
            x3 = (da + cb).mod(P).pow(2).mod(P)
            z3 = x1 * (da - cb).mod(P).pow(2).mod(P) % P
            x2 = aa * bb % P
            z2 = e * (aa + A24 * e) % P
        }
        if (swap) { x2 = x3; z2 = z3 }
        val out = (x2 * z2.modPow(P - BigInteger.TWO, P) % P).toByteArray().reversedArray()
        val shared = ByteArray(32).also { out.copyInto(it, 0, 0, minOf(out.size, 32)) }
        // A low-order point gives all zeros: refuse it, as Desktop and the CLI do (RFC 9180 §7.1.4).
        require(shared.any { it != 0.toByte() }) { "Invalid X25519 public key" }
        return shared
    }

    // --- HPKE base mode, single shot (RFC 9180 §4, §5.1, §6.1) ---

    private fun hmac(key: ByteArray, data: ByteArray) =
        Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

    private fun labeledExtract(suite: ByteArray, salt: ByteArray, label: String, ikm: ByteArray) =
        hmac(if (salt.isEmpty()) ByteArray(32) else salt, VERSION + suite + label.toByteArray() + ikm)

    // Every output here is at most one SHA-256 block, so HKDF-Expand is one HMAC.
    private fun labeledExpand(suite: ByteArray, prk: ByteArray, label: String, info: ByteArray, length: Int) =
        hmac(prk, byteArrayOf((length shr 8).toByte(), length.toByte()) + VERSION + suite + label.toByteArray() + info + byteArrayOf(1))
            .copyOf(length)

    private fun keySchedule(dh: ByteArray, enc: ByteArray, recipient: ByteArray): Pair<ByteArray, ByteArray> {
        val empty = ByteArray(0)
        val eaePrk = labeledExtract(KEM_SUITE, empty, "eae_prk", dh)
        val shared = labeledExpand(KEM_SUITE, eaePrk, "shared_secret", enc + recipient, 32)
        val context = byteArrayOf(0) + labeledExtract(HPKE_SUITE, empty, "psk_id_hash", empty) +
            labeledExtract(HPKE_SUITE, empty, "info_hash", WRAP_INFO)
        val secret = labeledExtract(HPKE_SUITE, shared, "secret", empty)
        return labeledExpand(HPKE_SUITE, secret, "key", context, 32) to labeledExpand(HPKE_SUITE, secret, "base_nonce", context, 12)
    }

    private fun gcm(mode: Int, key: ByteArray, nonce: ByteArray, aad: ByteArray, input: ByteArray) =
        Cipher.getInstance("AES/GCM/NoPadding").run {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
            updateAAD(aad)
            doFinal(input)
        }

    /** Wraps an item key for one device; the item name is bound as associated data. [ephemeral] is for tests. */
    fun wrap(itemKey: ByteArray, name: String, to: ByteArray, ephemeral: DeviceKey = generateDeviceKey()): String {
        val (key, nonce) = keySchedule(dh(ephemeral.privateKey, to), ephemeral.publicKey, to)
        return b64(ephemeral.publicKey + gcm(Cipher.ENCRYPT_MODE, key, nonce, name.toByteArray(), itemKey))
    }

    fun unwrap(wrapped: String, name: String, privateKey: ByteArray): ByteArray {
        val bytes = Base64.getDecoder().decode(wrapped)
        require(bytes.size > 32)
        val enc = bytes.copyOfRange(0, 32)
        val (key, nonce) = keySchedule(dh(privateKey, enc), enc, publicKeyFromPrivate(privateKey))
        return gcm(Cipher.DECRYPT_MODE, key, nonce, name.toByteArray(), bytes.copyOfRange(32, bytes.size))
    }

    fun newItemKey() = ByteArray(32).also(random::nextBytes)

    /** [nonce] is for tests. */
    fun seal(itemKey: ByteArray, name: String, value: ByteArray, nonce: ByteArray = ByteArray(12).also(random::nextBytes)) =
        b64(nonce + gcm(Cipher.ENCRYPT_MODE, itemKey, nonce, (ITEM_AAD + name).toByteArray(), value))

    fun open(itemKey: ByteArray, name: String, ciphertext: String): ByteArray {
        val bytes = Base64.getDecoder().decode(ciphertext)
        require(bytes.size > 12)
        return gcm(Cipher.DECRYPT_MODE, itemKey, bytes.copyOfRange(0, 12), (ITEM_AAD + name).toByteArray(), bytes.copyOfRange(12, bytes.size))
    }

    /** [value] sealed under a new item key, with that key wrapped for each device (id to public key). */
    fun sealFor(name: String, value: ByteArray, devices: Map<String, ByteArray>): Pair<String, Map<String, String>> {
        require(value.size <= MAX_VALUE && validName(name) && devices.isNotEmpty())
        val key = newItemKey()
        return seal(key, name, value) to devices.mapValues { wrap(key, name, it.value) }
    }

    fun openWith(name: String, ciphertext: String, wrapped: String, privateKey: ByteArray) =
        open(unwrap(wrapped, name, privateKey), name, ciphertext)

    fun b64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)
    fun fromB64(text: String): ByteArray = Base64.getDecoder().decode(text)
}
