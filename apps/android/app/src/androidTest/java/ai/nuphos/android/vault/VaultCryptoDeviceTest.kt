package ai.nuphos.android.vault

import ai.nuphos.android.vault.VaultCrypto.fromB64
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import androidx.test.ext.junit.runners.AndroidJUnit4

/** The same vectors on a device: Tink’s X25519 and the JCA ciphers must give the bytes Desktop and the CLI do. */
@RunWith(AndroidJUnit4::class)
class VaultCryptoDeviceTest {
    private val device = ByteArray(32) { 0x11 }
    private val itemKey = ByteArray(32) { 0x22 }

    // Made by the CLI for the private key 0x11 x 32 and the item key 0x22 x 32.
    private val cliPublic = "e06Qm75//kTEZaIgA31gjuNYl9Me+XLwf3SJLLD3PxM="
    private val cliWrapped = "DLhrFkE1hgChQy3jTc0W87HZBTGOjG0c/oUm4cAgBlvHWhJ3SaCq9zIcBSUFkR0fMWfD84axVHZj+0jveXqArLuWR5oTnwXsJd+rUT5M3Zo="
    private val cliSealed = "62kjfgR0VtLvMfSScbFoakfj5xH1qgtso2+Ads8wl1bbsnejc3W1"

    // Made here for the ephemeral key 0x33 x 32 and the nonce 0x44 x 12; Desktop's `crypto.test.ts` opens the same bytes.
    private val androidWrapped = "ew1H2TQn+DERYHgcfHM/2J+IlwrvSQ2KoO4ZpMuKGxSFyQabx7gMxLzRwnawCRvujJ4X/ZWjmqvJUV0xXwHDNFlz94dM8wZlYAX9LQSdq8A="
    private val androidSealed = "RERERERERERERERE9WfVPIdbgu/FyT9F6vHkNfvijZL1NVK5EnMG"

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
        val (sealed, wrapped) = VaultCrypto.sealFor("a", "v".toByteArray(), mapOf("d" to key.publicKey))
        assertEquals("v", String(VaultCrypto.openWith("a", sealed, wrapped.getValue("d"), key.privateKey)))
    }
}
