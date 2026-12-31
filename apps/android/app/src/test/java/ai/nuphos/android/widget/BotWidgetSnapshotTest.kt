package ai.nuphos.android.widget

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.widget.BotWidgetSnapshot.State
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.time.Instant

class BotWidgetSnapshotTest {
    @get:Rule val folder = TemporaryFolder()

    private fun bot(name: String, state: State, at: Long, message: String? = null) =
        BotWidgetSnapshot.Bot("t", name, name, name, lastActiveAt = at, lastMessage = message, state = state)

    private val bots = listOf(
        bot("read-new", State.Read, 90), bot("unread-old", State.Unread, 10), bot("waiting-new", State.Waiting, 80),
        bot("running", State.Running, 70), bot("unread-new", State.Unread, 60), bot("waiting-old", State.Waiting, 20),
    )

    @Test fun automaticIsTheLongestWaitingThenTheNewestUnreadAndNeverARunningBot() {
        assertEquals("waiting-old", BotWidgetSnapshot(bots).automaticBot?.sessionId)
        assertEquals("unread-new", BotWidgetSnapshot(bots.filter { it.state != State.Waiting }).automaticBot?.sessionId)
        assertNull(BotWidgetSnapshot(bots.filter { it.state == State.Running || it.state == State.Read }).automaticBot)
    }

    @Test fun rankedIsByStateThenNewestFirst() {
        assertEquals(listOf("waiting-new", "waiting-old", "running", "unread-new", "unread-old", "read-new"),
            BotWidgetSnapshot(bots).ranked.map { it.sessionId })
        assertEquals(listOf("read-new", "waiting-new", "running"), BotWidgetSnapshot(bots).recent.take(3).map { it.sessionId })
    }

    @Test fun columnsArePicksInOrderSkippingGoneOnesThenRankedFillToThree() {
        val snapshot = BotWidgetSnapshot(bots)
        assertEquals(listOf("read-new", "unread-old", "waiting-new"),
            snapshot.columns(listOf("t/read-new", "t/gone", "t/unread-old")).map { it.sessionId })
        assertEquals(listOf("waiting-new", "waiting-old", "running"), snapshot.columns(emptyList()).map { it.sessionId })
        assertEquals(listOf("only"), BotWidgetSnapshot(listOf(bot("only", State.Read, 1))).columns(listOf("t/only")).map { it.sessionId })
    }

    @Test fun entriesShowSignedOutNoBotsMissingPickedOrCaughtUp() {
        assertEquals(BotWidgetEntry.SignedOut, BotWidgetEntry.small(null, null))
        assertEquals(BotWidgetEntry.SignedOut, BotWidgetEntry.medium(null, emptyList()))
        assertEquals(BotWidgetEntry.NoBots, BotWidgetEntry.small(BotWidgetSnapshot(emptyList()), null))
        assertEquals(BotWidgetEntry.Missing, BotWidgetEntry.small(BotWidgetSnapshot(bots), "t/gone"))
        // A picked Bot shows read or not.
        assertEquals(BotWidgetEntry.One(bots[0]), BotWidgetEntry.small(BotWidgetSnapshot(bots), "t/read-new"))
        val quiet = List(7) { bot("b$it", State.Read, it.toLong()) }
        assertEquals(listOf("b6", "b5", "b4", "b3", "b2"),
            (BotWidgetEntry.small(BotWidgetSnapshot(quiet), null) as BotWidgetEntry.CaughtUp).bots.map { it.sessionId })
    }

    @Test fun plainIsTheFirstParagraphWithoutInlineMarkdownCappedAt280() {
        assertEquals("Ship 2.4 to the App Store today? See notes and run npm test.",
            BotWidgetSnapshot.plain("\n\n**Ship** 2.4 to the _App Store_ today?\nSee [notes](https://example.com) and run `npm test`.\n\nSecond paragraph"))
        assertEquals("snake_case_name stays", BotWidgetSnapshot.plain("snake_case_name stays"))
        assertEquals(280, BotWidgetSnapshot.plain("a".repeat(400)).length)
    }

    @Test fun unmarkedTakesOutOnlyTheInlineMarks() {
        assertEquals("Ready: see notes, a chart, npm test, not this or that.\n\nsnake_case_name stays", BotWidgetSnapshot.unmarked(
            "**Ready**: see [notes](https://example.com), ![a chart](https://example.com/c.png), `npm test`, ~~not this~~ or _that_.\n\nsnake_case_name stays"))
    }

    @Test fun widgetBotsAreTheBotsPageRowsWithABotAndNoGroupChat() {
        val ada = AgentConversation("ada-bot", title = "Ada", avatar = "07-ada", avatarBackground = "sky", agentRuntime = "codex",
            lastActiveAt = Instant.ofEpochMilli(5), inputRequests = listOf(InputRequest("q")))
        val chat = AgentConversation("ada-chat", teamId = "t", kind = "channel", lastActiveAt = Instant.ofEpochMilli(9),
            faces = listOf(ChatFace("ada-bot", "Ada", agent = ChatFace.Agent("07-ada"))), unread = JsonValue.Bool(true),
            lastMessage = JsonValue.parse("""{"text":"**Done** with the brief.\n\nDetails follow.","from":"ada-bot"}"""))
        val group = AgentConversation("group", kind = "channel", group = true,
            faces = listOf(ChatFace("ada-bot", "Ada", agent = ChatFace.Agent("07-ada"))))
        val lone = AgentConversation("lone-bot", title = "Lone", avatar = "09-frida", lastActiveAt = Instant.ofEpochMilli(1))
        val rows = BotWidgetSnapshot.bots("t", listOf(chat, group), listOf(ada, lone), listOf(ada, lone))
        assertEquals(listOf(
            BotWidgetSnapshot.Bot("t", "ada-chat", "ada-bot", "Ada", "07-ada", "sky", "codex", 9, "Done with the brief.", State.Waiting),
            BotWidgetSnapshot.Bot("t", "lone-bot", "lone-bot", "Lone", "09-frida", null, null, 1, null, State.Read),
        ), rows)
    }

    @Test fun theViewersOwnLastMessageIsNotTheBotsPost() {
        val ada = AgentConversation("ada-bot", title = "Ada", avatar = "07-ada")
        fun chat(lastMessage: String) = AgentConversation("ada-chat", kind = "channel",
            faces = listOf(ChatFace("ada-bot", "Ada", agent = ChatFace.Agent("07-ada"))), lastMessage = JsonValue.parse(lastMessage))
        fun post(lastMessage: String) = BotWidgetSnapshot.bots("t", listOf(chat(lastMessage)), listOf(ada), listOf(ada)).single().lastMessage
        assertNull(post("""{"text":"Thanks!","mine":true}"""))
        assertEquals("Done.", post("""{"text":"**Done.**"}"""))
        assertEquals("Done.", post("""{"text":"Done.","mine":false}"""))
    }

    @Test fun aPushPatchesOneBotOnlyWhileASnapshotExistsAndSignOutDeletesIt() {
        val file = folder.root.resolve("widgets/bots.json")
        assertFalse(BotWidgetFiles.received(file, "t", "read-new", "Hello"))
        assertFalse(file.exists())
        assertFalse(BotWidgetFiles.write(file, bots) { false })
        assertTrue(BotWidgetFiles.write(file, bots))
        assertFalse(BotWidgetFiles.write(file, bots))

        assertTrue(BotWidgetFiles.received(file, "t", "read-new", "**New** post\n\nmore", now = 100))
        // A push may name the Bot rather than its chat; a question still waiting keeps its place.
        assertTrue(BotWidgetFiles.received(file, "t", "waiting-old", "Still there?", now = 100))
        assertFalse(BotWidgetFiles.received(file, "t", "someone-else", "Hi", now = 100))
        // A push stays in the team the snapshot belongs to.
        assertFalse(BotWidgetFiles.received(file, "other-team", "unread-old", "Hi", now = 100))
        val patched = BotWidgetFiles.load(file)!!.bots.associateBy { it.sessionId }
        assertEquals(bot("read-new", State.Unread, 100, "New post"), patched["read-new"])
        assertEquals(bot("waiting-old", State.Waiting, 20, "Still there?"), patched["waiting-old"])
        assertEquals(bots[1], patched["unread-old"])

        assertTrue(BotWidgetFiles.clear(file))
        assertNull(BotWidgetFiles.load(file))
        assertFalse(BotWidgetFiles.received(file, "t", "read-new", "After sign-out"))
        assertFalse(file.exists())
    }
}
