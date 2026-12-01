package ai.nuphos.android.notifications

import org.junit.Assert.*
import org.junit.Test

class ComputerAlertTest {
    private fun push(collapseId: String?) = buildMap {
        put("kind", "computer"); put("computerId", "mac-1"); put("title", "Mac")
        if (collapseId != null) put("collapseId", collapseId)
    }

    @Test fun eachSignOutIsItsOwnAlertAndPresenceIsOne() {
        val codex = LocalNotifications.computerAlert(push("computer:mac-1:signed_out:codex"))
        val claude = LocalNotifications.computerAlert(push("computer:mac-1:signed_out:claude-code"))
        val online = LocalNotifications.computerAlert(push("computer:mac-1"))
        val offline = LocalNotifications.computerAlert(push("computer:mac-1"))
        assertEquals(3, setOf(codex, claude, online).size)
        assertEquals(online, offline)
    }

    @Test fun anOlderBackendStillGetsOneAlertPerComputer() {
        assertEquals("mac-1", LocalNotifications.computerAlert(push(null)))
        assertNull(LocalNotifications.computerAlert(mapOf("kind" to "computer")))
    }
}
