package ai.nuphos.android.notifications

import org.junit.Assert.*
import org.junit.Test

class ComputerAlertTest {
    private fun id(collapseId: String?) = LocalNotifications.computerAlertId("mac-1", collapseId)

    @Test fun eachSignOutIsItsOwnAlert() {
        val codex = id("computer:mac-1:signed_out:codex")
        val claude = id("computer:mac-1:signed_out:claude-code")
        assertEquals(3, setOf(codex, claude, id("computer:mac-1")).size)
    }

    @Test fun presenceKeepsTheComputersId() {
        // Alerts already shown, and those from an older backend with no collapse ID, use this ID.
        assertEquals("mac-1".hashCode(), id("computer:mac-1"))
        assertEquals("mac-1".hashCode(), id(null))
        assertEquals("mac-1".hashCode(), id("computer:mac-2:signed_out:codex"))
    }
}
