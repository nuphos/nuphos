package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.session.LaunchChats
import ai.nuphos.android.vault.TeamKeys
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

/** The chats kept on the device follow the memberships just read. Synthetic teams only, never a live API. */
@RunWith(AndroidJUnit4::class)
class KeptChatsMembershipFixtureDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-kept-chats"
    private val a = """{"id":"aaaaaaaaaaaaaaaaaaaaaaa1","name":"Fixture A"}"""
    private val b = """{"id":"aaaaaaaaaaaaaaaaaaaaaaa2","name":"Fixture B"}"""
    private val c = """{"id":"aaaaaaaaaaaaaaaaaaaaaaa3","name":"Fixture C"}"""
    private val bChanged = b.dropLast(1) + ""","encryption":{"state":"enabling"}}"""
    @Volatile private var teams = listOf(a, b)
    private val chats by lazy { LaunchChats.cache(inst.targetContext) }
    private lateinit var store: AgentStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private val client = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>
    private fun prefs() = inst.targetContext.getSharedPreferences("kept-chats-fixture", Context.MODE_PRIVATE)
    private val detail = Http.json.decodeFromString(AgentConversationDetail.serializer(),
        """{"title":"Kept","messages":[{"id":"p1","role":"assistant","parts":[{"type":"text","text":"Kept post"}]}]}""")

    @Before fun before() {
        original = client.get(null) as OkHttpClient
        client.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val path = chain.request().url.encodedPath
            val body = when {
                path.endsWith("/teams") -> """{"teams":[${teams.joinToString(",")}]}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                else -> "{}"
            }
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        chats.forget(token)
        prefs().edit().clear().commit()
        TeamKeys.forgetEncrypted()
        inst.runOnMainSync { savedAccess = access().value; launch() }
        read(a, b)
        open("aaaaaaaaaaaaaaaaaaaaaaa1", "chat-a")
        assertNotNull(chats.detail(token, "chat-a"))
    }

    @After fun after() {
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            access().value = savedAccess
        }
        TeamKeys.forgetEncrypted()
        chats.forget(token)
        prefs().edit().clear().commit()
        client.set(null, original)
    }

    private fun launch() {
        AiAccess.activate(token); AiAccess.grant(token)
        store = AgentStore(token, object : ContextWrapper(inst.targetContext) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = prefs()
        })
    }

    /** Opens a chat, whose read the app keeps on the device. */
    private fun open(teamId: String, sessionId: String) {
        val chat = ChatSession(token, teamId, sessionId, "Untitled", readBypass = { _, _ -> false },
            aiAllowed = { true }, readDetail = { _, _, _ -> detail }, kept = chats)
        runBlocking(Dispatchers.Main) { chat.load() }
        assertEquals(listOf("p1"), chat.messages.map { it.id })
    }

    private fun read(vararg listed: String) {
        teams = listed.toList()
        runBlocking(Dispatchers.Main) { store.loadTeams() }
        assertEquals(listed.size, store.teams.size)
    }

    @Test fun keptChatsStayWhileEveryTeamDoes() {
        read(b, a)
        read(a, b, c)
        assertNotNull("The same teams and a new one forgot the kept chats", chats.detail(token, "chat-a"))
    }

    @Test fun keptChatsGoWithATeamThatIsNoLongerListed() {
        read(b)
        assertNull("The kept chats stayed after a team left the list", chats.detail(token, "chat-a"))
    }

    @Test fun keptChatsAreReadAgainWhenTheTeamListChanges() {
        read(a, bChanged)
        assertNull("The kept chats stayed after the team list changed", chats.detail(token, "chat-a"))

        open("aaaaaaaaaaaaaaaaaaaaaaa1", "chat-a")
        assertNotNull("A chat read again was not kept", chats.detail(token, "chat-a"))
    }

    @Test fun aChatReadBeforeTheTeamListOfANewLaunchFollowsTheLastOne() {
        read(a, bChanged)
        // A new launch: only what is on the device is known until the teams are read.
        TeamKeys.forgetEncrypted()
        inst.runOnMainSync { store.disposeForConsent(); access().value = savedAccess; launch() }
        open("aaaaaaaaaaaaaaaaaaaaaaa2", "chat-b")
        open("aaaaaaaaaaaaaaaaaaaaaaa1", "chat-a")

        read(a, bChanged)
        assertNull("A chat read before the team list stayed after it", chats.detail(token, "chat-b"))
        assertNotNull("The same team list forgot a kept chat", chats.detail(token, "chat-a"))
    }
}
