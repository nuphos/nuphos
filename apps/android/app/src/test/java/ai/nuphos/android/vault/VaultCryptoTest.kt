package ai.nuphos.android.vault

import ai.nuphos.android.vault.VaultCrypto.fromB64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The vectors are Desktop's `crypto.test.ts`: the same bytes must open in both directions. */
class VaultCryptoTest {
    private val device = ByteArray(32) { 0x11 }
    private val itemKey = ByteArray(32) { 0x22 }

    // Made by the CLI for the private key 0x11 x 32 and the item key 0x22 x 32.
    private val cliPublic = "e06Qm75//kTEZaIgA31gjuNYl9Me+XLwf3SJLLD3PxM="
    private val cliWrapped = "DLhrFkE1hgChQy3jTc0W87HZBTGOjG0c/oUm4cAgBlvHWhJ3SaCq9zIcBSUFkR0fMWfD84axVHZj+0jveXqArLuWR5oTnwXsJd+rUT5M3Zo="
    private val cliSealed = "62kjfgR0VtLvMfSScbFoakfj5xH1qgtso2+Ads8wl1bbsnejc3W1"

    // Made here for the ephemeral key 0x33 x 32 and the nonce 0x44 x 12; Desktop's `crypto.test.ts` opens the same bytes.
    private val androidWrapped = "ew1H2TQn+DERYHgcfHM/2J+IlwrvSQ2KoO4ZpMuKGxSFyQabx7gMxLzRwnawCRvujJ4X/ZWjmqvJUV0xXwHDNFlz94dM8wZlYAX9LQSdq8A="
    private val androidSealed = "RERERERERERERERE9WfVPIdbgu/FyT9F6vHkNfvijZL1NVK5EnMG"

    @Test fun `X25519 matches RFC 7748`() {
        fun bytes(hex: String) = ByteArray(32) { hex.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        val scalar = bytes("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4")
        val point = bytes("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c")
        val expected = "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552"
        val dh = VaultCrypto::class.java.getDeclaredMethod("dh", ByteArray::class.java, ByteArray::class.java).apply { isAccessible = true }
        assertEquals(expected, (dh.invoke(VaultCrypto, scalar, point) as ByteArray).joinToString("") { "%02x".format(it) })
    }

    @Test fun `X25519 refuses low-order points`() {
        val key = VaultCrypto.generateDeviceKey()
        val zero = ByteArray(32)
        val one = ByteArray(32).also { it[0] = 1 }
        assertThrows(Exception::class.java) { VaultCrypto.wrap(itemKey, "a", zero) }
        assertThrows(Exception::class.java) { VaultCrypto.wrap(itemKey, "a", one) }
        assertThrows(Exception::class.java) { VaultCrypto.unwrap(VaultCrypto.b64(ByteArray(32) + ByteArray(48)), "a", key.privateKey) }
    }

    @Test fun `opens what the CLI wrapped and sealed`() {
        val publicKey = VaultCrypto.publicKeyFromPrivate(device)
        assertEquals(cliPublic, VaultCrypto.b64(publicKey))
        assertEquals("D19B-F3F0-8278-2C87-B783", VaultCrypto.fingerprint(publicKey))
        val key = VaultCrypto.unwrap(cliWrapped, "github-token", device)
        assertArrayEquals(itemKey, key)
        assertEquals("ghp_example", String(VaultCrypto.open(key, "github-token", cliSealed)))
    }

    @Test fun `wraps and seals the bytes Desktop opens`() {
        val ephemeralPrivate = ByteArray(32) { 0x33 }
        val ephemeral = VaultCrypto.DeviceKey(ephemeralPrivate, VaultCrypto.publicKeyFromPrivate(ephemeralPrivate))
        val to = fromB64(cliPublic)
        assertEquals(androidWrapped, VaultCrypto.wrap(itemKey, "github-token", to, ephemeral))
        assertEquals(androidSealed, VaultCrypto.seal(itemKey, "github-token", "ghp_example".toByteArray(), ByteArray(12) { 0x44 }))
    }

    @Test fun `an item round trips through a wrapped key`() {
        val key = VaultCrypto.generateDeviceKey()
        val wrapped = VaultCrypto.wrap(itemKey, "github-token", key.publicKey)
        assertEquals(32 + 32 + 16, fromB64(wrapped).size)
        assertArrayEquals(key.publicKey, VaultCrypto.publicKeyFromPrivate(key.privateKey))
        val opened = VaultCrypto.unwrap(wrapped, "github-token", key.privateKey)
        assertArrayEquals(itemKey, opened)
        assertEquals("v", String(VaultCrypto.open(opened, "github-token", VaultCrypto.seal(opened, "github-token", "v".toByteArray()))))
    }

    @Test fun `a key or ciphertext moved to another name, or another device, does not open`() {
        val key = VaultCrypto.generateDeviceKey()
        val other = VaultCrypto.generateDeviceKey()
        val wrapped = VaultCrypto.wrap(itemKey, "a", key.publicKey)
        assertThrows(Exception::class.java) { VaultCrypto.unwrap(wrapped, "b", key.privateKey) }
        assertThrows(Exception::class.java) { VaultCrypto.unwrap(wrapped, "a", other.privateKey) }
        assertThrows(Exception::class.java) { VaultCrypto.open(itemKey, "b", VaultCrypto.seal(itemKey, "a", "v".toByteArray())) }
    }

    @Test fun `a name cannot leave its path segment`() {
        assertTrue(VaultCrypto.validName("github.token-2"))
        for (bad in listOf("", ".", "..", "-x", "a/b", "a b", "a".repeat(129))) assertFalse(bad, VaultCrypto.validName(bad))
    }
}
