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
import java.time.Instant
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * #5752, synthetic Bots only: a launch from the device's lists shows the pinned Bots on the shelf
 * and leaves them out of the list, before any favorites read. No server is involved.
 */
@RunWith(AndroidJUnit4::class)
class LaunchPinsFixtureDeviceTest {
    private class Memory : LaunchLists.Store {
        val values = linkedMapOf<String, String>()
        override fun read(key: String) = values[key]
        override fun write(key: String, value: String?) { if (value == null) values.remove(key) else values[key] = value }
        override fun keys() = values.keys.toSet()
    }

    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-launch-pins"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private var store: AgentStore? = null
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun bot(id: String, minute: Int) = AgentConversation(
        sessionId = id, teamId = team.id, title = id, avatar = "02-leonardo",
        lastActiveAt = Instant.parse("2026-11-01T00:%02d:00Z".format(minute)),
    )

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

    @Test fun aLaunchShowsThePinsTheDeviceKept() {
        val lists = LaunchLists(Memory())
        lists.remember(token, LaunchLists.Lists(team, channels = emptyList(),
            bots = listOf(bot("bot-echo", 5), bot("bot-docs", 4), bot("bot-atlas", 3), bot("bot-billing", 2)),
            pins = listOf("bot-billing", "bot-docs")))
        val context = object : ContextWrapper(inst.targetContext) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("launch-pins-fixture-$name", mode)
        }
        inst.runOnMainSync {
            val launched = AgentStore(token, context, launchLists = lists).also { store = it }
            assertEquals(listOf("bot-billing", "bot-docs"), launched.pins.map { it.sessionId })
            assertEquals(listOf("bot-echo", "bot-atlas"), launched.listedBots.map { it.sessionId })
        }
    }
}
