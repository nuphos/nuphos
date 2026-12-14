package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Synthetic transport only: a team the account was removed from, or that was deleted, refuses the
 * list polls with 403. The store reads the memberships again and moves to a team it still has, as iOS does.
 */
@RunWith(AndroidJUnit4::class)
class RemovedTeamFixtureDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-removed-team"
    private val teamA = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Team A")
    private val teamB = Team("bbbbbbbbbbbbbbbbbbbbbbbb", "Team B")
    /** The teams the server lists, set before the store reads them; team A refuses its lists either way. */
    private var listed = emptyList<Team>()
    private val teamReads = CopyOnWriteArrayList<Long>()
    private val listReads = CopyOnWriteArrayList<String>()
    private lateinit var store: AgentStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun team(t: Team) = """{"id":"${t.id}","name":"${t.name}"}"""

    private val context = object : ContextWrapper(inst.targetContext) {
        override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("removed-team-fixture", mode)
    }

    @Before fun before() {
        context.getSharedPreferences("", Context.MODE_PRIVATE).edit().clear().commit()
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            var code = 200
            val body = when {
                path.endsWith("/teams") -> {
                    teamReads += System.nanoTime()
                    """{"teams":[${listed.joinToString(",", transform = ::team)}]}"""
                }
                path.endsWith("/agent/conversations") -> {
                    val teamId = request.url.queryParameter("teamId").orEmpty()
                    listReads += teamId
                    if (teamId == teamA.id) {
                        code = 403
                        """{"error":{"code":"forbidden","message":"You are not a member of this team"}}"""
                    } else """{"conversations":[{"sessionId":"b-chat","teamId":"$teamId","title":"Team B chat"}],"hasMore":false}"""
                }
                else -> { code = 404; "{}" }
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
    }

    /** Showing A starts the first read at once, so the server's teams are set first. */
    private fun start(server: List<Team>) {
        listed = server
        inst.runOnMainSync {
            savedAccess = access().value
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            // The device last read A and B, and showed A.
            assertTrue(store.acceptMemberships(listOf(teamA, teamB), teamA.id))
        }
    }

    @After fun after() {
        if (::store.isInitialized) inst.runOnMainSync {
            store.disposeForConsent()
            access().value = savedAccess
        }
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun onMain(block: suspend AgentStore.() -> Unit) = runBlocking(Dispatchers.Main) { store.block() }

    private fun selected(): String? { var id: String? = null; inst.runOnMainSync { id = store.selectedTeam?.id }; return id }

    private fun waitFor(millis: Long, condition: () -> Boolean): Boolean {
        val end = System.currentTimeMillis() + millis
        while (System.currentTimeMillis() < end) { if (condition()) return true; Thread.sleep(100) }
        return condition()
    }

    @Test fun aRefusedHistoryReadMovesToATeamStillListed() {
        start(listOf(teamB))
        onMain { reload() }
        waitFor(10_000) { selected() == teamB.id }
        assertEquals("The store stayed on the team that refuses its lists", teamB.id, selected())
        assertEquals("The memberships were read once", 1, teamReads.size)
        val before = listReads.count { it == teamA.id }
        onMain { reload(); loadChannels() }
        assertEquals("The store read the refusing team again after moving", before, listReads.count { it == teamA.id })
    }

    @Test fun aRefusedChatsReadMovesToATeamStillListed() {
        start(listOf(teamB))
        onMain { loadChannels() }
        waitFor(10_000) { selected() == teamB.id }
        assertEquals("The store stayed on the team that refuses its lists", teamB.id, selected())
        assertEquals("The memberships were read once", 1, teamReads.size)
    }

    @Test fun aRefusalFromATeamStillListedReadsTheMembershipsOnceIn30Seconds() {
        start(listOf(teamA, teamB))
        val end = System.currentTimeMillis() + 8_000
        while (System.currentTimeMillis() < end) { onMain { reload(); loadChannels() }; Thread.sleep(500) }
        Thread.sleep(2_000)
        assertEquals("The store left a team the server still lists", teamA.id, selected())
        assertEquals("The memberships were read more than once in 30 s", 1, teamReads.size)
    }
}
