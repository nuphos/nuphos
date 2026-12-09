package ai.nuphos.android.vault

import ai.nuphos.android.data.VaultDevice
import ai.nuphos.android.ui.vault.vaultTargets
import org.junit.Assert.assertEquals
import org.junit.Test

class VaultTargetsTest {
    private val devices = listOf(
        VaultDevice("me", "Phone", "k1", "enrolled"),
        VaultDevice("mac", "Mac", "k2", "enrolled"),
        VaultDevice("new", "Tablet", "k3", "pending"),
    )

    @Test fun `a new item is for this phone alone`() {
        assertEquals(listOf("me"), vaultTargets(devices, "me", isNew = true, existing = emptyList()).map { it.id })
    }

    @Test fun `an edit keeps the enrolled devices the item had`() {
        assertEquals(listOf("me", "mac"), vaultTargets(devices, "me", isNew = false, existing = listOf("me", "mac", "new", "gone")).map { it.id })
    }

    @Test fun `an edit never widens to every enrolled device`() {
        assertEquals(emptyList<String>(), vaultTargets(devices, "me", isNew = false, existing = emptyList()).map { it.id })
    }
}
