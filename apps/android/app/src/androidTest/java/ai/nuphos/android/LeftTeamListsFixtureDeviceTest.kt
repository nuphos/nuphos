package ai.nuphos.android

import android.content.ContextWrapper
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.LaunchLists
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.time.Instant

/** Leaving a team drops the lists the device kept for it, so a restart cannot show them. Synthetic data, no server. */
@RunWith(AndroidJUnit4::class)
class LeftTeamListsFixtureDeviceTest {
    private class Memory : LaunchLists.Store {
        val values = linkedMapOf<String, String>()
        override fun read(key: String) = values[key]
        override fun write(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
        override fun keys() = values.keys.toSet()
    }

    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-left-team-lists"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val other = Team("bbbbbbbbbbbbbbbbbbbbbbbb", "Fixture B")
    private var store: AgentStore? = null
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        inst.runOnMainSync {
            savedAccess = access().value
            AiAccess.activate(token); AiAccess.grant(token)
        }
    }

    @After fun after() {
        inst.runOnMainSync {
            store?.disposeForConsent()
            access().value = savedAccess
        }
    }

    @Test fun leavingTheCachedTeamForgetsItsLists() {
        val lists = LaunchLists(Memory())
        lists.remember(token, LaunchLists.Lists(team, conversations = listOf(AgentConversation(
            sessionId = "cached-task", teamId = team.id, title = "Plan the launch", isOwner = true,
            lastActiveAt = Instant.parse("2026-11-01T00:00:00Z"),
        ))))
        val context = object : ContextWrapper(inst.targetContext) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("left-team-lists-fixture-$name", mode)
        }
        inst.runOnMainSync {
            val launched = AgentStore(token, context, launchLists = lists).also { store = it }
            assertEquals(team.id, launched.selectedTeam?.id)
            assertNotNull(lists.read(token))
            launched.acceptMemberships(listOf(other), null)
            assertNull(launched.selectedTeam)
            assertNull(lists.read(token))
        }
    }
}
