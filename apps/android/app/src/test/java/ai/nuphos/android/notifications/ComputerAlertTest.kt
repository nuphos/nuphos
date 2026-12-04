package ai.nuphos.android.notifications

import org.junit.Assert.*
import org.junit.Test

/** #5529: computer alerts replace one another by the backend's collapse ID, as on iOS. */
class ComputerAlertTest {
    private fun alert(collapseId: String?, computerId: String = "mac-1") =
        requireNotNull(ComputerAlert.from(mapOf("computerId" to computerId, "title" to "Title", "body" to "Body") +
            (collapseId?.let { mapOf("collapseId" to it) } ?: emptyMap())))

    @Test fun eachAgentsSignOutKeepsItsOwnNotification() {
        val codex = alert("computer:mac-1:signed_out:codex").notificationId
        val claude = alert("computer:mac-1:signed_out:claude-code").notificationId
        val presence = alert("computer:mac-1").notificationId
        assertEquals(3, setOf(codex, claude, presence).size)
        assertEquals(codex, alert("computer:mac-1:signed_out:codex").notificationId)
    }

    @Test fun onlineAndOfflineShareOneNotificationWithOlderBackends() {
        val legacy = "mac-1".hashCode()
        assertEquals(legacy, alert("computer:mac-1").notificationId)
        assertEquals(legacy, alert(null).notificationId)
    }

    @Test fun aCollapseIdForAnotherComputerIsIgnored() {
        assertEquals("mac-1".hashCode(), alert("computer:mac-2:signed_out:codex").notificationId)
    }

    @Test fun parsesTheFcmData() {
        assertEquals(ComputerAlert("mac-1", "Title", "Body", "computer:mac-1:signed_out:codex"),
            alert("computer:mac-1:signed_out:codex"))
        assertNull(ComputerAlert.from(mapOf("title" to "Title")))
        assertNull(ComputerAlert.from(mapOf("computerId" to "mac-1")))
        assertEquals("", ComputerAlert.from(mapOf("computerId" to "mac-1", "title" to "Title"))?.body)
    }
}
