package ai.nuphos.android.vault

import ai.nuphos.android.data.VaultDevice
import ai.nuphos.android.ui.vault.UncomparedDevice
import ai.nuphos.android.ui.vault.leftOut
import ai.nuphos.android.ui.vault.vaultTargets
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class VaultTargetsTest {
    private val devices = listOf(
        VaultDevice("me", "Phone", "k1", "enrolled", computer = false),
        VaultDevice("tablet", "Tablet", "k2", "enrolled", computer = false),
        VaultDevice("mac", "Mac", "k3", "enrolled", computer = true),
        VaultDevice("new", "Laptop", "k4", "pending", computer = false),
        VaultDevice("old", "Watch", "k5", "enrolled"),
    )
    private val me = VaultDeviceId("me", "k1", mapOf("tablet" to "k2", "mac" to "k3", "new" to "k4", "old" to "k5"))

    private fun targets(isNew: Boolean, existing: List<String> = emptyList(), me: VaultDeviceId = this.me, devices: List<VaultDevice> = this.devices) =
        vaultTargets(devices, me, isNew, existing).map { it.id }

    @Test fun `a new item goes to the enrolled devices that are not computers`() {
        assertEquals(listOf("me", "tablet", "old"), targets(isNew = true))
    }

    @Test fun `an edit keeps the enrolled devices the item had`() {
        assertEquals(listOf("me", "mac"), targets(isNew = false, existing = listOf("me", "mac", "new", "gone")))
    }

    @Test fun `an edit never widens to every enrolled device`() {
        assertEquals(emptyList<String>(), targets(isNew = false))
    }

    @Test fun `a new item leaves out a device whose key was not compared here`() {
        assertEquals(listOf("me"), targets(isNew = true, me = VaultDeviceId("me", "k1", mapOf("tablet" to "other"))))
    }

    @Test fun `an edit is refused while the item is shared with a device not compared here`() {
        val e = assertThrows(UncomparedDevice::class.java) {
            targets(isNew = false, existing = listOf("me", "mac"), me = VaultDeviceId("me", "k1", mapOf("mac" to "other")))
        }
        assertEquals("Mac", e.device)
    }

    @Test fun `this phone uses the key it holds, whatever the list says`() {
        val listed = listOf(VaultDevice("me", "Phone", "other", "enrolled", computer = false))
        assertEquals(listOf("k1"), vaultTargets(listed, me, isNew = true, existing = emptyList()).map { it.publicKey })
    }

    @Test fun `only a compared device is listed as in the vault`() {
        val seen = VaultDeviceId("me", "k1", mapOf("tablet" to "k2", "mac" to "other")).compared(devices)
        assertEquals(listOf("me", "tablet"), seen.filter { it.enrolled }.map { it.id })
    }

    @Test fun `a new item names every device it leaves out but computers`() {
        val compared = VaultDeviceId("me", "k1", mapOf("old" to "k5", "tablet" to "other")).compared(devices)
        assertEquals(listOf("Tablet", "Laptop"), leftOut(compared).map { it.name })
    }

    @Test fun `a compared device that left the vault is found`() {
        assertEquals(listOf("mac", "old"), me.gone(devices.filter { it.id != "mac" && it.id != "old" }))
    }

    @Test fun `compared keys are kept after the sealed key and forgotten one by one`() {
        val stored = listOf("me", "k1", "sealed")
        assertEquals(emptyMap<String, String>(), VaultDeviceId.parse(stored).trusted)
        val two = VaultDeviceId.trust(VaultDeviceId.trust(stored, "mac", "k3"), "tablet", "k2")
        assertEquals(stored, two.take(3))
        assertEquals(mapOf("mac" to "k3", "tablet" to "k2"), VaultDeviceId.parse(two).trusted)
        assertEquals(mapOf("mac" to "k9"), VaultDeviceId.parse(VaultDeviceId.trust(VaultDeviceId.trust(two, "mac", "k9"), "tablet", null)).trusted)
        assertThrows(IllegalArgumentException::class.java) { VaultDeviceId.trust(stored, "mac\ntablet", "k3") }
    }
}
