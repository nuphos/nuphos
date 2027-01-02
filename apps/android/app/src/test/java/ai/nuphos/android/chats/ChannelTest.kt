package ai.nuphos.android.chats

import ai.nuphos.android.data.AttachmentTransfers
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.BotFaces
import ai.nuphos.android.model.BotPresence
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelItem
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.ComposerSubmission
import ai.nuphos.android.model.ConversationScope
import ai.nuphos.android.model.HomePage
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.model.PersonMention
import ai.nuphos.android.model.ToolCard
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.vault.TeamText
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.decodeFromString
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class ChannelTest {
    private fun message(json: String): ChatMessage = Http.json.decodeFromString(json)
    private val person = """{"id":"m1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"diana","displayName":"Diana Prince"},"sentAt":"2026-11-03T09:20:00.000Z"},"parts":[{"type":"text","text":"Morning!"}]}"""
    private val agent = """{"id":"m2","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"agent-ops","displayName":"Release ops"},"sentAt":"2026-11-03T09:23:00.000Z","sourceSessionId":"agent-ops"},"parts":[{"type":"text","text":"Screenshots:"},{"type":"transfer-download","groupId":"g1"},{"type":"transfer-download","groupId":"g2"}]}"""
    private val upload = """{"id":"m3","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"diana","displayName":"Diana Prince"},"sentAt":"2026-11-03T09:40:00.000Z"},"parts":[{"type":"text","text":"Crash"},{"type":"transfer-upload","groupId":"64b5f1c2e4b0a1d2c3e4f5a7","status":"ready","files":[{"fileName":"crash.png","status":"ready"}]}]}"""

    @Test fun standaloneBotCitationsJoinTheAttachmentsOnlyOnce() {
        val group = "0123456789abcdef01234567"
        val ref = "![Report](https://nuphos.ai/_reply-images/$group)"
        val post = ChannelPost.from(message(agent.replace("Screenshots:", "See below\\n\\n$ref").replace("g1", group)))!!
        assertEquals("See below", post.text)
        assertEquals(listOf(group, "g2"), post.downloads)
        val plain = ChannelPost.from(message(person.replace("Morning!", ref)))!!
        assertEquals(ref, plain.text)
        assertTrue(plain.downloads.isEmpty())
        assertEquals("`$ref`", ChannelPost.from(message(agent.replace("Screenshots:", "`$ref`")))!!.text)
    }

    @Test fun typingAndPostAvatarsKeepKnownProvidersWithoutInventingMissingOnes() {
        for (provider in listOf("codex", "grok", null)) {
            val field = provider?.let { ",\"provider\":\"$it\"" } ?: ""
            val typing = Http.json.decodeFromString<ChannelAgent>("""{"sessionId":"bot"$field}""")
            assertEquals(provider, typing.provider)
            val postJson = if (provider == null) agent else agent.replace("\"type\":\"agent\"", "\"type\":\"agent\",\"agentRuntime\":\"$provider\"")
            assertEquals(provider, ChannelPost.from(message(postJson))!!.runtime)
        }
    }

    @Test fun postsReadPeopleAgentsAndBothKindsOfFiles() {
        val a = ChannelPost.from(message(person))!!
        assertEquals("diana", a.senderId); assertFalse(a.isAgent); assertEquals("Morning!", a.text)
        assertTrue(a.isMine("diana")); assertFalse(a.isMine(null))
        val b = ChannelPost.from(message(agent))!!
        assertTrue(b.isAgent); assertEquals("agent-ops", b.senderId); assertEquals(listOf("g1", "g2"), b.downloads)
        assertFalse("An agent is never the viewer", b.isMine("agent-ops"))
        val c = ChannelPost.from(message(upload))!!
        assertEquals(listOf("64b5f1c2e4b0a1d2c3e4f5a7"), c.uploads.map { it.groupId }); assertEquals("Crash", c.text)
        assertEquals(listOf("64b5f1c2e4b0a1d2c3e4f5a7"), c.groups)
    }

    @Test fun aPostATaskWroteInItsBotsNameIsTheBots() {
        val post = ChannelPost.from(message(agent.replace(""""sourceSessionId":"agent-ops"""", """"sourceSessionId":"task-under-ops"""")))!!
        assertEquals("agent-ops", post.senderId)
    }

    @Test fun aPostCarriesItsArtifactAndTheChatShowsItOnce() {
        val report = """{"type":"tool-render_artifact","toolCallId":"call-1","state":"output-available","input":{"artifactId":"report","title":"Latency report","kind":"html","content":"<h1>Latency</h1>"}}"""
        val post = ChannelPost.from(message(agent.replace("""{"type":"text","text":"Screenshots:"}""", report)))!!
        assertEquals(listOf(ToolCard.Artifact("call-1", "Latency report", "html", "<h1>Latency</h1>")), post.artifacts)
        // A person's message cannot bring one.
        assertNull(ChannelPost.from(message(person.replace("""{"type":"text","text":"Morning!"}""", report))))
        // The Bot's own turn made the same call: the post's card is the only one.
        val items = ChannelPost.items(listOf(post), emptyList(), emptyList(), cards = listOf(Instant.now() to post.artifacts[0]))
        assertTrue(items.none { it is ChannelItem.Card })
    }

    @Test fun aReplyReadsTheQuoteTheServerStored() {
        val reply = ChannelPost.from(message("""{"id":"r","role":"user","metadata":{"sender":{"type":"user","id":"d","displayName":"D"},""" +
            """"replyTo":{"id":"m1","authorName":"Ops","text":"Deploy?"}},"parts":[{"type":"text","text":"On it"}]}"""))!!
        assertEquals(ai.nuphos.android.model.ChannelReply("m1", "Ops", "Deploy?"), reply.replyTo)
        assertNull(ChannelPost.from(message(person))!!.replyTo)
    }

    @Test fun messagesWithoutSenderOrContentAreDropped() {
        assertNull(ChannelPost.from(message("""{"id":"x","role":"user","parts":[{"type":"text","text":"no sender"}]}""")))
        assertNull(ChannelPost.from(message("""{"id":"x","role":"user","metadata":{"sender":{"type":"system","id":"s","displayName":"S"}},"parts":[{"type":"text","text":"x"}]}""")))
        assertNull(ChannelPost.from(message("""{"id":"x","role":"user","metadata":{"sender":{"type":"user","id":"d","displayName":"D"}},"parts":[{"type":"text","text":"  "}]}""")))
    }

    @Test fun answersAndANewOwnerAreRecordsAndOtherNoticesStayHidden() {
        fun system(id: String, text: String) = message(
            """{"id":"$id","role":"user","metadata":{"sender":{"type":"system","id":"$id","displayName":"Nuphos"},"sentAt":"2026-11-03T09:20:00Z"},"parts":[{"type":"text","text":"$text"}]}""")
        val answer = ChannelPost.from(system("nuphos:decision", "Ann answered: Ship? → Ship it"))!!
        val owner = ChannelPost.from(system("nuphos:chat", "Ann left. Bruce now owns this chat."))!!
        assertTrue(answer.isRecord); assertTrue(owner.isRecord)
        assertNull(ChannelPost.from(system("nuphos", "Release Helper finished a turn.")))
        val items = ChannelPost.items(listOf(owner), emptyList(), emptyList())
        assertEquals(listOf("time.nuphos:chat", "record.nuphos:chat"), items.map { it.key })
        assertEquals("Ann left. Bruce now owns this chat.", (items[1] as ChannelItem.Record).text)
    }

    private fun answer(id: String, request: String?, answeredIn: String? = "inbox", at: String = "2026-11-03T09:30:00Z") = message(
        """{"id":"$id","role":"user","metadata":{"version":1,"source":"nuphos","sender":{"type":"user","id":"diana","displayName":"Diana Prince"},"sentAt":"$at"""" +
            (request?.let { ""","requestId":"$it"""" } ?: "") + (answeredIn?.let { ""","answeredIn":"$it"""" } ?: "") +
            """},"parts":[{"type":"text","text":"Ship it"}]}""")

    /** An answer given in the Inbox names its question card; one answered on the card, or without a card, does not. */
    @Test fun anInboxAnswerReadsItsQuestionCard() {
        assertEquals("q1", ChannelPost.from(answer("a1", "q1"))!!.inboxRequest)
        assertNull("Answered on the card", ChannelPost.from(answer("a1", "q1", answeredIn = null))!!.inboxRequest)
        assertNull("Answered somewhere else", ChannelPost.from(answer("a1", "q1", answeredIn = "slack"))!!.inboxRequest)
        assertNull("No card to name", ChannelPost.from(answer("a1", null))!!.inboxRequest)
        assertNull("An empty card id", ChannelPost.from(answer("a1", ""))!!.inboxRequest)
        assertNull(ChannelPost.from(message(person))!!.inboxRequest)
    }

    /** "Answered in Inbox" goes under the last post of each card's answers only, as on Desktop and iOS. */
    @Test fun answeredInInboxFollowsTheLastAnswerOfEachCard() {
        val posts = listOf(answer("a1", "q1"), answer("a2", "q1"), answer("b1", "q2"), answer("c1", "q3", answeredIn = null)).map { ChannelPost.from(it)!! } +
            ChannelPost.from(message(person))!!.copy(sentAt = Instant.parse("2026-11-03T09:31:00Z"))
        val items = ChannelPost.items(posts, emptyList(), emptyList())
        assertEquals(listOf("time.a1", "post.a1", "post.a2", "answered.a2", "post.b1", "answered.b1", "post.c1", "post.m1"), items.map { it.key })
        assertEquals("a2", (items[3] as ChannelItem.AnsweredInInbox).post.id)
    }

    @Test fun runsPausedLineAndTypingAreOrdered() {
        val a = ChannelPost.from(message(person))!!
        val b = ChannelPost.from(message(agent))!!
        val c = ChannelPost.from(message(upload))!!
        val paused = AgentConversationDetail.TimelineEvent(Instant.parse("2026-11-03T09:25:00Z"), "Agents paused", "agents_paused")
        val other = AgentConversationDetail.TimelineEvent(Instant.parse("2026-11-03T09:26:00Z"), "Ignored", "other")
        // An older backend's couldn't-reply line is no longer shown.
        val failed = AgentConversationDetail.TimelineEvent(Instant.parse("2026-11-03T09:25:30Z"), "Ops couldn’t reply.", "agent_reply_failed")
        val sending = c.copy(id = "local", sentAt = Instant.EPOCH, sending = true)
        val items = ChannelPost.items(listOf(a, b, c, sending), listOf(paused, other, failed), listOf(ChannelAgent("agent-ops", "Release ops")))
        assertEquals(listOf("time.m1", "post.m1", "post.m2", items[3].key, "time.m3", "post.m3", "post.local", "typing"), items.map { it.key })
        assertTrue(items[3] is ChannelItem.Paused)
        assertEquals("The first post is timed", a.sentAt, (items[0] as ChannelItem.Time).at)
        assertTrue((items[1] as ChannelItem.Post).first); assertTrue((items[2] as ChannelItem.Post).first)
        assertTrue("A post after a pause starts a run", (items[5] as ChannelItem.Post).first)
        assertFalse("Same sender continues the run", (items[6] as ChannelItem.Post).first)
        assertEquals(listOf("m1"), ChannelPost.stillSending(listOf(b), listOf(a, b)).map { it.id })
    }

    @Test fun aPauseOfMoreThanFifteenMinutesShowsATimeAndStartsANewRun() {
        val a = ChannelPost.from(message(person))!!
        fun at(id: String, time: String) = a.copy(id = id, sentAt = Instant.parse(time))
        val posts = listOf(a, at("m2", "2026-11-03T09:35:00Z"), at("m3", "2026-11-03T09:50:01Z"), at("m4", "2026-11-03T12:40:00Z"),
            at("m5", "2026-11-03T12:41:00Z"), at("local", "2026-11-03T20:00:00Z").copy(sending = true))
        val items = ChannelPost.items(posts, emptyList(), emptyList())
        assertEquals(listOf("time.m1", "post.m1", "post.m2", "time.m3", "post.m3", "time.m4", "post.m4", "post.m5", "time.local", "post.local"),
            items.map { it.key })
        val runs = items.filterIsInstance<ChannelItem.Post>().associate { it.post.id to it.first }
        // m2 comes 15 minutes on: too soon for a time, but past the 5 minutes that keep a run together.
        assertEquals(mapOf("m1" to true, "m2" to true, "m3" to true, "m4" to true, "m5" to false, "local" to true), runs)
        assertTrue("Exactly 15 minutes is no pause", items.none { it.key == "time.m2" })
        assertEquals("A post on its way shows its time at once", Instant.parse("2026-11-03T20:00:00Z"),
            (items.first { it.key == "time.local" } as ChannelItem.Time).at)
        assertEquals("The chat returning it adds no row", items.map { it.key },
            ChannelPost.items(posts.map { it.copy(sending = false) }, emptyList(), emptyList()).map { it.key })
    }

    @Test fun aQuestionSitsWhereItWasAsked() {
        val a = ChannelPost.from(message(person))!!
        fun at(id: String, time: String) = a.copy(id = id, sentAt = Instant.parse(time))
        fun ask(id: String, time: String) = BotQuestion("bot", "Bot", InputRequest(id, "approval", "Ship?", listOf("Yes"), time))
        val items = ChannelPost.items(listOf(at("m1", "2026-11-03T09:00:00Z"), at("m2", "2026-11-03T09:10:00Z")), emptyList(), emptyList(),
            listOf(ask("q2", "2026-11-03T09:05:00.000Z"), ask("q3", "2026-11-03T09:20:00Z")))
        assertEquals(listOf("time.m1", "post.m1", "question.bot:q2", "post.m2", "question.bot:q3"), items.map { it.key })
    }

    /** #5221 step 3: a chat read in an earlier launch opens on that read, posts and members, then reads again. */
    @Test fun aChatOpensOnItsLastReadThenReadsItAgain() = runTest {
        val dir = java.nio.file.Files.createTempDirectory("launch-chats").toFile()
        try {
            val chats = ai.nuphos.android.session.LaunchChats(dir)
            val kept = Http.json.decodeFromString<AgentConversationDetail>(
                "{\"kind\":\"channel\",\"title\":\"kept-title\",\"transcriptUpdatedAt\":\"t1\",\"messageCount\":1,\"messages\":[" + FakeTransport.POST + "]}")
            chats.settle("token-a", setOf("team"))
            chats.keep("token-a", "team", "chat-release", kept)
            chats.keep("token-a", "team", "chat-release", listOf(ChannelAgent("agent-kept", "Kept ops")))
            val transport = FakeTransport().apply { stamp = "t1"; count = 1 }
            val session = ChannelSession("team", "chat-release", "Chat", transport, chats.Login("token-a", "team"))

            assertTrue("a chat read before waited on its read", session.loaded && session.loadError == null)
            assertEquals(listOf("m1"), session.stored.map { it.id })
            assertEquals(listOf("agent-kept"), session.agents.map { it.sessionId })
            assertEquals("kept-title", session.title)
            assertNull("only a read in this launch marks the chat read", session.activitySeq)
            assertTrue(session.needsLoad)

            // Even a chat whose changes are pushed, which reads only on a change, reads a kept one in full.
            assertTrue(session.refresh(force = false, probe = false))
            assertEquals(listOf(ChannelSession.TAIL), transport.details)
            assertEquals("release-planning", session.title)
            assertEquals(listOf("agent-ops"), session.agents.map { it.sessionId })
            assertFalse(session.needsLoad)
            assertEquals("release-planning", chats.detail("token-a", "chat-release")?.title)
            assertEquals(listOf("agent-ops"), chats.agents("token-a", "chat-release")?.map { it.sessionId })
            assertNull("another account must not open on this read", chats.detail("token-b", "chat-release"))
        } finally { dir.deleteRecursively() }
    }

    @Test fun aChatNeverReadOpensAsBefore() {
        val dir = java.nio.file.Files.createTempDirectory("launch-chats").toFile()
        try {
            val session = ChannelSession("team", "chat-release", "Chat", FakeTransport(), ai.nuphos.android.session.LaunchChats(dir).Login("token-a", "team"))
            assertFalse(session.loaded)
            assertTrue(session.needsLoad)
        } finally { dir.deleteRecursively() }
    }

    private class FakeTransport : ChannelSession.Transport {
        companion object {
            const val POST = """{"id":"m1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"d","displayName":"D"},"sentAt":"2026-11-03T09:20:00Z"},"parts":[{"type":"text","text":"hi"}]}"""
        }
        var details = mutableListOf<Int>()
        /** With this many posts, "p1" the oldest, a read gives the newest of them. */
        var history = 0
        var stamp = "t1"; var count = 1
        var title = "release-planning"; var avatar = "05"
        var activity: Int? = null
        var failDetail = false
        var agentsCalls = 0
        val attachments = mutableListOf<String>()
        var failAttachment = true
        override suspend fun detail(tail: Int): AgentConversationDetail {
            details += tail
            if (failDetail) error("offline")
            if (history > 0) {
                val from = maxOf(0, history - tail)
                val posts = (from until history).joinToString(",") { POST.replace("\"m1\"", "\"p${it + 1}\"") }
                return Http.json.decodeFromString("""{"kind":"channel","title":"$title","transcriptUpdatedAt":"$stamp","messageCount":$history,"activitySeq":${activity ?: history},"messagesFirstIndex":$from,"messages":[$posts]}""")
            }
            val mine = landed?.let { ",{\"id\":\"$it\",\"role\":\"user\",\"metadata\":{\"version\":1,\"sender\":{\"type\":\"user\",\"id\":\"me\",\"displayName\":\"Me\"},\"sentAt\":\"2026-11-03T09:40:00Z\"},\"parts\":[{\"type\":\"text\",\"text\":\"Posted\"}]}" }.orEmpty()
            val post = if (tail == 1) "" else POST + mine
            val answer: AgentConversationDetail = Http.json.decodeFromString(
                "{\"kind\":\"channel\",\"title\":\"" + title + "\",\"faces\":[{\"id\":\"bot-1\",\"name\":\"" + title +
                    "\",\"agent\":{\"avatar\":\"" + avatar + "\"}}],\"transcriptUpdatedAt\":\"" + stamp +
                    "\",\"messageCount\":" + count + ",\"activitySeq\":" + (activity ?: count) + ",\"messages\":[" + post + "]}")
            heldDetail?.await()
            return answer
        }
        /** Holds an answer back once the server has made it. */
        var heldDetail: kotlinx.coroutines.CompletableDeferred<Unit>? = null
        val befores = mutableListOf<Int>()
        /** A search's pages are of this many posts here. */
        var page = 40
        /** What each post of [history] says, and the one that does not decrypt. */
        var words: (Int) -> String = { "hi" }
        override suspend fun before(before: Int): AgentConversationDetail {
            befores += before
            if (failDetail) error("offline")
            val end = minOf(before, history); val from = maxOf(0, end - page)
            return Http.json.decodeFromString("""{"messagesFirstIndex":$from,"messages":[${(from until end).joinToString(",") {
                POST.replace("\"m1\"", "\"p${it + 1}\"").replace("\"hi\"", kotlinx.serialization.json.JsonPrimitive(words(it + 1)).toString())
            }}]}""")
        }
        var listed = listOf(ChannelAgent("agent-ops", "Release ops"))
        override suspend fun agents(): List<ChannelAgent> { agentsCalls++; return listed }
        override suspend fun attachment(groupId: String): TransferDownloadGroup {
            attachments += groupId
            if (failAttachment) error("offline")
            return TransferDownloadGroup(groupId, "2099-01-01T00:00:00Z", emptyList())
        }
        val uploads = mutableListOf<List<String>>()
        val posts = mutableListOf<Triple<String, String, String?>>()
        var failPost = false
        var landed: String? = null
        var heldUpload: kotlinx.coroutines.CompletableDeferred<Unit>? = null
        override suspend fun upload(attachments: List<ComposerAttachment>): String {
            uploads += attachments.map { it.name }; heldUpload?.await(); return "64b5f1c2e4b0a1d2c3e4f5a9"
        }
        /** What the transfer store reports before the files are up. */
        var progress = emptyList<AttachmentTransfers.Progress>()
        override suspend fun upload(attachments: List<ComposerAttachment>, onProgress: (AttachmentTransfers.Progress) -> Unit): String {
            progress.forEach(onProgress); return upload(attachments)
        }
        val replies = mutableListOf<String?>()
        val mentioned = mutableListOf<List<String>>()
        var heldPost: kotlinx.coroutines.CompletableDeferred<Unit>? = null
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) {
            heldPost?.await()
            posts += Triple(text, id, upload)
            replies += replyTo
            mentioned += mentions
            if (failPost) throw NuphosApi.Failure.Http(500, "Synthetic post failure")
            landed = id
        }
        /** The team's change stream; none, as on a backend without it, unless a test sets one. */
        var pushes: (suspend (opened: () -> Unit, changed: (String) -> Unit) -> Boolean)? = null
        override suspend fun changes(opened: () -> Unit, changed: (String) -> Unit) = pushes?.invoke(opened, changed) ?: false
        /** Each status check: which runtime, and whether it asked to wake it. */
        val statusChecks = mutableListOf<Pair<String, Boolean>>()
        /** The computer is up from the check after this many. */
        var onlineAfter = Int.MAX_VALUE
        var wakeConflict: Exception? = null
        override suspend fun runtimeOnline(runtimeId: String, wake: Boolean): Boolean {
            statusChecks += runtimeId to wake
            if (wake) wakeConflict?.let { throw it }
            return statusChecks.size > onlineAfter
        }
    }

    @Test fun aJumpToAnOlderPostReadsBackToItAndLaterReadsKeepIt() = runTest {
        val transport = FakeTransport().apply { history = 500 }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        assertFalse(session.stored.any { it.id == "p5" })
        session.loadBack("p5")
        assertEquals(500, session.stored.size); assertEquals("p1", session.stored.first().id)
        transport.stamp = "t2"; transport.history = 501
        session.refresh(force = true)
        assertTrue("The next read keeps the post in view", session.stored.any { it.id == "p5" })
        val reads = transport.details.size
        session.loadBack("p5")
        assertEquals("A post already read is not read again", reads, transport.details.size)
    }

    @Test fun aSearchFindsAPostAnywhereInTheChat() = runTest {
        val transport = FakeTransport().apply {
            history = 2_500; page = 1_000
            words = { when (it) { 3 -> "The **staging** key rotates"; 7 -> TeamText.UNREADABLE + "staging"; 2_400 -> "Staging\nkey is [here](https://example.com/vault)"; else -> "hi" } }
        }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val search = session.search()
        search.match("staging key")
        assertFalse("Nothing is read yet", search.complete)
        search.read()
        assertEquals(listOf(Int.MAX_VALUE, 1_500, 500), transport.befores)
        search.match("staging key")
        assertEquals("Newest first, in any case, as it reads", listOf("p2400", "p3"), search.hits.map { it.id })
        assertTrue(search.complete); assertTrue("p7 did not decrypt", search.unreadable)
        search.hits.last().excerpt.let { assertEquals("staging key", it.text.substring(it.mention!!)) }
        search.match("example.com/VAULT")
        assertEquals("A link's address", listOf("p2400"), search.hits.map { it.id })
        search.match("nothing like it")
        assertTrue(search.hits.isEmpty())

        session.showOlder(search.postsAround("p3"))
        assertEquals("p1", session.stored.first().id); assertEquals((1..2_500).map { "p$it" }, session.stored.map { it.id })
        transport.stamp = "t2"; transport.history = 2_501
        session.refresh(force = true)
        assertEquals("The next read keeps the post in view", (1..2_501).map { "p$it" }, session.stored.map { it.id })
        transport.stamp = "t3"; transport.history = 2_900
        session.refresh(force = true)
        assertEquals("A read past the ones shown leaves no gap", "p2701", session.stored.first().id)
    }

    @Test fun aSearchThatFailsGoesOnFromThere() = runTest {
        val transport = FakeTransport().apply { history = 60; words = { "post $it" } }
        val search = ChannelSession("team", "chat-release", "Chat", transport).search()
        transport.failDetail = true
        search.read()
        assertTrue(search.failed)
        transport.failDetail = false
        search.read()
        assertFalse(search.failed)
        search.match("post 1")
        assertEquals(listOf(Int.MAX_VALUE, Int.MAX_VALUE, 20), transport.befores)
        assertEquals((19 downTo 10).map { "p$it" } + "p1", search.hits.map { it.id })
        assertTrue(search.complete); assertFalse(search.unreadable)
    }

    @Test fun aJumpToAPostNewerThanTheKeptCopyReadsTheChatAgain() = runTest {
        val transport = FakeTransport().apply { history = 60 }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        transport.stamp = "t2"; transport.history = 90
        session.loadBack("p61")
        assertTrue("The post added since the last read is there", session.stored.any { it.id == "p61" })
        assertEquals("One more read, of the usual size", listOf(ChannelSession.TAIL, ChannelSession.TAIL), transport.details)
    }

    @Test fun aJumpToAPostThatIsGoneOrCannotBeReadLeavesTheChat() = runTest {
        val transport = FakeTransport().apply { history = 500 }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        transport.failDetail = true
        session.loadBack("p5")
        assertEquals("p500", session.stored.last().id); assertEquals(200, session.stored.size)
        transport.failDetail = false
        session.loadBack("deleted")
        assertEquals("p500", session.stored.last().id)
        session.refresh(force = true)
        assertEquals("Later reads are the usual size again", ChannelSession.TAIL, transport.details.last())
    }

    /** With the chat closed nothing takes a failed post back into the composer before the next one fails. */
    @Test fun twoFailedPostsBothComeBackAndKeepNoDisputedReply() = runTest {
        val transport = FakeTransport().apply { failPost = true }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.replying = ai.nuphos.android.model.ChannelReply("m1", "D", "hi")
        session.send(ComposerSubmission("First"), "me", "Me", null, this)
        advanceUntilIdle()
        session.replying = ai.nuphos.android.model.ChannelReply("m2", "D", "other")
        session.send(ComposerSubmission("Second"), "me", "Me", null, this)
        advanceUntilIdle()
        assertEquals("First\n\nSecond", session.unsent?.text)
        assertNull(session.replying)
    }

    @Test fun aPostToAPausedComputerWaitsUntilItIsUpThenGoesOut() = runTest {
        val transport = FakeTransport().apply { onlineAfter = 2 }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        assertTrue(session.send(ComposerSubmission("Ship it"), "me", "Me", null, this, waking = ChannelSession.BoxWake("local_rt")) { "client-1" })
        // Shown at once, under "Starting computer…", and not posted while the computer is down.
        assertEquals(listOf("client-1"), session.sending.map { it.id })
        assertEquals("client-1", session.wakingPostId); assertEquals("client-1", session.waitingPostId)
        testScheduler.runCurrent()
        assertTrue(transport.posts.isEmpty())
        assertFalse("One post waits at a time", session.send(ComposerSubmission("Another"), "me", "Me", null, this))
        testScheduler.advanceUntilIdle()
        // The first check wakes it; the rest only ask, every 2 s.
        assertEquals(listOf("local_rt" to true, "local_rt" to false, "local_rt" to false), transport.statusChecks)
        assertEquals("Ship it", transport.posts.single().first)
        assertNull(session.wakingPostId); assertNull(session.waitingPostId); assertFalse(session.wakeFailed)
        assertTrue(session.sending.isEmpty())
    }

    @Test fun aComputerThatStaysDownFailsAfterAbout90sAndRetryWakesItAgain() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val start = testScheduler.currentTime
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, this, waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertEquals(1 + 45, transport.statusChecks.size)
        assertEquals(90_000L, testScheduler.currentTime - start)
        assertTrue(session.wakeFailed); assertNull(session.wakingPostId)
        // The post stays, held, with Retry over it; nothing was posted.
        assertEquals("client-1", session.waitingPostId); assertEquals(listOf("client-1"), session.sending.map { it.id })
        assertTrue(transport.posts.isEmpty())
        transport.onlineAfter = transport.statusChecks.size
        session.retryBoxWake(this)
        assertFalse(session.wakeFailed); assertEquals("client-1", session.wakingPostId)
        testScheduler.advanceUntilIdle()
        assertEquals("local_rt" to true, transport.statusChecks[46])
        assertEquals("client-1", transport.posts.single().second)
        assertFalse(session.wakeFailed); assertNull(session.waitingPostId)
    }

    @Test fun aWakingComputerStillReportingOfflineIsAskedAgain() = runTest {
        val transport = FakeTransport().apply { onlineAfter = 1; wakeConflict = ai.nuphos.android.data.AgentChatApi.Conflict.RuntimeBlocked("runtime_offline") }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, this, waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertEquals(2, transport.statusChecks.size)
        assertEquals("Ship it", transport.posts.single().first)
        assertFalse(session.wakeFailed)
    }

    @Test fun anyOtherWakeErrorFailsAtOnce() = runTest {
        val transport = FakeTransport().apply { wakeConflict = NuphosApi.Failure.Http(403, "Forbidden") }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, this, waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertEquals(1, transport.statusChecks.size)
        assertTrue(session.wakeFailed); assertTrue(transport.posts.isEmpty())
    }

    @Test fun aFailedWakeLeftAndOpenedAgainRetriesInTheNewScreen() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val composer = kotlinx.coroutines.CoroutineScope(coroutineContext + kotlinx.coroutines.Job())
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, composer, waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertTrue(session.wakeFailed)
        // Left: the composer's scope ends while the post is held with Retry over it.
        composer.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        // A Retry from the gone screen starts nothing and leaves Retry as it was, never "Starting computer…" for good.
        session.retryBoxWake(composer)
        assertTrue(session.wakeFailed); assertNull(session.wakingPostId)
        // Opened again: Retry runs in the new screen's scope, and the post goes out once the computer is up.
        val screen = kotlinx.coroutines.CoroutineScope(coroutineContext + kotlinx.coroutines.Job())
        transport.onlineAfter = transport.statusChecks.size
        session.retryBoxWake(screen)
        assertEquals("client-1", session.wakingPostId)
        testScheduler.advanceUntilIdle()
        assertEquals("client-1", transport.posts.single().second)
        assertNull(session.wakingPostId); assertNull(session.waitingPostId); assertFalse(session.wakeFailed)
        assertTrue(session.sending.isEmpty())
        // The chat is usable again.
        assertTrue(session.send(ComposerSubmission("Next"), "me", "Me", null, screen) { "client-2" })
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("client-1", "client-2"), transport.posts.map { it.second })
        screen.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
    }

    @Test fun aRetriedWakeStillPostsWhenTheScreenLeavesMidPost() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val screen = kotlinx.coroutines.CoroutineScope(coroutineContext + kotlinx.coroutines.Job())
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, screen, waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertTrue(session.wakeFailed)
        // Retry in the transcript's scope; this time the computer comes up, and the post is slow to land.
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        transport.heldPost = held
        transport.onlineAfter = transport.statusChecks.size
        session.retryBoxWake(screen)
        testScheduler.advanceUntilIdle()
        // The wake succeeded and the post is on its way: the wake row is gone.
        assertNull(session.wakingPostId); assertNull(session.waitingPostId)
        assertTrue(transport.posts.isEmpty())
        // The screen's scope ends while the post is in flight.
        screen.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        testScheduler.advanceUntilIdle()
        held.complete(Unit)
        testScheduler.advanceUntilIdle()
        // The post still went out, once, and nothing is left reading as sending.
        assertEquals("client-1", transport.posts.single().second)
        assertTrue(session.sending.isEmpty())
        assertNull(session.sendError)
    }

    @Test fun leavingWhileTheComputerWakesNeverPostsLater() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val composer = kotlinx.coroutines.CoroutineScope(coroutineContext + kotlinx.coroutines.Job())
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, composer, waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceTimeBy(5_000)
        composer.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        transport.onlineAfter = 0
        testScheduler.advanceUntilIdle()
        assertTrue(transport.posts.isEmpty()); assertTrue(session.sending.isEmpty())
        assertNull(session.wakingPostId); assertNull(session.waitingPostId); assertFalse(session.wakeFailed)
        // The chat takes a new post again.
        assertTrue(session.send(ComposerSubmission("Again"), "me", "Me", null, this) { "client-2" })
    }

    @Test fun aPostWithoutAPausedComputerNeverAsksForIt() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.send(ComposerSubmission("Ship it"), "me", "Me", null, this) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertTrue(transport.statusChecks.isEmpty()); assertEquals(1, transport.posts.size)
    }

    /**
     * Cut mid-chat: the stream ends, then the route answers 503 twice, then the stream is back. While it
     * is down the chat polls every 4 s; once it is back up the chat is read at once and polling stops.
     */
    @Test fun aCutPushFallsBackToThePollAndFollowsThePushAgainOnceItIsBack() = runTest {
        val transport = FakeTransport()
        val cut = kotlinx.coroutines.CompletableDeferred<Unit>()
        var connects = 0
        transport.pushes = { opened, _ ->
            when (++connects) {
                1 -> { opened(); cut.await(); true }
                2, 3 -> throw ai.nuphos.android.data.SseClient.Failure.BadStatus(503, "Service Unavailable")
                else -> { opened(); kotlinx.coroutines.awaitCancellation() }
            }
        }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        val polling = launch { session.poll() }
        testScheduler.runCurrent()
        val full = ChannelSession.TAIL
        testScheduler.advanceTimeBy(2 * ChannelSession.POLL_MS)
        testScheduler.runCurrent()
        assertEquals("Up: read once and as the stream came up, no poll", listOf(full, full), transport.details)
        cut.complete(Unit)
        testScheduler.runCurrent()
        // Reconnects back off 1 s, 2 s, then 4 s: down for about 7 s, so polls land in that window.
        testScheduler.advanceTimeBy(6_000)
        testScheduler.runCurrent()
        assertEquals("Two 503s came after the stream ended", 3, connects)
        assertTrue("Down, the chat polls again: ${transport.details}", 1 in transport.details.drop(2))
        testScheduler.advanceTimeBy(2_000)
        testScheduler.runCurrent()
        assertEquals("The stream is back", 4, connects)
        assertEquals("Back up, the chat is read at once", full, transport.details.last())
        val reads = transport.details.size
        testScheduler.advanceTimeBy(3 * ChannelSession.POLL_MS)
        testScheduler.runCurrent()
        assertEquals("Back up, the poll stops again", reads, transport.details.size)
        polling.cancel(); polling.join()
    }

    /** The open chat follows the server's change push (#3906): read at once, never polled while it is up. */
    @Test fun aPushedChangeIsReadAtOnceAndTheChatIsNotPolledWhileThePushIsUp() = runTest {
        val transport = FakeTransport()
        val dropped = kotlinx.coroutines.CompletableDeferred<Unit>()
        var push: (String) -> Unit = {}
        transport.pushes = { opened, changed ->
            // Once dropped, the stream never comes back up in this test.
            if (dropped.isCompleted) kotlinx.coroutines.awaitCancellation()
            opened(); push = changed; dropped.await(); true
        }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        val polling = launch { session.poll() }
        testScheduler.runCurrent()
        val full = ChannelSession.TAIL
        assertEquals("The first read, and one as the stream comes up", listOf(full, full), transport.details)
        testScheduler.advanceTimeBy(3 * ChannelSession.POLL_MS)
        testScheduler.runCurrent()
        assertEquals("No poll while the stream is up", listOf(full, full), transport.details)
        push("another-chat")
        testScheduler.runCurrent()
        assertEquals("Another chat's change is not read", 2, transport.details.size)
        repeat(5) { push("chat-release") }
        testScheduler.runCurrent()
        assertEquals("A burst of changes is read at once, and once", listOf(full, full, full), transport.details)
        dropped.complete(Unit)
        testScheduler.advanceTimeBy(ChannelSession.POLL_MS + 1)
        testScheduler.runCurrent()
        assertTrue("With the stream down the chat polls again", 1 in transport.details.drop(3))
        polling.cancel(); polling.join()
    }

    @Test fun probeSkipsTheFullReadUntilTheChatChanges() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        assertEquals(listOf(ChannelSession.TAIL), transport.details)
        assertEquals("release-planning", session.title); assertEquals(1, session.posts.size); assertEquals(1L, session.activitySeq)
        session.refresh()
        assertEquals("An unchanged probe does not read again", listOf(ChannelSession.TAIL, 1), transport.details)
        assertEquals(2, transport.agentsCalls)
        transport.stamp = "t2"; transport.count = 2
        session.refresh()
        assertEquals(listOf(ChannelSession.TAIL, 1, 1, ChannelSession.TAIL), transport.details)
        assertEquals(3, transport.agentsCalls); assertEquals(2L, session.activitySeq)
    }

    /** A computer coming back changes only who is here, not the posts: the chat shows it without a post. */
    @Test fun presenceIsReadEvenWhenThePostsAreUnchanged() = runTest {
        val transport = FakeTransport()
        val offline = ChannelAgent("bot-1", "Release Lead", presence = BotPresence("offline", "computer_offline"))
        transport.listed = listOf(offline)
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        assertNotNull(ChannelAgent.offlineStrip(session.agents, session.botId))
        transport.listed = listOf(offline.copy(presence = BotPresence("online")))
        session.refresh()
        assertNull("Back online without a post", ChannelAgent.offlineStrip(session.agents, session.botId))
        session.refresh(probe = false)
        assertEquals("Neither read the posts again", listOf(ChannelSession.TAIL, 1), transport.details)
    }

    @Test fun aTeammatesBotPostsWithItsOwnFace() = runTest {
        val transport = FakeTransport()
        transport.listed = listOf(ChannelAgent("teammates-bot", "書記官", ownerId = "teammate", avatar = "07-ada"))
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        assertEquals("07-ada", BotFaces.face("teammates-bot"))
    }

    @Test fun renamingTheBotReadsTheChatAgainWithoutAPost() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        transport.title = "Scout"
        session.refresh()
        assertEquals(listOf(ChannelSession.TAIL, 1, ChannelSession.TAIL), transport.details)
        assertEquals("Scout", session.title); assertEquals("Scout", session.faces.single().name)
        transport.avatar = "07"
        session.refresh()
        assertEquals("A new face reads it again too", listOf(ChannelSession.TAIL, 1, ChannelSession.TAIL, 1, ChannelSession.TAIL), transport.details)
        session.refresh()
        assertEquals("Then it is unchanged", 6, transport.details.size)
    }

    /** The chat list reads a chat too, so two reads can be under way at once (#8665). */
    @Test fun anOlderReadThatLandsLastIsDropped() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        val slow = kotlinx.coroutines.CompletableDeferred<Unit>()
        transport.heldDetail = slow
        val older = launch { session.refresh(force = true) }
        advanceUntilIdle()
        transport.heldDetail = null; transport.count = 2; transport.landed = "m2"
        assertTrue(session.refresh(force = true))
        assertEquals(listOf("m1", "m2"), session.posts.map { it.id })
        slow.complete(Unit); older.join()
        assertEquals("The older read took the newest post away", listOf("m1", "m2"), session.posts.map { it.id })
        assertEquals(2L, session.activitySeq)
    }

    @Test fun aRefreshSaysWhetherItCouldRead() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        assertTrue(session.refresh(force = true))
        assertTrue("An unchanged probe read the chat", session.refresh())
        transport.failDetail = true
        assertFalse(session.refresh(force = true))
        assertFalse(session.refresh())
        transport.failDetail = false
        assertTrue(session.refresh(force = true))
    }

    @Test fun theProbeSeesActivityThatLandsAfterThePost() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        // Read between the server's two writes: the post is there, its activity not yet.
        transport.stamp = "t2"; transport.count = 2; transport.activity = 1
        session.refresh()
        assertEquals(1L, session.activitySeq)
        val reads = transport.details.size
        transport.activity = 2
        session.refresh()
        assertEquals("The stamp did not change, the activity did", 2L, session.activitySeq)
        assertEquals("Only the probe ran", reads + 1, transport.details.size)
        transport.activity = 1
        session.refresh()
        assertEquals("Activity never goes back", 2L, session.activitySeq)
    }

    @Test fun aReadMarkerRetriesUntilItLandsAndIsNotRepeated() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        val marks = mutableListOf<Long>()
        var fail = true
        val mark: suspend (Long) -> Unit = { marks += it; if (fail) error("offline") }
        session.readUpToNewest(mark)
        assertTrue("Nothing to mark before the first read", marks.isEmpty())
        val before = session.reads
        session.refresh(force = true)
        assertTrue("Every read gives a failed marker its retry", session.reads > before)
        session.readUpToNewest(mark); session.readUpToNewest(mark)
        assertEquals(listOf(1L, 1L), marks)
        fail = false
        session.readUpToNewest(mark); session.readUpToNewest(mark)
        assertEquals("It landed once, and is not sent again", listOf(1L, 1L, 1L), marks)
        transport.stamp = "t2"; transport.count = 2
        session.refresh()
        session.readUpToNewest(mark)
        assertEquals(listOf(1L, 1L, 1L, 2L), marks)
    }

    @Test fun leavingDuringAReadMarkerCancelsIt() = runTest {
        val session = ChannelSession("team", "chat-release", "Chat", FakeTransport())
        session.refresh(force = true)
        var calls = 0
        val cancelled = runCatching { session.readUpToNewest { calls++; throw kotlinx.coroutines.CancellationException("left") } }
        assertTrue(cancelled.exceptionOrNull() is kotlinx.coroutines.CancellationException)
        session.readUpToNewest { calls++ }
        assertEquals("A cancelled marker is still owed", 2, calls)
    }

    @Test fun aFailedFileReadIsRetriedNotCached() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        try { session.transferGroup("g1"); fail() } catch (_: IllegalStateException) { }
        transport.failAttachment = false
        assertEquals("g1", session.transferGroup("g1").groupId)
        assertEquals(listOf("g1", "g1"), transport.attachments)
    }

    @Test fun aPostShowsAtOnceUploadsFirstAndIsNotShownTwice() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val file = ComposerAttachment(name = "crash.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        assertTrue(session.send(ComposerSubmission("  Ship it  ", listOf(file)), "me", "Me", null, this) { "client-1" })
        assertEquals(listOf("client-1"), session.sending.map { it.id })
        assertTrue("Shown at once, before the chat returns it", session.posts.last().sending)
        assertEquals(listOf("crash.png"), session.sendingAttachments["client-1"]?.map { it.name })
        assertEquals("post.client-1", session.lastSubmittedKey)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(listOf("crash.png")), transport.uploads)
        assertEquals(Triple("Ship it", "client-1", "64b5f1c2e4b0a1d2c3e4f5a9"), transport.posts.single())
        // The chat returned the post under the same id: it shows once, as stored.
        assertTrue(session.sending.isEmpty()); assertTrue(session.sendingAttachments.isEmpty())
        assertEquals(1, session.posts.count { it.id == "client-1" }); assertFalse(session.posts.last().sending)
    }

    @Test fun aSendingPostKeepsHowFarItsFilesHaveUploaded() = runTest {
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        val uploading = AttachmentTransfers.Progress(AttachmentTransfers.Stage.Uploading, "a1", 1_234_567, 5_000_000)
        val transport = FakeTransport().apply {
            heldUpload = held
            progress = listOf(AttachmentTransfers.Progress(AttachmentTransfers.Stage.Intent), uploading)
        }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val photo = ComposerAttachment(name = "crash.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        assertTrue(session.send(ComposerSubmission("Ship it", listOf(photo)), "me", "Me", null, this) { "client-1" })
        testScheduler.runCurrent()
        assertEquals("A sending post in a Bot's chat says how far its files have uploaded", uploading, session.sendingProgress["client-1"])
        held.complete(Unit)
        testScheduler.advanceUntilIdle()
        // Posted and returned by the chat: nothing is left uploading.
        assertTrue(session.sendingProgress.isEmpty())
    }

    @Test fun aPostWhoseFilesAreUpReadsAsSendingUntilTheChatHasIt() = runTest {
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        val transport = FakeTransport().apply {
            heldPost = held
            progress = listOf(AttachmentTransfers.Progress(AttachmentTransfers.Stage.Uploading, "a1", 5_000_000, 5_000_000))
        }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val photo = ComposerAttachment(name = "crash.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        assertTrue(session.send(ComposerSubmission("Ship it", listOf(photo)), "me", "Me", null, this) { "client-1" })
        testScheduler.runCurrent()
        // Every byte is out and the post itself is on its way: it reads as sending, as on iOS.
        assertEquals("A post whose files are up reads as sending until the chat has it", true, session.sendingProgress["client-1"]?.filesSent)
        held.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertTrue(session.sendingProgress.isEmpty())
    }

    /** A Bot's Direct Share shortcut is pushed only for a post that went out for the identity that sent it (#5751). */
    @Test fun postedRunsOnceOnlyForAPostThatWentOutAndIsStillAllowed() = runTest {
        val transport = FakeTransport()
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        var posted = 0
        assertTrue(session.send(ComposerSubmission("Hello"), "me", "Me", null, this, posted = { posted++ }) { "client-1" })
        testScheduler.advanceUntilIdle()
        assertEquals(1, posted)

        // Signed out while the files uploaded: nothing is posted, and no shortcut is pushed.
        var allowed = true
        val held = kotlinx.coroutines.CompletableDeferred<Unit>()
        transport.heldUpload = held
        val photo = ComposerAttachment(name = "crash.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        assertTrue(session.send(ComposerSubmission("Again", listOf(photo)), "me", "Me", null, this, { allowed }, { posted++ }) { "client-2" })
        testScheduler.runCurrent()
        allowed = false
        held.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("client-1"), transport.posts.map { it.second })
        assertEquals(1, posted)

        // Refused before anything starts: nothing is uploaded either.
        assertFalse(session.send(ComposerSubmission("Third", listOf(photo)), "me", "Me", null, this, { false }, { posted++ }) { "client-3" })
        testScheduler.advanceUntilIdle()
        assertEquals(1, transport.uploads.size)
        assertEquals(1, posted)

        // A post that failed goes back into the composer without a shortcut.
        allowed = true
        transport.heldUpload = null
        transport.failPost = true
        assertTrue(session.send(ComposerSubmission("Fourth"), "me", "Me", null, this, { allowed }, { posted++ }) { "client-4" })
        testScheduler.advanceUntilIdle()
        assertEquals(1, posted)
        assertEquals("Fourth", session.unsent?.text)
    }

    @Test fun aFailedPostIsRemovedRestoredAndRetriedUnderTheSameId() = runTest {
        val transport = FakeTransport().apply { failPost = true }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        var ids = 0
        val submission = ComposerSubmission("Hello")
        assertTrue(session.send(submission, "me", "Me", null, this) { "client-${++ids}" })
        testScheduler.advanceUntilIdle()
        assertTrue(session.sending.isEmpty())
        assertEquals(submission, session.unsent)
        assertEquals("Synthetic post failure", session.sendError)
        // A retry of the same content reuses the id, so a post that did land is not doubled.
        transport.failPost = false
        assertTrue(session.send(submission, "me", "Me", null, this) { "client-${++ids}" })
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("client-1", "client-1"), transport.posts.map { it.second })
        // New content gets a new id.
        assertTrue(session.send(ComposerSubmission("Something else"), "me", "Me", null, this) { "client-${++ids}" })
        testScheduler.advanceUntilIdle()
        assertEquals("client-2", transport.posts.last().second)
        assertFalse(session.send(ComposerSubmission("   "), "me", "Me", null, this))
    }

    @Test fun aScopeChangeDuringUploadNeverPostsOrRestores() = runTest {
        val transport = FakeTransport().apply { heldUpload = kotlinx.coroutines.CompletableDeferred() }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        var current = true
        val file = ComposerAttachment(name = "crash.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        assertTrue(session.send(ComposerSubmission("Ship it", listOf(file)), "me", "Me", null, this, { current }) { "client-1" })
        testScheduler.advanceUntilIdle()
        assertEquals(1, transport.uploads.size)
        // The account, workspace or consent changes while the files upload.
        current = false
        transport.heldUpload!!.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertTrue("No late post", transport.posts.isEmpty())
        assertTrue(session.sending.isEmpty()); assertNull(session.unsent); assertNull(session.sendError)
        assertFalse("A stale composer cannot start another post", session.send(ComposerSubmission("Again"), "me", "Me", null, this, { current }))
    }

    @Test fun leavingDuringUploadCancelsWithoutPostingOrRestoring() = runTest {
        val transport = FakeTransport().apply { heldUpload = kotlinx.coroutines.CompletableDeferred() }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val composer = kotlinx.coroutines.CoroutineScope(coroutineContext + kotlinx.coroutines.Job())
        val file = ComposerAttachment(name = "crash.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        assertTrue(session.send(ComposerSubmission("Ship it", listOf(file)), "me", "Me", null, composer) { "client-1" })
        testScheduler.advanceUntilIdle()
        composer.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        transport.heldUpload!!.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertTrue(transport.posts.isEmpty())
        assertTrue(session.sending.isEmpty()); assertNull(session.unsent); assertNull(session.sendError)
    }

    @Test fun aReplyQuotesItsPostIsSentAndComesBackAfterAFailure() = runTest {
        val transport = FakeTransport().apply { failPost = true }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val original = session.posts.first()
        assertEquals(original.id, original.asReply().id)
        session.reply(original)
        // Choosing the same post again still asks for the keyboard.
        session.reply(original)
        assertEquals(2, session.replyRequests)
        session.send(ComposerSubmission("On it"), "me", "Me", null, this) { "client-1" }
        // Shown with its quote at once, and the chip is cleared.
        assertEquals(original.asReply(), session.sending.single().replyTo)
        assertEquals(null, session.replying)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf<String?>(original.id), transport.replies)
        // A failed send puts the chip back with the text.
        assertEquals(original.asReply(), session.replying)
    }

    /** A failed post comes back with whom it mentions, a reply too, and two that failed keep both. */
    @Test fun theMentionedPeopleGoWithThePostAndItsRetry() = runTest {
        val transport = FakeTransport().apply { failPost = true }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        val ann = PersonMention("ann", "Ann"); val ben = PersonMention("ben", "Ben")
        session.reply(session.posts.first())
        session.send(ComposerSubmission("@Ann look", mentions = listOf(ann)), "me", "Me", null, this) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(ann), session.unsent?.mentions)
        session.send(ComposerSubmission("@Ben @Ann too", mentions = listOf(ben, ann)), "me", "Me", null, this) { "client-2" }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(ann, ben), session.unsent?.mentions)
        transport.failPost = false
        session.send(requireNotNull(session.unsent), "me", "Me", null, this) { "client-3" }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(listOf("ann"), listOf("ben", "ann"), listOf("ann", "ben")), transport.mentioned)
        assertEquals("m1", transport.replies.first())
    }

    @Test fun aPostThatWaitedForItsComputerStillMentionsPeople() = runTest {
        val transport = FakeTransport().apply { onlineAfter = 2 }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        session.send(ComposerSubmission("@Ann ship it", mentions = listOf(PersonMention("ann", "Ann"))), "me", "Me", null, this,
            waking = ChannelSession.BoxWake("local_rt")) { "client-1" }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(listOf("ann")), transport.mentioned)
    }

    @Test fun aRetryMatchesTheSameFilesNotTheSameNames() = runTest {
        val transport = FakeTransport().apply { failPost = true }
        val session = ChannelSession("team", "chat-release", "Chat", transport)
        session.refresh(force = true)
        var ids = 0
        val first = ComposerAttachment(name = "photo.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(1)))
        val submission = ComposerSubmission("Look", listOf(first))
        session.send(submission, "me", "Me", null, this) { "client-${++ids}" }
        testScheduler.advanceUntilIdle()
        // The post put back after a failure keeps its id.
        session.send(session.unsent!!, "me", "Me", null, this) { "client-${++ids}" }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("client-1", "client-1"), transport.posts.map { it.second })
        // Same caption, a newly picked file with the same name: a new post, never the old id.
        val other = ComposerAttachment(name = "photo.png", kind = ComposerAttachment.Kind.Image(byteArrayOf(2)))
        session.send(ComposerSubmission("Look", listOf(other)), "me", "Me", null, this) { "client-${++ids}" }
        testScheduler.advanceUntilIdle()
        assertEquals("client-2", transport.posts.last().second)
    }

    @Test fun aFailedPostShowsTheServerReasonButNeverARawPayload() {
        val reason = ai.nuphos.android.data.AgentChatApi.conflict(500, """{"error":{"message":"Synthetic post failure"}}""")
        assertEquals("Synthetic post failure", ChannelSession.postFailureMessage(reason))
        assertEquals("Check your connection and try again.", ChannelSession.postFailureMessage(ai.nuphos.android.data.AgentChatApi.conflict(502, "<html>bad gateway</html>")))
        assertEquals("Check your connection and try again.", ChannelSession.postFailureMessage(java.io.IOException("socket")))
    }

    @Test fun chatsAreTheirOwnListingAndLaunchOnBots() {
        val query = NuphosApi.conversationQuery("team", scope = ConversationScope.Shared, channels = true).toMap()
        assertEquals("channel", query["kind"]); assertEquals("shared", query["scope"]); assertEquals("activity", query["sort"])
        assertNull(NuphosApi.conversationQuery("team")["kind"])
        assertEquals(HomePage.Chats, HomePage.launch)
        assertEquals(HomePage.Chats, HomePage.entries.first())
    }

    @Test fun detailDecodesOwnerAndIsOwnerForChannelSession() = runTest {
        val ownerDetail: AgentConversationDetail = Http.json.decodeFromString(
            """{"kind":"channel","owner":{"id":"jordan","name":"Jordan"},"isOwner":false}"""
        )
        assertEquals("jordan", ownerDetail.owner?.id)
        assertEquals(false, ownerDetail.isOwner)
        val transport = object : ChannelSession.Transport {
            override suspend fun detail(tail: Int) = ownerDetail
            override suspend fun agents() = emptyList<ChannelAgent>()
            override suspend fun attachment(groupId: String) = error("unused")
            override suspend fun upload(attachments: List<ComposerAttachment>) = error("unused")
            override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) = error("unused")
        }
        val session = ChannelSession("team", "bot-dm", "Release Bot", transport)
        assertTrue(session.refresh(force = true))
        assertEquals("jordan", session.ownerId)
        assertFalse(session.isOwner)
    }

    @Test fun detailAndRowsDecodeKind() {
        val detail: AgentConversationDetail = Http.json.decodeFromString("""{"kind":"channel","messageCount":3,"timelineEvents":[{"kind":"agents_paused","at":"2026-11-03T09:33:00Z","text":"Paused"}]}""")
        assertTrue(detail.isChannel); assertEquals(3, detail.messageCount); assertEquals("agents_paused", detail.timelineEvents.single().kind)
        val row: ai.nuphos.android.model.AgentConversation = Http.json.decodeFromString("""{"sessionId":"c","kind":"channel"}""")
        assertTrue(row.isChannel)
        assertFalse(Http.json.decodeFromString<ai.nuphos.android.model.AgentConversation>("""{"sessionId":"a"}""").isChannel)
    }
}

private operator fun List<Pair<String, String>>.get(key: String) = toMap()[key]
