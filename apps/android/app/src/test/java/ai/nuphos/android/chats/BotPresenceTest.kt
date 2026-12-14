package ai.nuphos.android.chats

import ai.nuphos.android.data.Http
import ai.nuphos.android.model.BotPresence
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelAgentsEnvelope
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

/** A chat reads each Bot's presence from its agents, as Desktop does (#3308). */
class BotPresenceTest {
    private fun agent(id: String, name: String, presence: String?) = Http.json.decodeFromString<ChannelAgent>(
        """{"sessionId":"$id","title":"$name"${presence?.let { ",\"presence\":$it" } ?: ""}}""")

    private val online = """{"state":"online"}"""
    private val offline = """{"state":"offline","reason":"computer_offline"}"""

    @Test fun theChatsAgentsCarryTheirPresenceAsTheServerSendsIt() {
        val listed = Http.json.decodeFromString<ChannelAgentsEnvelope>("""{"agents":[
            {"sessionId":"a","title":"Atlas","presence":{"state":"busy"}},
            {"sessionId":"b","title":"Scribe","presence":{"state":"offline","reason":"usage_limit","resetsAt":"2026-11-18T18:00:00.000Z"}},
            {"sessionId":"c","title":"Old"}]}""").agents
        assertEquals(BotPresence("busy"), listed[0].presence)
        assertEquals(BotPresence("offline", "usage_limit", "2026-11-18T18:00:00.000Z"), listed[1].presence)
        assertNull("A server without presence lists the agent all the same", listed[2].presence)
    }

    @Test fun aGroupChatNamesTheBotWhoseComputerIsOffline() {
        val agents = listOf(agent("a", "Atlas", online), agent("b", "Scribe", offline))
        assertEquals("Scribe’s computer is offline.", ChannelAgent.offlineStrip(agents, botId = null))
    }

    @Test fun aBotsOwnChatShowsTheTasksOfflineStrip() {
        assertEquals("The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.",
            ChannelAgent.offlineStrip(listOf(agent("b", "Scribe", offline)), botId = "b"))
    }

    @Test fun theMemberListShowsEachStateWithDesktopsWordAndColour() {
        val green = BotPresence.Tone.Ready; val amber = BotPresence.Tone.Waiting; val red = BotPresence.Tone.Down
        assertEquals(green to "Online", BotPresence("online").tag)
        assertEquals(green to "Busy", BotPresence("busy").tag)
        assertEquals(red to "Offline", BotPresence("offline", "computer_offline").tag)
        assertEquals(amber to "Needs sign-in", BotPresence("offline", "sign_in_required").tag)
        assertEquals(amber to "Out of usage", BotPresence("offline", "usage_limit", "2026-11-18T18:00:00.000Z").tag)
        for (reason in listOf("runtime_deleted", "runtime_disabled", "owner_removed", "a_reason_this_build_does_not_know")) {
            assertEquals(reason, red to "Unavailable", BotPresence("offline", reason).tag)
        }
    }

    @Test fun aBotThatCannotReplySaysWhyAndWhatNextToItsOwnerAndToEveryoneElse() { // #6838
        val now = Instant.parse("2026-11-18T15:00:00Z")
        val owner = BotPresence.Viewer(owner = true)
        val mate = BotPresence.Viewer(owner = false, ownerName = "Mia")
        fun note(reason: String, viewer: BotPresence.Viewer, resetsAt: String? = null) =
            BotPresence("offline", reason, resetsAt).note(viewer, now)
        val asleep = "The computer this Bot runs on is asleep or disconnected."
        assertEquals("$asleep Wake or reconnect the computer, or reopen Nuphos after an update. You can also switch this Bot to a Box or another runtime.",
            note("computer_offline", owner))
        assertEquals("$asleep Ask Mia to reconnect this Bot.", note("computer_offline", mate))
        assertEquals("$asleep Ask the Bot’s owner to fix this.", note("computer_offline", BotPresence.Viewer(owner = false)))
        assertEquals("This Bot is signed out on its computer. Sign in again on its computer, or switch this Bot to another runtime.",
            note("sign_in_required", owner))
        assertEquals("This Bot is signed out on its computer. Ask Mia to sign this Bot in again.", note("sign_in_required", mate))
        assertEquals("This Bot ran out of usage. It can reply again in 3h 20m.", note("usage_limit", mate, "2026-11-18T18:20:00Z"))
        assertEquals("This Bot ran out of usage. It can reply again once its usage resets.", note("usage_limit", owner))
        assertEquals("This Bot’s runtime was deleted. Switch this Bot to another runtime.", note("runtime_deleted", owner))
        assertEquals("This Bot’s runtime was turned off. Ask Mia to switch this Bot to another runtime.", note("runtime_disabled", mate))
        assertEquals("This Bot’s owner left the team. It needs a new owner before it can reply.", note("owner_removed", mate))
        for (presence in listOf(BotPresence("online"), BotPresence("busy"), BotPresence("offline", "a_reason_this_build_does_not_know"))) {
            assertNull(presence.toString(), presence.note(owner, now))
        }
    }

    @Test fun onlyAnOfflineComputerShowsTheStrip() {
        for (presence in listOf(online, """{"state":"busy"}""", """{"state":"offline","reason":"sign_in_required"}""",
            """{"state":"offline","reason":"usage_limit"}""", """{"state":"offline","reason":"runtime_deleted"}""", null)) {
            assertNull(presence, ChannelAgent.offlineStrip(listOf(agent("b", "Scribe", presence)), botId = null))
        }
    }
}
