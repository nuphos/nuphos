package ai.nuphos.android.session

import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.builtins.ListSerializer
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder

/** #5221 step 3: a chat opens on what it showed last time, then reads it again, as iOS #5043. */
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class LaunchChatsTest {
    @get:Rule val folder = TemporaryFolder()
    private val chats by lazy { LaunchChats(folder.newFolder("launch-chats")) }

    @Before fun setup() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        for (token in listOf("token-a", "token-b", "secret-token")) chats.settle(token, setOf("team"))
    }
    @After fun cleanup() { Dispatchers.resetMain() }

    private fun detail(vararg ids: String, title: String = "Release notes") = Http.json.decodeFromString(
        AgentConversationDetail.serializer(),
        """{"title":"$title","isOwner":true,"readOnly":false,"messagesFirstIndex":0,"messages":[""" +
            ids.joinToString(",") { """{"id":"$it","role":"assistant","parts":[{"type":"text","text":"Reply $it"}]}""" } + "]}",
    )

    private fun session(read: suspend () -> AgentConversationDetail, aiAllowed: () -> Boolean = { true }) =
        ChatSession("token-a", "team", "ses_kept", "Untitled", readBypass = { _, _ -> false }, aiAllowed = aiAllowed,
            readDetail = { _, _, _ -> read() }, kept = chats)

    @Test fun keepsAReadForItsOwnLoginOnly() {
        chats.keep("token-a", "team", "ses_1", detail("m-1"))
        chats.keep("token-a", "team", "chat-1", listOf(ChannelAgent("agent-ops", "Release ops")))

        assertEquals(listOf("m-1"), chats.detail("token-a", "ses_1")?.messages?.map { it.id })
        assertEquals(listOf("agent-ops"), chats.agents("token-a", "chat-1")?.map { it.sessionId })
        assertNull("another account must not open on this read", chats.detail("token-b", "ses_1"))
        assertNull(chats.agents("token-b", "chat-1"))
    }

    /** The chat list asks at every read of it, so a file is decoded once until it is written again. */
    @Test fun countsTheMessagesOfAKeptChatOnce() {
        fun counted(messages: Int) = detail("m-1").copy(messageCount = messages)
        assertNull(chats.messageCount("token-a", "ses_1"))
        chats.keep("token-a", "team", "ses_1", counted(4))
        assertEquals(4, chats.messageCount("token-a", "ses_1"))

        val file = folder.root.walk().single { it.name.endsWith("ses_1.json") }
        val written = file.lastModified()
        file.writeText("x".repeat(file.length().toInt())); file.setLastModified(written)
        assertEquals("the file was decoded again", 4, chats.messageCount("token-a", "ses_1"))

        chats.keep("token-a", "team", "ses_1", counted(15))
        assertEquals(15, chats.messageCount("token-a", "ses_1"))
        chats.forget("token-a")
        assertNull(chats.messageCount("token-a", "ses_1"))
    }

    /** A Bot that was working when the chat was kept is not working because the app opened again. */
    @Test fun aKeptChatForgetsWhetherItsAgentsWereWorking() {
        val serializer = ListSerializer(ChannelAgent.serializer())
        val read = Http.json.decodeFromString(serializer,
            """[{"sessionId":"agent-ops","title":"Release ops","runtimeState":{"state":"active","phase":"working","channelIds":["chat-1"]}}]""")
        assertTrue("the read says it is working", "working" in Http.json.encodeToString(serializer, read))
        chats.keep("token-a", "team", "chat-1", read)

        val kept = requireNotNull(chats.agents("token-a", "chat-1"))
        assertEquals(listOf("Release ops"), kept.map { it.title })
        assertFalse("the kept read still says it is working", "working" in Http.json.encodeToString(serializer, kept))
    }

    @Test fun neverNamesAFileAfterTheTokenOrOutsideItsFolder() {
        chats.keep("secret-token", "team", "../ses/1", detail("m-1"))
        val files = folder.root.walkTopDown().filter { it.isFile && it.extension == "json" }.toList()

        assertEquals(1, files.size)
        assertEquals("launch-chats", files.single().parentFile?.name)
        assertFalse(files.single().name.contains("secret-token"))
        assertEquals(listOf("m-1"), chats.detail("secret-token", "../ses/1")?.messages?.map { it.id })
    }

    @Test fun keepsOnlyTheChatsOpenedLast() {
        repeat(LaunchChats.CHAT_LIMIT + 5) { i -> chats.keep("token-a", "team", "ses_$i", detail("m-$i")) }
        val kept = (0 until LaunchChats.CHAT_LIMIT + 5).filter { chats.detail("token-a", "ses_$it") != null }

        assertTrue("kept ${kept.size} chats", kept.size <= LaunchChats.CHAT_LIMIT)
        assertTrue("the chat opened last is kept", LaunchChats.CHAT_LIMIT + 4 in kept)
    }

    @Test fun signingOutForgetsOnlyThatLoginsChats() {
        chats.keep("token-a", "team", "ses_1", detail("m-1"))
        chats.keep("token-a", "team", "chat-1", listOf(ChannelAgent("agent-ops")))
        chats.keep("token-b", "team", "ses_1", detail("m-2"))

        chats.forget("token-a")

        assertNull(chats.detail("token-a", "ses_1"))
        assertNull(chats.agents("token-a", "chat-1"))
        assertEquals(listOf("m-2"), chats.detail("token-b", "ses_1")?.messages?.map { it.id })
    }

    @Test fun keepsChatsOnlyForTheTeamsItWasGiven() {
        chats.write("token-new", "ses_1", Http.json.encodeToString(AgentConversationDetail.serializer(), detail("m-1")))
        chats.keep("token-new", "a", "ses_2", detail("m-2"))
        assertNull("no team is known yet", chats.detail("token-new", "ses_2"))
        assertTrue("chats kept before the teams were known go once", chats.settle("token-new", setOf("a", "b")))
        assertNull(chats.detail("token-new", "ses_1"))

        chats.keep("token-new", "a", "ses_1", detail("m-1"))
        assertFalse(chats.settle("token-new", setOf("b", "a")))
        assertFalse("a new team forgets nothing", chats.settle("token-new", setOf("a", "b", "c")))
        assertEquals(listOf("m-1"), chats.detail("token-new", "ses_1")?.messages?.map { it.id })

        chats.keep("token-a", "team", "ses_1", detail("m-2"))
        assertTrue(chats.settle("token-new", setOf("a", "c")))
        assertNull("the chats are read again after the team list changed", chats.detail("token-new", "ses_1"))
        // As a new launch would, on the same folder: the read ends after the teams were settled.
        val relaunched = LaunchChats(folder.root.resolve("launch-chats"))
        relaunched.keep("token-new", "b", "ses_1", detail("m-1"))
        relaunched.Login("token-new", "b").keep("chat-1", listOf(ChannelAgent("agent-ops")))
        assertNull("a chat of a team it was not given was kept", chats.detail("token-new", "ses_1"))
        assertNull(chats.agents("token-new", "chat-1"))
        assertEquals("another login's chats stay", listOf("m-2"), chats.detail("token-a", "ses_1")?.messages?.map { it.id })

        assertTrue(chats.settle("token-new", emptySet()))
        assertFalse("no teams twice is no change", chats.settle("token-new", emptySet()))
    }

    /** A removed team takes its own waiting message. Another team's stays, as it is the only copy. */
    @Test fun aWaitingMessageSurvivesARemovedTeam() {
        val waiting = LaunchChats.Waiting("msg-1", listOf("first", "second"), "m-0", "team")
        chats.settle("token-a", setOf("team", "other"))
        chats.keep("token-a", "team", "ses_1", detail("m-1"))
        chats.keepWaiting("token-a", "ses_1", waiting)
        chats.keepWaiting("token-a", "ses_2", waiting.copy(id = "msg-2", teamId = "other"))

        assertTrue(chats.settle("token-a", setOf("team")))

        assertNull("the kept read goes", chats.detail("token-a", "ses_1"))
        assertEquals("the message stays", waiting, chats.waiting("token-a", "ses_1"))
        assertNull("the removed team's message goes", chats.waiting("token-a", "ses_2"))
    }

    /** A chat still open after the team was left edits its waiting messages. */
    @Test fun aLeftTeamsWaitingMessageIsNotWrittenAgain() {
        val waiting = LaunchChats.Waiting("msg-1", listOf("first", "second"), "m-0", "team")
        chats.keepWaiting("token-a", "ses_1", waiting)
        chats.settle("token-a", emptySet())

        chats.keepWaiting("token-a", "ses_1", waiting.copy(texts = listOf("first")))

        assertNull(chats.waiting("token-a", "ses_1"))
    }

    @Test fun aLaunchDeletesUnfinishedWritesOfWaitingMessages() {
        val dir = folder.newFolder("chats")
        val waitingDir = folder.newFolder("waiting")
        val store = LaunchChats(dir, waitingDir)
        val waiting = LaunchChats.Waiting("msg-1", listOf("first"), "m-0", "team")
        store.keepWaiting("token-a", "ses_1", waiting)
        val partial = waitingDir.resolve("0123-ses_2.json456.partial").apply { writeText("unfinished") }

        store.dropPartialWaiting()

        assertFalse(partial.exists())
        assertEquals("a whole message stays", waiting, store.waiting("token-a", "ses_1"))
    }

    @Test fun anUnreadableFileIsANormalOpen() {
        chats.write("token-a", "ses_1", "{not json")
        assertNull(chats.detail("token-a", "ses_1"))
        assertFalse(session({ detail() }).loaded)
    }

    @Test fun aChatReadInAnEarlierLaunchOpensOnThatRead() = runTest {
        chats.keep("token-a", "team", "ses_kept", detail("m-old", title = "Kept title"))
        val held = CompletableDeferred<AgentConversationDetail>()
        val chat = session({ held.await() })

        assertTrue("a chat read before waited on its read", chat.loaded && chat.loadError == null)
        assertEquals(listOf("m-old"), chat.messages.map { it.id })
        assertEquals("Kept title", chat.title)
        assertTrue("opening it still reads it", chat.needsLoad)

        val load = launch { chat.load() }
        runCurrent()
        assertEquals("the kept read stays on screen during the read", listOf("m-old"), chat.messages.map { it.id })
        held.complete(detail("m-old", "m-new", title = "Fresh title"))
        load.join()

        assertEquals(listOf("m-old", "m-new"), chat.messages.map { it.id })
        assertEquals("Fresh title", chat.title)
        assertFalse(chat.fromDevice)
        assertFalse(chat.needsLoad)
        assertEquals("the read is kept for the next launch", listOf("m-old", "m-new"),
            chats.detail("token-a", "ses_kept")?.messages?.map { it.id })
    }

    @Test fun aSendWaitsForTheReadSoTheKeptReadIsNeverWrittenBack() = runTest {
        chats.keep("token-a", "team", "ses_kept", detail("m-old"))
        val held = CompletableDeferred<AgentConversationDetail>()
        val writes = mutableListOf<List<String>>()
        val chat = ChatSession("token-a", "team", "ses_kept", "Untitled", readBypass = { _, _ -> false }, aiAllowed = { true },
            readDetail = { _, _, _ -> held.await() }, kept = chats,
            writeTranscript = { _, _, _, _, messages, _ -> writes += messages.map { it.id }; null },
            readEvents = { kotlinx.coroutines.flow.flow { kotlinx.coroutines.awaitCancellation() } })

        val load = launch { chat.load() }
        runCurrent()
        chat.send("Ship it")
        advanceTimeBy(1_000)
        runCurrent()
        assertTrue("no transcript write carries the kept read: $writes", writes.none { "m-old" in it })
        assertFalse("sending waits for the read", chat.canSubmit)

        held.complete(detail("m-old", "m-new"))
        load.join()
        assertEquals("the server read replaces the kept read", listOf("m-old", "m-new"), chat.messages.map { it.id })
        assertFalse(chat.fromDevice)
        assertFalse(chat.needsLoad)
        assertTrue("sending works once the read lands", chat.canSubmit)
        assertTrue("nothing kept was written back: $writes", writes.none { "m-old" in it })
    }

    @Test fun aReadThatFailsKeepsTheKeptReadForTheNextOpen() = runTest {
        chats.keep("token-a", "team", "ses_kept", detail("m-old"))
        val chat = session({ error("offline") })
        chat.load()

        assertEquals(listOf("m-old"), chats.detail("token-a", "ses_kept")?.messages?.map { it.id })
    }

    @Test fun aChatNeverReadOpensAsBefore() {
        val chat = session({ detail() })
        assertFalse(chat.loaded)
        assertFalse(chat.fromDevice)
        assertTrue(chat.needsLoad)
    }

    @Test fun withoutAiAccessNothingKeptShows() {
        chats.keep("token-a", "team", "ses_kept", detail("m-old"))
        val chat = session({ detail() }, aiAllowed = { false })
        assertFalse(chat.loaded)
        assertTrue(chat.messages.isEmpty())
    }
}
