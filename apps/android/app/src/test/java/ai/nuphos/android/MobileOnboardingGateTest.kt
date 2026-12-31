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

    /** Claiming the free computer makes the team, so a claim left before the first Bot comes back to it. */
    @Test fun anUnfinishedClaimIsResumedAsIos() {
        assertEquals("A claim left before the first Bot returns to the onboarding instead of an empty Home",
            Decision.Resume, MobileOnboardingGate.decide(listOf(team), 0, claiming = true, hasBot = false))
        assertEquals("Another team or an invitation does not end an unfinished claim",
            Decision.Resume, MobileOnboardingGate.decide(listOf(member, team), 1, claiming = true, hasBot = false))
        assertEquals("A claim whose Bot was made goes Home and is settled",
            Decision.Home(settle = true), MobileOnboardingGate.decide(listOf(team), 0, claiming = true, hasBot = true))
        assertEquals("Bots that could not be read go Home, and are asked for again next launch",
            Decision.Home(settle = false), MobileOnboardingGate.decide(listOf(team), 0, claiming = true, hasBot = null))
        assertEquals("A claim that never made its team starts the onboarding again",
            Decision.Onboard, MobileOnboardingGate.decide(emptyList(), 0, claiming = true))
        assertEquals("Someone else's team is not the one the claim made",
            Decision.Home(settle = true), MobileOnboardingGate.decide(listOf(member), 0, claiming = true))
        assertEquals("Offline during a claim goes Home, unsettled",
            Decision.Home(settle = false), MobileOnboardingGate.decide(null, 0, claiming = true))
        assertEquals("A team with no Bot and no claim on this device stays Home",
            Decision.Home(settle = true), MobileOnboardingGate.decide(listOf(team), 0, claiming = false, hasBot = false))
    }

    @Test fun knownWithoutNetwork() {
        fun known(enabled: Boolean = true, origin: String = cloud, anyServer: Boolean = false, settled: Boolean = false, claiming: Boolean = false, cached: Boolean = false) =
            MobileOnboardingGate.known(enabled, origin, anyServer, settled, claiming, cached)
        assertEquals("The entry off goes Home, unsettled", Decision.Home(settle = false), known(enabled = false))
        assertEquals("Only Nuphos Cloud is onboarded by default", Decision.Home(settle = false), known(origin = selfHosted))
        assertNull("A launcher can let another server stand in", known(origin = selfHosted, anyServer = true))
        assertEquals("A settled account goes Home", Decision.Home(settle = false), known(settled = true))
        assertEquals("A workspace seen last launch settles the account", Decision.Home(settle = true), known(cached = true))
        assertNull("A claim left halfway is checked, even with a workspace seen last launch", known(claiming = true, cached = true))
        assertEquals("A settled account goes Home whatever it claimed", Decision.Home(settle = false), known(settled = true, claiming = true))
        assertNull("A new Cloud account is checked", known())
    }

    @Test fun onlyDebugReadsExtras() {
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
        val store = MemoryStore()
        val settled = MobileOnboardingGate.Settled(store, MemoryStore())
        val account = MobileOnboardingGate.account(cloud, "u1")
        assertFalse("A fresh install has settled nobody", settled.contains(account))
        settled.settle(account)
        settled.settle(account)
        assertTrue("Settling is remembered", settled.contains(account))
        assertEquals("Settling twice keeps one entry", setOf(account), store.stored)
        assertEquals("Settling twice writes once", 1, store.writes)
        assertFalse("Settling one account leaves the others", settled.contains(MobileOnboardingGate.account(cloud, "u2")))
    }

    @Test fun aStartedClaimIsRememberedUntilSettled() {
        val claims = MemoryStore()
        val settled = MobileOnboardingGate.Settled(MemoryStore(), claims)
        val account = MobileOnboardingGate.account(cloud, "u1")
        val other = MobileOnboardingGate.account(cloud, "u2")
        assertFalse("A fresh install has no claim under way", settled.isClaiming(account))
        settled.beginClaim(account)
        settled.beginClaim(account)
        settled.beginClaim(other)
        assertTrue("A started claim is remembered", settled.isClaiming(account))
        assertEquals("Claiming twice writes once", 2, claims.writes)
        assertFalse("Starting a claim settles nothing", settled.contains(account))
        settled.settle(account)
        assertFalse("Settling ends the claim, even one started twice", settled.isClaiming(account))
        assertTrue("Settling one account leaves another's claim", settled.isClaiming(other))
    }

    private class MemoryStore : MobileOnboardingGate.Settled.Store {
        var stored = emptySet<String>()
        var writes = 0
        override fun read() = stored
        override fun write(accounts: Set<String>) { stored = accounts; writes++ }
    }
}
