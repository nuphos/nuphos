package ai.nuphos.android.chats

import ai.nuphos.android.data.Http
import ai.nuphos.android.data.LanguageInterceptor
import ai.nuphos.android.model.BotPresence
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelAgentsEnvelope
import okhttp3.Interceptor
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import org.junit.Assert.*
import org.junit.Test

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

    @Test fun aGroupChatSaysNothingAboutAMemberBotWhoseComputerIsOffline() {
        val agents = listOf(agent("a", "Atlas", online), agent("b", "Scribe", offline))
        assertNull(ChannelAgent.offlineStrip(agents, botId = null))
        assertNull("Nor a Bot's own chat about another Bot", ChannelAgent.offlineStrip(agents, botId = "a"))
    }

    @Test fun aBotsOwnChatShowsTheTasksOfflineStrip() {
        assertEquals("The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.",
            ChannelAgent.offlineStrip(listOf(agent("b", "Scribe", offline)), botId = "b"))
    }

    @Test fun aBotsOwnChatSaysWhyItsAgentIsUnavailable() { // #8830
        val gone = """{"state":"offline","reason":"agent_unavailable","message":"Codex is not installed on this computer."}"""
        assertEquals("Codex is not installed on this computer.",
            ChannelAgent.offlineStrip(listOf(agent("b", "Scribe", gone)), botId = "b"))
        assertNull(ChannelAgent.offlineStrip(listOf(agent("b", "Scribe", gone)), botId = null))
    }

    @Test fun theMemberListShowsEachStateWithDesktopsWordAndColour() {
        val green = BotPresence.Tone.Ready; val amber = BotPresence.Tone.Waiting; val red = BotPresence.Tone.Down
        assertEquals(green to "Online", BotPresence("online").tag)
        assertEquals(green to "Busy", BotPresence("busy").tag)
        assertEquals(red to "Offline", BotPresence("offline", "computer_offline").tag)
        assertEquals(amber to "Needs sign-in", BotPresence("offline", "sign_in_required").tag)
        assertEquals(red to "Out of usage", BotPresence("offline", "usage_limit", "2026-11-18T18:00:00.000Z").tag)
        for (reason in listOf("runtime_deleted", "runtime_disabled", "owner_removed", "a_reason_this_build_does_not_know")) {
            assertEquals(reason, red to "Unavailable", BotPresence("offline", reason).tag)
        }
    }

    @Test fun aBotThatCannotReplyShowsTheSentenceTheBackendSends() { // #7214
        val sent = Http.json.decodeFromString<BotPresence>("""{"state":"offline","reason":"sign_in_required",
            "message":"This Bot is signed out on its computer.","action":"sign_in"}""")
        assertEquals("This Bot is signed out on its computer.", sent.note())
        assertEquals("An older backend sends no sentence", "This Bot can’t reply right now.", BotPresence("offline", "usage_limit").note())
        assertEquals("This Bot can’t reply right now.", BotPresence("offline", "owner_removed", message = " ").note())
        for (presence in listOf(BotPresence("online"), BotPresence("busy"))) assertNull(presence.toString(), presence.note())
    }

    @Test fun everyRequestAsksForTheAppsLanguageUnlessItAlreadyNamesOne() { // #7214
        fun sent(request: Request): Request? {
            var out: Request? = null
            val chain = java.lang.reflect.Proxy.newProxyInstance(javaClass.classLoader, arrayOf(Interceptor.Chain::class.java)) { _, method, args ->
                when (method.name) {
                    "request" -> request
                    "proceed" -> (args!![0] as Request).also { out = it }.let {
                        Response.Builder().request(it).protocol(Protocol.HTTP_1_1).code(200).message("OK").build()
                    }
                    else -> throw UnsupportedOperationException(method.name)
                }
            } as Interceptor.Chain
            LanguageInterceptor { "zh-TW" }.intercept(chain)
            return out
        }
        val plain = Request.Builder().url("https://nuphos.test/agent/conversations").build()
        assertEquals("zh-TW", sent(plain)?.header("Accept-Language"))
        assertEquals("ja", sent(plain.newBuilder().header("Accept-Language", "ja").build())?.header("Accept-Language"))
    }

    @Test fun aBotOutOfUsageAlsoSaysWhenItCanReplyAgainWhileThatIsStillAhead() {
        val now = java.time.Instant.parse("2026-12-15T10:00:00Z")
        fun out(resetsAt: String) = BotPresence("offline", "usage_limit", resetsAt, "This Bot ran out of usage.")
        assertEquals("This Bot ran out of usage. It can reply again in 3h 20m.", out("2026-12-15T13:20:00.000Z").note(now))
        assertEquals("This Bot ran out of usage.", out("2026-12-15T09:00:00.000Z").note(now))
    }

    @Test fun onlyAnOfflineComputerShowsTheStrip() {
        for (presence in listOf(online, """{"state":"busy"}""", """{"state":"offline","reason":"sign_in_required"}""",
            """{"state":"offline","reason":"usage_limit"}""", """{"state":"offline","reason":"runtime_deleted"}""", null)) {
            assertNull(presence, ChannelAgent.offlineStrip(listOf(agent("b", "Scribe", presence)), botId = "b"))
        }
    }
}
