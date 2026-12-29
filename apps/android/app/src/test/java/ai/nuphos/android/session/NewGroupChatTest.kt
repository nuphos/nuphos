package ai.nuphos.android.session

import ai.nuphos.android.data.BotActions
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.SessionSharingApi
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.TeamDirectoryBot
import ai.nuphos.android.model.TeamDirectoryMember
import ai.nuphos.android.model.TeamMember
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class NewGroupChatTest {
    private class Fake(var members: List<TeamMember> = emptyList(), var refuse: String? = null,
        var directory: List<TeamDirectoryMember>? = emptyList()) : NewGroupChat.Transport {
        val made = mutableListOf<Triple<String, List<String>, List<String>>>()
        override suspend fun members() = members
        override suspend fun directory() = directory ?: throw IllegalStateException("offline")
        override suspend fun create(title: String, people: List<String>, bots: List<String>): String? {
            refuse?.let { throw IllegalStateException(it) }
            made += Triple(title, people, bots); return "chat-${made.size}"
        }
    }
    private val bots = listOf(AgentConversation("bot-b", title = "Orbit"), AgentConversation("bot-a", title = "Atlas"))
    private val members = listOf(TeamMember("me", "Me"), TeamMember("u2", "Lena Park", "lena@example.com"),
        TeamMember("u1", "Omar Diaz", "omar@example.com"), TeamMember("gone", "Gone", removedAt = "2026-01-01T00:00:00Z"))

    @Test fun aNameIsCutAt200WithoutSplittingACharacter() {
        assertEquals("a".repeat(200), NewGroupChat.cut("a".repeat(250)))
        val emoji = "a".repeat(199) + "😀" + "b"
        assertEquals("a".repeat(199), NewGroupChat.cut(emoji))
        assertEquals("short", NewGroupChat.cut("short"))
    }

    @Test fun createSendsTheTrimmedNameWithPeopleAndBotsApart() = runBlocking {
        val fake = Fake(members)
        val state = NewGroupChat(fake, "me", bots).apply { load() }
        assertEquals(listOf("u2", "u1"), state.others.map { it.id })
        state.rename("  Launch room  ")
        listOf("u2", "bot-b", "u1", "bot-a").forEach(state::toggle)
        state.toggle("u2"); state.toggle("u2")
        assertEquals("chat-1", state.create())
        assertEquals(Triple("Launch room", listOf("u1", "u2"), listOf("bot-a", "bot-b")), fake.made.single())
    }

    @Test fun nobodyPickedStillMakesAChat() = runBlocking {
        val fake = Fake(members)
        assertEquals("chat-1", NewGroupChat(fake, "me", bots).create())
        assertEquals(Triple("", emptyList<String>(), emptyList<String>()), fake.made.single())
    }

    @Test fun aFailedCreateKeepsTheNameAndPicksAndSaysWhy() = runBlocking {
        val fake = Fake(members, refuse = "Chat limit reached")
        val state = NewGroupChat(fake, "me", bots)
        state.rename("Launch room"); state.toggle("u1")
        assertNull(state.create())
        assertEquals("Chat limit reached", state.failure)
        assertEquals("Launch room", state.name); assertEquals(setOf("u1"), state.picked); assertFalse(state.creating)
        state.dismissFailure(); fake.refuse = null
        assertEquals("chat-1", state.create())
        assertNull(state.failure)
    }

    @Test fun aloneOnlyWhenNoBotAndNobodyElse() = runBlocking {
        val state = NewGroupChat(Fake(listOf(TeamMember("me", "Me"))), "me", emptyList())
        assertFalse("Unknown until members load", state.alone)
        state.load(); assertTrue(state.alone)
        assertFalse(NewGroupChat(Fake(listOf(TeamMember("me"))), "me", bots).apply { load() }.alone)
    }

    @Test fun searchMatchesBotNamesAndPeopleByNameOrEmail() = runBlocking {
        val state = NewGroupChat(Fake(members), "me", bots).apply { load() }
        assertEquals(listOf("bot-a"), state.bots("atl").map { it.sessionId })
        assertEquals(listOf("u1"), state.people("OMAR@").map { it.id })
        assertEquals(listOf("u2"), state.people("lena").map { it.id })
        assertEquals(2, state.people(" ").size)
    }

    @Test fun anUnreadableTeamStillOffersTheBots() = runBlocking {
        val state = NewGroupChat(object : NewGroupChat.Transport {
            override suspend fun members(): List<TeamMember> = throw IllegalStateException("offline")
            override suspend fun directory(): List<TeamDirectoryMember> = throw IllegalStateException("offline")
            override suspend fun create(title: String, people: List<String>, bots: List<String>) = null
        }, "me", bots).apply { load() }
        assertEquals(emptyList<TeamMember>(), state.members)
        assertEquals(2, state.bots("").size); assertFalse(state.alone)
    }

    private val directory = listOf(
        TeamDirectoryMember("me", "Me", bots = listOf(TeamDirectoryBot("bot-a", "Atlas", public = true))),
        TeamDirectoryMember("u2", "Lena Park", "lena@example.com",
            listOf(TeamDirectoryBot("bot-m", "Mira", public = true), TeamDirectoryBot("bot-s", "Secret", public = false))))

    @Test fun aTeammatesPublicBotIsPickedAsABotNotAPerson() = runBlocking {
        val fake = Fake(members, directory = directory)
        val state = NewGroupChat(fake, "me", bots).apply { load() }
        assertEquals(listOf("bot-m" to "Mira · Lena Park"), state.teammateBots("").map { it.sessionId to it.name })
        assertEquals(1, state.teammateBots("lena@").size); assertEquals(0, state.teammateBots("atlas").size)
        listOf("bot-m", "bot-a", "u1").forEach(state::toggle)
        state.create()
        assertEquals(Triple("", listOf("u1"), listOf("bot-a", "bot-m")), fake.made.single())
    }

    @Test fun onlyATeammatesBotAmongThePicksBringsItsOwner() = runBlocking {
        val state = NewGroupChat(Fake(members, directory = directory), "me", bots)
        state.toggle("bot-m"); assertFalse("Unknown until the directory loads", state.teammateBotPicked)
        state.toggle("bot-m"); state.load()
        listOf("bot-a", "u2").forEach(state::toggle)
        assertFalse("Your own Bot and a person", state.teammateBotPicked)
        state.toggle("bot-m"); assertTrue(state.teammateBotPicked)
        state.toggle("bot-m"); assertFalse(state.teammateBotPicked)
    }

    @Test fun anUnknownViewerIsOfferedNoTeammatesBots() = runBlocking {
        val state = NewGroupChat(Fake(members, directory = directory), null, bots).apply { load() }
        assertEquals(0, state.teammateBots("").size)
        assertEquals(2, state.bots("").size)
    }

    @Test fun anUnreadableDirectoryLeavesTheViewersBotsAndTheTeam() = runBlocking {
        val state = NewGroupChat(Fake(members, directory = null), "me", bots).apply { load() }
        assertEquals(0, state.teammateBots("").size)
        assertEquals(2, state.bots("").size); assertEquals(2, state.others.size)
    }

    @Test fun aGroupChatIsMadeAsAGroupWithItsName() = runBlocking {
        val bodies = mutableListOf<JsonValue?>()
        BotActions.createChannel("synthetic", "team", group = true, title = "Launch room") { _, path, _, _, body ->
            assertEquals("agent/channels", path); bodies += body; """{"sessionId":"c"}"""
        }
        BotActions.createChannel("synthetic", "team", group = true) { _, _, _, _, body -> bodies += body; """{"sessionId":"c"}""" }
        assertEquals(JsonValue.obj("group" to JsonValue.Bool(true), "title" to JsonValue.Str("Launch room")), bodies[0])
        assertEquals(JsonValue.obj("group" to JsonValue.Bool(true)), bodies[1])
    }

    @Test fun everyonePickedIsInvitedInOneRequest() = runBlocking {
        var sent: JsonValue? = null
        SessionSharingApi("synthetic", "team", "c") { method, path, _, _, body ->
            assertEquals("POST", method); assertEquals("agent/conversations/c/participants", path); sent = body
            """{"generalAccess":"none","participants":[]}"""
        }.invite(listOf("u1", "u2"), grantComputerUse = false)
        assertEquals(JsonValue.obj("userIds" to JsonValue.Arr(listOf(JsonValue.Str("u1"), JsonValue.Str("u2"))),
            "grantComputerUse" to JsonValue.Bool(false)), sent)
    }
}
