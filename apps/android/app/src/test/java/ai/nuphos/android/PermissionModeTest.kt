package ai.nuphos.android

import ai.nuphos.android.model.PermissionMode
import org.junit.Assert.assertEquals
import org.junit.Test

class PermissionModeTest {
    @Test fun newConversationsStartInFullAccessUntilAPickIsStored() {
        assertEquals(PermissionMode.Bypass, PermissionMode.from(null))
    }

    @Test fun aStoredPickIsKept() {
        PermissionMode.entries.forEach { assertEquals(it, PermissionMode.from(it.raw)) }
    }

    @Test fun anUnknownStoredPickIsAutoMode() {
        assertEquals(PermissionMode.Auto, PermissionMode.from("something-else"))
    }
}
