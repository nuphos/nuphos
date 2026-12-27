package ai.nuphos.android

import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import android.content.Context
import android.content.ContextWrapper
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** The task list reads every page of the user's own agents, then of those shared with them. */
@RunWith(AndroidJUnit4::class)
class ConversationPagingDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val team = Team(id = "team-paging", name = "Synthetic")
    @Volatile private var sharedFails = false
    private val backend = FakeBackend { _, target ->
        if (!target.startsWith("agent/conversations") || "archived=exclude" !in target) return@FakeBackend 200 to """{"conversations":[]}"""
        val scope = if ("scope=shared" in target) "shared" else "mine"
        val second = "cursor=next" in target
        if (scope == "shared" && sharedFails) return@FakeBackend 500 to "{}"
        val id = "$scope-${if (second) 2 else 1}"
        200 to """{"conversations":[{"sessionId":"$id","title":"$id"}],"hasMore":${!second}""" +
            (if (second) "}" else ""","nextCursor":"next"}""")
    }
    private val prefix = "paging_${UUID.randomUUID().toString().take(8)}_"
    private lateinit var store: AgentStore
    private var savedAccess: Any? = null

    @Suppress("UNCHECKED_CAST")
    private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences(prefix + name, mode)
        }
        inst.runOnMainSync {
            savedAccess = access().value
            AiAccess.activate(backend.token); AiAccess.grant(backend.token)
            store = AgentStore(backend.token, context).also { it.acceptMemberships(listOf(team), team.id) }
        }
    }

    @After fun after() {
        backend.close()
        inst.runOnMainSync {
            store.disposeForConsent()
            access().value = savedAccess
        }
    }

    private fun ids() = store.conversations.map { it.sessionId }.sorted()

    @Test fun reloadReadsEveryPageOfBothScopes() = runBlocking(Dispatchers.Main) {
        store.reload()
        assertEquals(listOf("mine-1", "mine-2", "shared-1", "shared-2"), ids())
        assertFalse(store.hasMore)
    }

    @Test fun aRefreshThatFailsOnSharedKeepsTheSharedRowsShown() = runBlocking(Dispatchers.Main) {
        store.reload()
        sharedFails = true
        store.reload()
        assertEquals(listOf("mine-1", "mine-2", "shared-1", "shared-2"), ids())
        assertTrue(store.hasMore)
    }

    @Test fun aFailedFirstSharedPageKeepsMineAndLoadMoreRetriesIt() = runBlocking(Dispatchers.Main) {
        sharedFails = true
        store.reload()
        assertEquals(listOf("mine-1", "mine-2"), ids())
        assertTrue(store.hasMore)
        sharedFails = false
        store.loadMore()
        store.loadMore()
        assertEquals(listOf("mine-1", "mine-2", "shared-1", "shared-2"), ids())
        assertFalse(store.hasMore)
    }
}
