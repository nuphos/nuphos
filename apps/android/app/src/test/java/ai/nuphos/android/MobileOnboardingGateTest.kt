package ai.nuphos.android

import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.MobileOnboardingGate
import ai.nuphos.android.session.MobileOnboardingGate.Decision
import ai.nuphos.android.session.MobileOnboardingSwitch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Who is taken through the mobile onboarding after sign-in (#5679): only an account in no workspace
 * with no pending invitation, never one whose teams could not be read. As iOS MobileOnboardingGateTests.
 */
class MobileOnboardingGateTest {
    private val team = Team(id = "t1", name = "Pied Piper", isOwner = true)
    private val member = Team(id = "t2", name = "Hooli", isOwner = false, role = "EDITOR")
    private val cloud = BackendOrigin.DEFAULT
    private val selfHosted = "https://nuphos.example.com"

    @Test fun decidesAsIos() {
        assertEquals("A new account (no workspace, no invitation) is onboarded",
            Decision.Onboard, MobileOnboardingGate.decide(emptyList(), 0))
        assertEquals("An owner of a workspace goes Home and is never asked again",
            Decision.Home(settle = true), MobileOnboardingGate.decide(listOf(team), 0))
        assertEquals("A member of someone else's workspace goes Home and is settled",
            Decision.Home(settle = true), MobileOnboardingGate.decide(listOf(member), 2))
        assertEquals("An invited account goes Home to answer the invitation, and is checked again later",
            Decision.Home(settle = false), MobileOnboardingGate.decide(emptyList(), 1))
        assertEquals("Teams that could not be read go Home, unsettled",
            Decision.Home(settle = false), MobileOnboardingGate.decide(null, 0))
        assertEquals("Invitations that could not be read count as none, as on Desktop",
            Decision.Onboard, MobileOnboardingGate.decide(emptyList(), null))
        assertEquals("Offline goes Home, unsettled",
            Decision.Home(settle = false), MobileOnboardingGate.decide(null, null))
    }

    @Test fun knownWithoutNetwork() {
        fun known(enabled: Boolean = true, origin: String = cloud, anyServer: Boolean = false, settled: Boolean = false, cached: Boolean = false) =
            MobileOnboardingGate.known(enabled, origin, anyServer, settled, cached)
        assertEquals("The entry off goes Home, unsettled", Decision.Home(settle = false), known(enabled = false))
        assertEquals("Only Nuphos Cloud is onboarded by default", Decision.Home(settle = false), known(origin = selfHosted))
        assertNull("A launcher can let another server stand in", known(origin = selfHosted, anyServer = true))
        assertEquals("A settled account goes Home", Decision.Home(settle = false), known(settled = true))
        assertEquals("A workspace seen last launch settles the account", Decision.Home(settle = true), known(cached = true))
        assertNull("A new Cloud account is checked", known())
    }

    @Test fun theEntryIsOnInEveryBuildButOnlyDebugReadsExtras() {
        assertTrue("Debug builds have the entry", MobileOnboardingSwitch.entryEnabled(debug = true))
        assertTrue("Release builds have the entry now the tour has its claim page", MobileOnboardingSwitch.entryEnabled(debug = false))
        assertTrue(MobileOnboardingSwitch.anyServer("1", debug = true))
        assertTrue(MobileOnboardingSwitch.anyServer("true", debug = true))
        assertFalse(MobileOnboardingSwitch.anyServer(null, debug = true))
        assertFalse(MobileOnboardingSwitch.anyServer("0", debug = true))
        assertFalse("Release builds read no extras", MobileOnboardingSwitch.anyServer("1", debug = false))
        assertEquals(1, MobileOnboardingSwitch.tourPage(1, debug = true))
        assertNull(MobileOnboardingSwitch.tourPage(-1, debug = true))
        assertNull(MobileOnboardingSwitch.tourPage(null, debug = true))
        assertNull("Release builds read no extras", MobileOnboardingSwitch.tourPage(1, debug = false))
        val walk = ai.nuphos.android.session.ClaimWalk(naming = true, create = true)
        MobileOnboardingSwitch.capture("1", 4, walk, debug = false)
        assertFalse(MobileOnboardingSwitch.anyServer)
        assertNull(MobileOnboardingSwitch.tourPage)
        assertEquals("Release builds never walk the claim page", ai.nuphos.android.session.ClaimWalk(), MobileOnboardingSwitch.claimWalk)
        MobileOnboardingSwitch.capture("1", 4, walk, debug = true)
        assertEquals(walk, MobileOnboardingSwitch.claimWalk)
        MobileOnboardingSwitch.capture(null, null, debug = true)
    }

    @Test fun accountsAreUniquePerServerAndUser() {
        val account = MobileOnboardingGate.account(cloud, "u1")
        assertNotEquals("The same user on another server is another account", account, MobileOnboardingGate.account(selfHosted, "u1"))
        assertNotEquals("Another user is another account", account, MobileOnboardingGate.account(cloud, "u2"))
    }

    @Test fun settlingIsRemembered() {
        var stored = emptySet<String>()
        var writes = 0
        val settled = MobileOnboardingGate.Settled(object : MobileOnboardingGate.Settled.Store {
            override fun read() = stored
            override fun write(accounts: Set<String>) { stored = accounts; writes++ }
        })
        val account = MobileOnboardingGate.account(cloud, "u1")
        assertFalse("A fresh install has settled nobody", settled.contains(account))
        settled.settle(account)
        settled.settle(account)
        assertTrue("Settling is remembered", settled.contains(account))
        assertEquals("Settling twice keeps one entry", setOf(account), stored)
        assertEquals("Settling twice writes once", 1, writes)
        assertFalse("Settling one account leaves the others", settled.contains(MobileOnboardingGate.account(cloud, "u2")))
    }
}
