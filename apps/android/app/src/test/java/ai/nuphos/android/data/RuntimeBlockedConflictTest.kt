package ai.nuphos.android.data

import org.junit.Assert.*
import org.junit.Test

class RuntimeBlockedConflictTest {
    @Test fun aBlockedRuntimeIsSaidForAPhoneAndOffersSwitch() {
        for (code in listOf("runtime_login_required", "runtime_disabled", "runtime_not_found", "runtime_offline")) {
            // The server's text names the desktop's settings; the phone says its own.
            val conflict = AgentChatApi.conflict(409, """{"error":{"code":"$code","message":"Enable it in Settings → Agent."}}""")
            assertTrue(conflict is AgentChatApi.Conflict.RuntimeBlocked)
            assertFalse(conflict.message!!.contains("Settings"))
        }
    }

    @Test fun aSignedOutRuntimeIsSignedInFromTheRuntimesPageNotOnlyOnItsComputer() {
        // Those who manage a computer sign its runtime in from the phone's Runtimes page too (#5878).
        val conflict = AgentChatApi.conflict(409, """{"error":{"code":"runtime_login_required","message":"Signed out."}}""")
        val text = conflict.message!!
        assertTrue(text, text.contains("Runtimes page"))
        assertFalse(text, text.contains("on the computer"))
    }

    @Test fun onlyASignedOutAgentOffersAnAsk() {
        val conflict = AgentChatApi.conflict(409, """{"error":{"code":"runtime_login_required","message":"Signed out."}}""")
        assertTrue((conflict as AgentChatApi.Conflict.RuntimeBlocked).signedOut)
        val offline = AgentChatApi.conflict(409, """{"error":{"code":"runtime_offline","message":"Offline."}}""")
        assertFalse((offline as AgentChatApi.Conflict.RuntimeBlocked).signedOut)
    }

    @Test fun asksWhoeverCanSignTheAgentIn() {
        // #6055: the computer's access decides, as on the Runtimes page, whoever the runtime id names.
        val runtime = "local_u2_dev1_claude-code"
        val runtimes = listOf(AgentRuntime(runtime, "claude-code", "Claude Code", "active", "local", local = RuntimeHost("dev1", "Studio Mac", true)))
        fun devices(access: String) = listOf(RuntimeDevice("dev1", "Studio Mac", true, null, "unavailable", null, null, null, access = access))
        fun ask(devices: List<RuntimeDevice>?, catalog: List<AgentRuntime>? = runtimes, administrator: Boolean = false) =
            AgentChatApi.signInAsk(runtime, catalog, devices, administrator)
        assertNull(ask(devices("owner")))
        assertNull("Someone who manages the computer signs it in, though its id names the owner", ask(devices("manage")))
        assertNull("Whoever it is shared with signs it in (#7535)", ask(devices("use")))
        assertEquals("A team role grants nothing on a computer", "Ask owner", ask(emptyList(), administrator = true))
        assertEquals("Devices not read yet: not manageable", "Ask owner", ask(null))
        assertEquals("A computer the device list does not have", "Ask owner", ask(emptyList()))
        assertEquals("A runtime the catalog does not list", "Ask owner", ask(devices("manage"), catalog = null))
        assertEquals("Ask an administrator", AgentChatApi.signInAsk("rt_team", runtimes, null, isAdministrator = false))
        assertNull(AgentChatApi.signInAsk("rt_team", runtimes, null, isAdministrator = true))
        assertNull(AgentChatApi.signInAsk(null, runtimes, null, isAdministrator = false))
    }

    @Test fun otherErrorsKeepTheServerText() {
        val conflict = AgentChatApi.conflict(409, """{"error":{"code":"runtime_busy","message":"Busy."}}""")
        assertEquals("Busy.", conflict.message)
        assertFalse(conflict is AgentChatApi.Conflict.RuntimeBlocked)
    }

    @Test fun theRefusedMessageAsksWhoeverCanSignIn() {
        // #6055: a send the signed-out agent refused shows as the Not sent bubble, in place of the error line, so it asks there.
        val runtime = "local_u2_dev1_claude-code"
        val runtimes = listOf(AgentRuntime(runtime, "claude-code", "Claude Code", "active", "local", local = RuntimeHost("dev1", "Studio Mac", true)))
        val refused = ai.nuphos.android.model.ChatRow.Failed("Summarize the merged changes", "Signed out.")
        fun ask(access: String, signedOut: Boolean = true) = AgentChatApi.signInAsk(refused, signedOut, runtime, runtimes,
            listOf(RuntimeDevice("dev1", "Studio Mac", true, null, "unavailable", null, null, null, access = access)), isAdministrator = false)
        assertNull("Someone who manages the computer signs it in", ask("manage"))
        assertNull("Whoever it is shared with signs it in (#7535)", ask("use"))
        assertNull("Refused for another reason", ask("use", signedOut = false))
    }
}
