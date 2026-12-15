package ai.nuphos.android.model

import ai.nuphos.android.ui.members.teamCapabilityRes
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Android table is Desktop's, row for row (#6839), and each role's list splits on it. */
class TeamRoleCapabilitiesTest {
    private val desktopTable = generateSequence(File(System.getProperty("nuphos.strings")!!)) { it.parentFile }.elementAt(6)
        .resolve("desktop/src/types/team-role-capabilities.ts")

    @Test fun mirrorsTheDesktopTableInOrder() {
        val source = desktopTable.readText()
        val rows = Regex("""id: '([a-z-]+)',\s*minRole: '([A-Z]+)'""").findAll(source)
            .map { TeamRoleCapability(it.groupValues[1], it.groupValues[2]) }.toList()
        assertEquals(13, rows.size)
        assertEquals(rows, TEAM_ROLE_CAPABILITIES)
        val order = Regex("""TEAM_ROLE_ORDER[^=]*=\s*\[([^\]]*)]""").find(source)!!.groupValues[1]
        assertEquals(Regex("'([A-Z]+)'").findAll(order).map { it.groupValues[1] }.toList(), TEAM_ROLE_ORDER)
    }

    @Test fun eachRoleCanDoWhatTheRolesBelowItCan() {
        val viewer = roleCapabilities("VIEWER")
        // A Viewer can query the team's databases read-only, but not use its credentials.
        assertEquals(listOf("view-team", "chat", "query-databases"), viewer.can.map { it.id })
        assertEquals(10, viewer.cannot.size)
        val editor = roleCapabilities("EDITOR")
        assertTrue(editor.can.containsAll(viewer.can))
        assertEquals(listOf("connect-integrations", "manage-members", "manage-team-settings"), editor.cannot.map { it.id })
        val administrator = roleCapabilities("ADMINISTRATOR")
        assertEquals(TEAM_ROLE_CAPABILITIES, administrator.can)
        assertTrue(administrator.cannot.isEmpty())
    }

    @Test fun aRoleTheAppDoesNotKnowReachesNothing() {
        assertTrue(roleCapabilities("OWNER").can.isEmpty())
        assertTrue(roleCapabilities(null).can.isEmpty())
        assertFalse(roleReaches(null, "VIEWER"))
    }

    @Test fun everyRowHasWords() {
        assertEquals(TEAM_ROLE_CAPABILITIES.size, TEAM_ROLE_CAPABILITIES.map { teamCapabilityRes(it.id) }.toSet().size)
    }
}
