package ai.nuphos.android

import ai.nuphos.android.data.GeneralAccess
import ai.nuphos.android.data.SessionAccess
import ai.nuphos.android.data.SharingTransport
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.PersonMention
import ai.nuphos.android.model.TeamMember
import ai.nuphos.android.ui.chat.SessionMention
import ai.nuphos.android.ui.chat.SessionMentionSource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class SessionMentionTest {
    @Test fun triggersOnlyForTrailingBoundedTokens() {
        listOf("@" to "", "@hello" to "hello", "context @hello" to "hello",
            "context\n@中文" to "中文", "@old @new" to "new", "@".plus("a".repeat(40)) to "a".repeat(40))
            .forEach { (text, query) -> assertEquals(text, query, SessionMention.query(text)) }
        listOf("", "name@example.com", "a@b", "@hello world", "@hello\n", "@" + "a".repeat(41))
            .forEach { assertNull(it, SessionMention.query(it)) }
    }

    @Test fun requiresTrailingCaretAndSupportsImeComposition() {
        assertNull(SessionMention.query(TextFieldValue("@abc", TextRange(1))))
        assertNull(SessionMention.query(TextFieldValue("@abc", TextRange(0, 4))))
        assertEquals("abc", SessionMention.query(TextFieldValue("@abc", TextRange(4), TextRange(1, 4))))
        assertEquals("abc", SessionMention.query(TextFieldValue("@abc", TextRange(4))))
    }

    @Test fun insertionPreservesPrefixAndAddsExactlyOneSpace() {
        val link = SessionMention.link("team", "session")
        assertEquals("https://nuphos.ai/teams/team/agent/session", link)
        assertEquals("first line\ncontext $link ", SessionMention.insert("first line\ncontext @abc", link))
        assertEquals("name@example.com", SessionMention.insert("name@example.com", link))
    }

    @Test fun filtersCurrentOtherTeamNonownedArchivedAndDuplicateRowsBeforeLimit() {
        val source = SessionMentionSource("team", "current") { emptyList() }
        val rows = listOf(
            AgentConversation("current"), AgentConversation("other", teamId = "other-team"),
            AgentConversation("shared", isOwner = false), AgentConversation("archived", archivedAt = Instant.EPOCH),
            AgentConversation("invalid/path"), AgentConversation("valid"), AgentConversation("valid"),
        ) + (1..8).map { AgentConversation("own-$it", teamId = "team", isOwner = true) }
        assertEquals(listOf("valid", "own-1", "own-2", "own-3", "own-4"),
            SessionMention.results(rows, source, "").map { it.sessionId })
    }

    @Test fun anAtFiltersTheListedRowsByTitleOrFirstMessage() {
        val source = SessionMentionSource("team") { emptyList() }
        val rows = listOf(AgentConversation("a", title = "Deploy agent"), AgentConversation("b", firstMessage = "deploy the docs"),
            AgentConversation("c", title = "Review"))
        assertEquals(listOf("a", "b"), SessionMention.results(rows, source, "DEPLOY").map { it.sessionId })
        assertEquals(listOf("c"), SessionMention.results(rows, source, "rev").map { it.sessionId })
    }

    @Test fun aGroupChatOffersItsOwnAgentsFirstThenTheViewersOtherChats() {
        // Pan's Bot is in the group but not in the viewer's chats; Deploy bot is in both.
        val agents = listOf(ChannelAgent("pan-bot", title = "Pan's Bot", ownerId = "pan", provider = "codex"),
            ChannelAgent("deploy-bot", title = "Deploy bot", ownerId = "viewer"))
        val mine = listOf(AgentConversation("deploy-bot", title = "Deploy bot", isOwner = true),
            AgentConversation("review", title = "Review", isOwner = true))
        val source = SessionMentionSource("team", chatAgentIds = setOf("pan-bot", "deploy-bot")) { emptyList() }
        val offered = SessionMention.chatFirst(agents, mine)
        assertEquals(listOf("pan-bot", "deploy-bot", "review"), SessionMention.results(offered, source, "").map { it.sessionId })
        assertEquals(listOf("pan-bot"), SessionMention.results(offered, source, "Pan's").map { it.sessionId })
        assertEquals("codex", offered.first().agentRuntime)
    }

    @Test fun aChatsOwnAgentIsPickedByNameAndAnyOtherAsItsLink() {
        val source = SessionMentionSource("team", chatAgentIds = setOf("pan-bot")) { emptyList() }
        assertNull(SessionMention.pickedLink(source, "pan-bot"))
        assertEquals("https://nuphos.ai/teams/team/agent/review", SessionMention.pickedLink(source, "review"))
    }

    @Test fun picksAreSentAsTheirLinks() {
        val links = mapOf("@Notes" to "https://nuphos.ai/teams/t/agent/s1", "@Notes v2" to "https://nuphos.ai/teams/t/agent/s2")
        assertEquals("ask https://nuphos.ai/teams/t/agent/s1 and https://nuphos.ai/teams/t/agent/s2 ",
            SessionMention.expand("ask @Notes and @Notes v2 ", links))
        assertEquals("no picks", SessionMention.expand("no picks", emptyMap()))
    }

    @Test fun knownLinksReadAsTheirNames() {
        val link = SessionMention.link("0123456789abcdef01234567", "bot-a")
        val titles = mapOf("bot-a" to "Sign-in [beta]")
        assertEquals("Ask [@Sign-in \\[beta\\]]($link) now", SessionMention.named("Ask $link now", titles::get))
        // Unknown conversations and links already written as markdown keep their text.
        val other = SessionMention.link("0123456789abcdef01234567", "other")
        assertEquals("see $other", SessionMention.named("see $other", titles::get))
        assertEquals("[here]($link)", SessionMention.named("[here]($link)", titles::get))
        assertEquals("<$link>", SessionMention.named("<$link>", titles::get))
    }

    private class Chat(private val ids: List<String>, private val team: List<TeamMember>) : SharingTransport {
        var memberReads = 0
        override suspend fun read() = SessionAccess(GeneralAccess.Invited, ids.map { SessionAccess.Participant(it, it, "", false, "reply") })
        override suspend fun members(): List<TeamMember> { memberReads++; return team }
        override suspend fun general(value: GeneralAccess): SessionAccess = error("Not used")
        override suspend fun invite(userId: String, grantComputerUse: Boolean): SessionAccess = error("Not used")
        override suspend fun remove(userId: String): SessionAccess = error("Not used")
    }

    @Test fun aChatsPeopleAreItsOwnWithoutTheViewerOrAnyoneRemoved() = runTest {
        val team = listOf(TeamMember("me", "Me"), TeamMember("ann", "Ann"), TeamMember("gone", "Gone", removedAt = "2026-11-01T00:00:00Z"), TeamMember("elsewhere", "Else"))
        assertEquals(listOf("ann"), SessionMention.chatPeople(Chat(listOf("me", "ann", "gone"), team), "me").map { it.id })
        // The viewer's own chat with a Bot has nobody to look up.
        for (ids in listOf(emptyList(), listOf("me"))) {
            val alone = Chat(ids, team)
            assertTrue(SessionMention.chatPeople(alone, "me").isEmpty())
            assertEquals(0, alone.memberReads)
        }
    }

    @Test fun peopleAreFoundByNameUsernameOrEmailBeforeTheLimit() {
        val rows = (1..7).map { TeamMember("p$it", "Person $it", "p$it@example.com", "user$it") } +
            TeamMember("mail", email = "solo@example.com", username = "handle") + TeamMember("blank", username = "nameless")
        assertEquals((1..6).map { "p$it" }, SessionMention.people(rows, "").map { it.id })
        assertEquals(listOf("p7"), SessionMention.people(rows, "PERSON 7").map { it.id })
        assertEquals(listOf("p7"), SessionMention.people(rows, "user7").map { it.id })
        assertEquals(listOf("p7"), SessionMention.people(rows, "p7@").map { it.id })
        // Without a name they are called by email, as the server does; with neither there is nothing to write.
        assertEquals("solo@example.com", SessionMention.personName(SessionMention.people(rows, "handle").single()))
        assertTrue(SessionMention.people(rows, "nameless").isEmpty())
    }

    @Test fun onlyPeopleStillNamedInTheDraftAreMentioned() {
        val ann = PersonMention("ann", "Ann"); val lee = PersonMention("lee", "Ann Lee")
        val picked = listOf(ann, lee)
        assertEquals(picked, SessionMention.mentioned("@Ann and @Ann Lee ", picked))
        assertEquals(listOf(lee), SessionMention.mentioned("hi @Ann Lee ", picked))
        assertEquals(listOf(ann), SessionMention.mentioned("@Ann请看, @Ann!", picked))
        for (text in listOf("", "Ann", "@An", "@Annabel", "@Ann2")) assertTrue(text, SessionMention.mentioned(text, picked).isEmpty())
        // Two people with one name: as many as the draft names, the last picked first.
        val other = PersonMention("ann-2", "Ann")
        assertEquals(listOf(other), SessionMention.mentioned("@Ann ", listOf(ann, other)))
        assertEquals(listOf(ann, other), SessionMention.mentioned("@Ann @Ann ", listOf(ann, other)))
        assertEquals(listOf(ann), SessionMention.mentioned("@Ann @Ann ", listOf(ann, ann)))
        // A Bot or Task whose name goes on from a person's is not that person.
        assertTrue(SessionMention.mentioned("@Ann notes ", listOf(ann), mapOf("@Ann notes" to "link")).isEmpty())
        // Nor is a chat's own agent, which is sent as its name.
        val agent = mapOf("@Ann Lee" to "@Ann Lee")
        assertTrue(SessionMention.mentioned("@Ann Lee ", listOf(ann), agent).isEmpty())
        assertEquals("@Ann Lee ", SessionMention.expand("@Ann Lee ", agent, listOf(ann)))
    }

    @Test fun aPickedPersonsNameIsSentAsItIs() {
        val links = mapOf("@Ann" to "https://nuphos.ai/teams/t/agent/s1")
        assertEquals("@Ann Lee and https://nuphos.ai/teams/t/agent/s1 ",
            SessionMention.expand("@Ann Lee and @Ann ", links, listOf(PersonMention("lee", "Ann Lee"))))
    }
}
