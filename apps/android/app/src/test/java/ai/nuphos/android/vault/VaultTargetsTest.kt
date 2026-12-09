package ai.nuphos.android.vault

import ai.nuphos.android.data.VaultDevice
import ai.nuphos.android.ui.vault.vaultTargets
import org.junit.Assert.assertEquals
import org.junit.Test

class VaultTargetsTest {
    private val devices = listOf(
        VaultDevice("me", "Phone", "k1", "enrolled", computer = false),
        VaultDevice("tablet", "Tablet", "k2", "enrolled", computer = false),
        VaultDevice("mac", "Mac", "k3", "enrolled", computer = true),
        VaultDevice("new", "Laptop", "k4", "pending", computer = false),
    )

    @Test fun `a new item goes to the enrolled personal devices only`() {
        assertEquals(listOf("me", "tablet"), vaultTargets(devices, isNew = true, existing = emptyList()).map { it.id })
    }

    @Test fun `an edit keeps the enrolled devices the item had`() {
        assertEquals(listOf("me", "mac"), vaultTargets(devices, isNew = false, existing = listOf("me", "mac", "new", "gone")).map { it.id })
    }

    @Test fun `an edit never widens to every enrolled device`() {
        assertEquals(emptyList<String>(), vaultTargets(devices, isNew = false, existing = emptyList()).map { it.id })
    }
}
