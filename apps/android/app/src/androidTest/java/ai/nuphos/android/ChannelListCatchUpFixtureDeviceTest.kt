package ai.nuphos.android

import android.content.ContextWrapper
import android.os.SystemClock
import androidx.compose.runtime.MutableState
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.LaunchChats
import ai.nuphos.android.session.LaunchLists
import ai.nuphos.android.ui.chats.hasUnreadPosts
import ai.nuphos.android.vault.TeamKeys
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * #8665, synthetic chats only: a chat the device keeps has the message its row in the list previews,
 * however the read of that chat goes. Never touches a live API.
 */
@RunWith(AndroidJUnit4::class)
class ChannelListCatchUpFixtureDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val token = "synthetic-list-catch-up"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private val other = Team("bbbbbbbbbbbbbbbbbbbbbbbb", "Fixture B")

    /** A chat on the server; its newest message is "<id> post <posts>", sent at 09:<minute>. */
    private class Chat(@Volatile var posts: Int, @Volatile var minute: Int) {
        @Volatile var fails = false
        /** A full read waits here, so a test sees what shows before it lands. */
        @Volatile var gate: CountDownLatch? = null
        val reads = AtomicInteger()
    }
    private val server = ConcurrentHashMap<String, Chat>()
    private lateinit var scope: CoroutineScope
    private lateinit var store: AgentStore
    private lateinit var chats: LaunchChats
    private lateinit var lists: LaunchLists
    private lateinit var client: OkHttpClient
    private lateinit var chatClient: OkHttpClient
    private var savedAccess: Any? = null
    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private fun row(id: String, chat: Chat) =
        """{"sessionId":"$id","teamId":"${team.id}","kind":"channel","title":"$id","isOwner":true,"messageCount":${chat.posts},"activitySeq":${chat.posts},"readSeq":1,"lastActiveAt":"${at(chat.minute)}","lastMessage":{"text":"$id post ${chat.posts}","from":"Diana Prince"}}"""
    private fun detail(id: String, posts: Int) =
        """{"kind":"channel","title":"$id","transcriptUpdatedAt":"t$posts","messageCount":$posts,"activitySeq":$posts,"readSeq":1,"messages":[${(1..posts).joinToString(",") {
            """{"id":"$id-$it","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"diana","displayName":"Diana Prince"},"sentAt":"${at(it)}"},"parts":[{"type":"text","text":"$id post $it"}]}"""
        }}]}"""
    private fun at(minute: Int) = "2026-11-03T09:${minute.toString().padStart(2, '0')}:00Z"

    @Before fun before() {
        val target = inst.targetContext
        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("list-catch-up-fixture", mode)
        }
        client = Http.client; chatClient = Http.chatClient
        fun answers(code: Int, body: (okhttp3.Request) -> String?) = OkHttpClient.Builder().addInterceptor { chain ->
            val text = body(chain.request())
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(if (text == null) 500 else code).message("fixture")
                .body((text ?: """{"error":{"message":"Synthetic"}}""").toResponseBody(Http.jsonMedia)).build()
        }.build()
        swap("client", answers(200) { request ->
            val path = request.url.encodedPath
            val id = path.substringAfter("/agent/conversations/", "")
            when {
                path.endsWith("/agent/conversations") ->
                    if (request.url.queryParameter("scope") == "mine")
                        """{"conversations":[${server.entries.joinToString(",") { row(it.key, it.value) }}],"hasMore":false}"""
                    else """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agents") -> """{"agents":[]}"""
                server.containsKey(id) -> server.getValue(id).let { chat ->
                    if (request.url.queryParameter("tail") == "1") detail(id, chat.posts)
                    else {
                        chat.reads.incrementAndGet()
                        chat.gate?.await(40, TimeUnit.SECONDS)
                        if (chat.fails) null else detail(id, chat.posts)
                    }
                }
                else -> "{}"
            }
        })
        // No change stream, as on a backend without it.
        swap("chatClient", answers(404) { "{}" })
        chats = LaunchChats.cache(target); chats.forget(token)
        lists = LaunchLists.preferences(context); lists.forget(token)
        inst.runOnMainSync {
            scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
            savedAccess = access().value
            AiAccess.activate(token); AiAccess.grant(token)
            store = AgentStore(token, context)
            store.acceptMemberships(listOf(team, other), team.id)
        }
    }

    @After fun after() {
        server.values.forEach { it.gate?.countDown() }
        inst.runOnMainSync {
            if (::scope.isInitialized) scope.cancel()
            if (::store.isInitialized) store.disposeForConsent()
            access().value = savedAccess
        }
        TeamKeys.forgetEncrypted()
        if (::chats.isInitialized) chats.forget(token)
        if (::lists.isInitialized) lists.forget(token)
        swap("client", client); swap("chatClient", chatClient)
    }

    private fun swap(name: String, value: OkHttpClient) =
        Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, value)
    private fun <T> main(read: () -> T): T {
        var result: Result<T>? = null
        inst.runOnMainSync { result = runCatching(read) }
        return result!!.getOrThrow()
    }
    private fun until(what: String, ms: Long = 5_000, ready: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + ms
        while (!main(ready)) {
            if (SystemClock.uptimeMillis() > end) fail("Not in $ms ms: $what")
            Thread.sleep(20)
        }
    }
    /** What the list's 3 s poll does. */
    private fun list() {
        val done = CountDownLatch(1)
        main { scope.launch { store.loadChannels(); done.countDown() } }
        assertTrue("The list was not read", done.await(10, TimeUnit.SECONDS))
    }
    private fun preview(id: String) = store.channel(id)?.lastPost?.text
    private fun newest(id: String) = store.channelSession(id)?.posts?.lastOrNull()?.text
    /** Opens a chat and leaves it, so the device keeps it. */
    private fun visit(id: String) {
        val done = CountDownLatch(1)
        main { scope.launch { store.channelSession(id)!!.refresh(force = true); done.countDown() } }
        assertTrue("$id was not read", done.await(10, TimeUnit.SECONDS))
    }
    /** The copy on the device, looked at without opening the chat: a chat opened in this launch is read as such. */
    private fun kept(id: String) = chats.detail(token, id)?.messageCount
    private fun chat(id: String, posts: Int, minute: Int) = Chat(posts, minute).also { server[id] = it }
    private fun Chat.receives(at: Int) { posts++; minute = at }
    /** The rule: the moment the list previews a post, the chat opened then has it. */
    private fun showsTogether(id: String, text: String) {
        var behind: String? = null
        until("the preview of $text") {
            val shown = preview(id) == text
            if (shown) behind = newest(id)
            shown
        }
        assertEquals("The chat opened on older posts than its preview", text, behind)
    }

    @Test fun aKeptChatHasTheMessageItsPreviewShows() {
        val a = chat("chat-a", 1, 1)
        list(); visit("chat-a")
        a.receives(at = 10)
        list()
        showsTogether("chat-a", "chat-a post 2")
    }

    @Test fun aChatKeptSinceAnEarlierLaunchHasItToo() {
        val a = chat("chat-a", 1, 1)
        chats.keep(token, team.id, "chat-a", Http.json.decodeFromString(AgentConversationDetail.serializer(), detail("chat-a", 1)))
        list()
        a.receives(at = 10)
        list()
        showsTogether("chat-a", "chat-a post 2")
    }

    @Test fun aReadThatFailsStillShowsTheNewPreview() {
        val a = chat("chat-a", 1, 1)
        list(); visit("chat-a")
        a.fails = true; a.receives(at = 10)
        list()
        until("the preview after a failed read") { preview("chat-a") == "chat-a post 2" }
        a.fails = false; a.receives(at = 11)
        list()
        showsTogether("chat-a", "chat-a post 3")
    }

    /** The chat is only on the device then, and the row is already shown, so the next list has to read it. */
    @Test fun aKeptChatWhoseReadFailedIsReadByTheNextList() {
        val a = chat("chat-a", 1, 1)
        chats.keep(token, team.id, "chat-a", Http.json.decodeFromString(AgentConversationDetail.serializer(), detail("chat-a", 1)))
        list()
        a.fails = true; a.receives(at = 10)
        list()
        until("the preview after a failed read") { preview("chat-a") == "chat-a post 2" }
        assertEquals("The failed read changed the kept copy", 1, kept("chat-a"))
        a.fails = false
        list()
        until("the read after the failed one") { kept("chat-a") == 2 }
        assertEquals("chat-a post 2", main { newest("chat-a") })
    }

    /** Switching drops the opened chats and the list, so only the kept copy says the chat is behind. */
    @Test fun aChatThatChangedWhileInAnotherWorkspaceIsReadOnTheWayBack() {
        val a = chat("chat-a", 1, 1)
        list(); visit("chat-a")
        main { store.select(other) }
        list()
        a.receives(at = 10)
        main { store.select(team) }
        list()
        assertEquals("chat-a post 2", main { preview("chat-a") })
        until("the read after switching back") { kept("chat-a") == 2 }
        assertEquals("chat-a post 2", main { newest("chat-a") })
        repeat(3) { list() }
        assertEquals("One for the visit, one for the change", 2, a.reads.get())
    }

    /** The first read never ends here, and the list goes on without it, also for what comes next. */
    @Test fun aSlowReadHoldsThePreviewOnlySoLong() {
        val a = chat("chat-a", 1, 1)
        list(); visit("chat-a")
        a.gate = CountDownLatch(1); a.receives(at = 10)
        list()
        until("the preview of a slow chat", 14_000) { preview("chat-a") == "chat-a post 2" }
        a.receives(at = 11)
        list()
        assertEquals("chat-a post 3", main { preview("chat-a") })
        list()
        assertEquals("The preview went back", "chat-a post 3", main { preview("chat-a") })
    }

    @Test fun aChatNeverOpenedShowsItsPreviewAtOnceAndIsNotRead() {
        val a = chat("chat-a", 1, 1)
        list()
        a.receives(at = 10)
        list()
        assertEquals("chat-a post 2", main { preview("chat-a") })
        assertEquals(0, a.reads.get())
    }

    /** An encrypted team's reads are never written, so no row waits for one. */
    @Test fun anEncryptedTeamWaitsForNoCopyItCannotWrite() {
        val a = chat("chat-a", 1, 1)
        chats.keep(token, team.id, "chat-a", Http.json.decodeFromString(AgentConversationDetail.serializer(), detail("chat-a", 1)))
        TeamKeys.markEncrypted(team.id)
        list()
        a.receives(at = 10)
        list()
        assertEquals("chat-a post 2", main { preview("chat-a") })
        assertEquals(0, a.reads.get())
    }

    @Test fun anEncryptedTeamsOpenedChatCatchesUpInMemoryOnly() {
        val a = chat("chat-a", 1, 1)
        TeamKeys.markEncrypted(team.id)
        list(); visit("chat-a")
        a.receives(at = 10)
        list()
        showsTogether("chat-a", "chat-a post 2")
        assertNull("The chat's words were written", chats.detail(token, "chat-a"))
    }

    @Test fun aSlowChatHoldsBackNoOther() {
        val a = chat("chat-a", 1, 1); val b = chat("chat-b", 1, 2); val c = chat("chat-c", 1, 3)
        list(); visit("chat-a"); visit("chat-b")
        a.gate = CountDownLatch(1)
        a.receives(at = 10); b.receives(at = 11); c.receives(at = 12)
        list()
        assertEquals("chat-c post 2", main { preview("chat-c") })
        showsTogether("chat-b", "chat-b post 2")
        assertEquals("The slow chat's preview came before its posts", "chat-a post 1", main { preview("chat-a") })
        a.gate!!.countDown()
        showsTogether("chat-a", "chat-a post 2")
    }

    /** One row, one state: its place, its time and its dot move with its preview, and end up as the server has them. */
    @Test fun theRowMovesUpAndTurnsUnreadWithItsPreview() {
        val a = chat("chat-a", 1, 1); chat("chat-b", 1, 2)
        list(); visit("chat-a")
        assertEquals(listOf("chat-b", "chat-a"), main { store.channels.map { it.sessionId } })
        a.gate = CountDownLatch(1); a.receives(at = 10)
        list()
        assertEquals("The row moved before its preview", listOf("chat-b", "chat-a"), main { store.channels.map { it.sessionId } })
        assertFalse("The dot came before the preview", main { store.channel("chat-a")!!.hasUnreadPosts() })
        a.gate!!.countDown()
        showsTogether("chat-a", "chat-a post 2")
        assertEquals(listOf("chat-a", "chat-b"), main { store.channels.map { it.sessionId } })
        assertTrue("No dot on the new post", main { store.channel("chat-a")!!.hasUnreadPosts() })
    }

    @Test fun aChatOnScreenReadsItself() {
        val a = chat("chat-a", 1, 1)
        list(); visit("chat-a")
        val polling = main { scope.launch { store.channelSession("chat-a")!!.poll() } }
        a.gate = CountDownLatch(1); a.receives(at = 10)
        list()
        assertEquals("chat-a post 2", main { preview("chat-a") })
        main { polling.cancel() }
    }

    /** The list is read every 3 s; a chat is read once for each time it changed, however often that is. */
    @Test fun aChangedChatIsReadOnce() {
        val a = chat("chat-a", 1, 1); val b = chat("chat-b", 1, 2)
        list(); visit("chat-a"); visit("chat-b")
        a.gate = CountDownLatch(1); a.receives(at = 10)
        repeat(4) { list() }
        until("the read of the chat that changed") { a.reads.get() >= 2 }
        a.gate!!.countDown()
        showsTogether("chat-a", "chat-a post 2")
        repeat(4) { list() }
        Thread.sleep(500)
        assertEquals("One for the visit, one for the change", 2, a.reads.get())
        assertEquals("An unchanged chat was read again", 1, b.reads.get())
    }
}
