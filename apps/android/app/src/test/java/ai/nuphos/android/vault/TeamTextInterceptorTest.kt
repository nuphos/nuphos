package ai.nuphos.android.vault

import android.content.SharedPreferences
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.vault.TeamEnvelope.Place
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy

/** The app's side of the network against a server that answers what each test says. */
class TeamTextInterceptorTest {
    private val team = "64b5f1c2e4b0a1d2c3e4f501"
    private val key = ByteArray(32) { 0x22 }
    private val sent = mutableListOf<Pair<Request, String>>()
    private var state = """{"encryption":{"state":"on"}}"""
    private var stateCode = 200
    private var reply = "{}"
    private var type = "application/json"
    private var clock = 0L
    private var opens = 0

    private val client: OkHttpClient = OkHttpClient.Builder().addInterceptor(TeamTextInterceptor(ask = { ask(it) })).addInterceptor { chain ->
        val request = chain.request()
        sent += request to Buffer().also { request.body?.writeTo(it) }.readUtf8()
        val about = request.url.encodedPath == "/api/teams/$team"
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("").code(if (about) stateCode else 200)
            .body((if (about) state else reply).toResponseBody((if (about) "application/json" else type).toMediaType())).build()
    }.build()

    private fun ask(request: Request) = client.newCall(request).execute()

    @Before fun signedIn() {
        TeamKeys.lock()
        TeamKeys.forgetEncrypted()
        TeamKeys.now = { clock }
        hold(TeamKeys.Held(mapOf(2 to key)))
    }

    @After fun signedOut() { TeamKeys.lock(); TeamKeys.forgetEncrypted(); TeamKeys.host = null }

    private fun hold(held: TeamKeys.Held) { TeamKeys.host = { opens++; TeamKeys.Held(held.keys, held.missing) } }
    private fun sealed(words: String, id: String = "s-1", version: Int = 2, kind: String = "message") =
        TeamEnvelope.seal(key, version, Place(team, kind, id, if (kind == "title") "title" else "text"), words)
    private fun call(method: String, path: String, body: String? = null, query: String = "?teamId=$team", root: String = "agent"): Pair<Int, String> =
        client.newCall(Request.Builder().url("https://nuphos.test/api/$root/$path$query").method(method, body?.toRequestBody(Http.jsonMedia)).build())
            .execute().use { it.code to it.body.string() }
    private fun open(json: String, id: String = "s-1") =
        TeamText(team, mapOf(2 to key)) { it.name }.open(Http.json.parseToJsonElement(json), id)

    @Test fun `each way of sending words leaves the phone sealed for its conversation`() {
        for ((method, path, body) in listOf(
            Triple("POST", "chat", """{"id":"s-1","teamId":"$team","messages":[{"id":"m","role":"user","parts":[{"type":"text","text":"SECRET"}]}]}"""),
            Triple("PUT", "conversations/s-1/transcript", """{"title":"","messages":[{"id":"m","role":"user","parts":[{"type":"text","text":"SECRET"}]}]}"""),
            Triple("POST", "conversations/s-1/steer", """{"messageId":"m","text":"SECRET"}"""),
            Triple("POST", "conversations/s-1/channel-messages", """{"messageId":"m","text":"SECRET","mentions":["b"]}"""),
            Triple("POST", "conversations/s-1/decisions/d-1/answer", """{"text":"SECRET","questions":[{"id":"q","text":"SECRET"}]}"""),
            Triple("POST", "conversations/s-1/decisions/d-1/resolve", """{"dismissed":true,"reason":"SECRET"}"""),
            Triple("PATCH", "conversations/s-1/title", """{"title":"SECRET"}"""),
            Triple("PATCH", "conversations/s-1/instructions", """{"instructions":"SECRET"}"""),
            Triple("POST", "bots", """{"title":"SECRET","avatar":"05-rembrandt"}"""),
            Triple("POST", "channels", """{"group":true,"title":"SECRET"}"""),
        )) {
            assertEquals(path, 200, call(method, path, body, if (path == "chat") "" else "?teamId=$team").first)
            val (request, wire) = sent.last()
            assertEquals(method, request.method)
            assertFalse(path, "SECRET" in wire)
            assertTrue(path, "e2e1.2." in wire)
            assertEquals(path, Http.json.parseToJsonElement(body), open(wire))
        }
        assertEquals("the key is opened once", 1, opens)
        assertEquals("the team is asked about once", 1, sent.count { it.first.url.encodedPath == "/api/teams/$team" })
    }

    private val ids = mutableSetOf<String>()

    /** The computer uses a call once and only while it is recent, by its own id and time. */
    private fun once(call: JsonObject) {
        assertTrue(ids.add((call["id"] as JsonPrimitive).content))
        assertTrue(System.currentTimeMillis() - (call["sentAt"] as JsonPrimitive).content.toLong() in 0..60_000)
    }

    @Test fun `settings for a computer leave as one sealed call, for it and that request alone`() {
        val value = """{"baseUrl":"https://gw.example/v1","apiKey":"SECRET"}"""
        for ((method, path, meant) in listOf(
            Triple("PUT", "a-1/custom-provider", "setCustomProvider" to "a-1"),
            Triple("POST", "codex/custom-provider/check", "checkCustomProvider" to "codex"),
            Triple("PUT", "custom", "setCustomAgent" to "custom"),
        )) {
            val body = Http.json.parseToJsonElement(value) as JsonObject
            val beside = mapOf("teamId" to JsonPrimitive(team), "label" to JsonPrimitive("Mine"))
            assertEquals(path, 200, call(method, "devices/mac/agents/$path", JsonObject(body + beside).toString(), query = "").first)
            val wire = Http.json.parseToJsonElement(sent.last().second) as JsonObject
            assertEquals(path, beside, wire - "sealed")
            val sealed = (wire.getValue("sealed") as JsonPrimitive).content
            val call = Http.json.parseToJsonElement(TeamEnvelope.open({ key }, Place(team, "message", "mac", "call"), sealed)) as JsonObject
            once(call)
            assertEquals(path, JsonPrimitive("mac"), call["device"])
            assertEquals(path, JsonPrimitive(meant.first), call["tool"])
            assertEquals(path, JsonObject(mapOf("agent" to JsonPrimitive(meant.second), "value" to body)), call["args"])
        }
        // What a sign-in is answered with goes the same way, beside which sign-in it answers.
        for ((runtime, agent) in listOf("local_u_mac" to "claude-code", "local_u_mac_codex" to "codex", "local_u_mac_codex_a-1" to "a-1")) {
            val path = "$team/agent-runtimes/$runtime/login/code"
            assertEquals(runtime, 200, call("POST", path, """{"attemptId":"t-1","code":"SECRET"}""", query = "", root = "teams").first)
            val wire = Http.json.parseToJsonElement(sent.last().second) as JsonObject
            assertEquals(runtime, mapOf("attemptId" to JsonPrimitive("t-1")), wire - "sealed")
            val sealed = (wire.getValue("sealed") as JsonPrimitive).content
            val call = Http.json.parseToJsonElement(TeamEnvelope.open({ key }, Place(team, "message", "mac", "call"), sealed)) as JsonObject
            once(call)
            assertEquals(runtime, listOf("mac", "answerSignIn").map(::JsonPrimitive), listOf(call["device"], call["tool"]))
            val value = JsonObject(mapOf("code" to JsonPrimitive("SECRET")))
            assertEquals(runtime, JsonObject(mapOf("agent" to JsonPrimitive(agent), "value" to value)), call["args"])
        }
        // Adding a built-in agent says nothing worth sealing.
        call("POST", "devices/mac/agents", """{"teamId":"$team","provider":"codex"}""", query = "")
        assertEquals("""{"teamId":"$team","provider":"codex"}""", sent.last().second)
    }

    @Test fun `what was picked leaves as one sealed text, and the server's own options stay`() {
        for ((said, meant) in listOf(
            """{"choices":["us","eu"]}""" to """{"text":"us, eu"}""",
            """{"choices":["us"],"text":"later"}""" to """{"text":"later"}""",
            """{"questions":[{"choices":["us"]},{"choices":["Skip"]}]}""" to """{"questions":[{"text":"us"},{"choices":["Skip"]}]}""",
            """{"choices":["I'm done"]}""" to """{"choices":["I'm done"]}""",
        )) {
            call("POST", "conversations/s-1/decisions/d-1/answer", said)
            val wire = sent.last().second
            assertFalse(said, "\"us" in wire || "later" in wire)
            assertEquals(said, Http.json.parseToJsonElement(meant), open(wire))
        }
    }

    @Test fun `a title is sealed as a name, and one made from the history is cut`() {
        for ((method, path, kept) in listOf(Triple("PATCH", "conversations/s-1/title", 300), Triple("PUT", "conversations/s-1/transcript", 120))) {
            call(method, path, """{"title":"${"é".repeat(300)}"}""")
            assertTrue(path, sent.last().second.startsWith("""{"title":"sealed-for:name:e2e1.2."""))
            assertEquals(path, """{"title":"${"é".repeat(kept)}"}""", open(sent.last().second).toString())
        }
    }

    @Test fun `a Bot's instructions are sealed whole as a name, and empty ones clear them`() {
        val path = "conversations/s-1/instructions"
        val written = """{"instructions":"${"é".repeat(300)}"}"""
        reply = """{"instructions":"${TeamText(team, mapOf(2 to key)) { it.name }.sealName("é".repeat(300))}"}"""
        assertEquals(written, call("PATCH", path, written).second)
        assertTrue(sent.last().second.startsWith("""{"instructions":"sealed-for:name:e2e1.2."""))
        assertEquals(written, open(sent.last().second).toString())
        call("PATCH", path, """{"instructions":""}""")
        assertEquals("""{"instructions":""}""", sent.last().second)
    }

    @Test fun `a name opens in any answer, and the rest of it stays`() {
        val name = TeamText(team, mapOf(2 to key)) { it.name }.sealName("Ada")
        val words = sealed("words")
        reply = """{"agents":[{"sessionId":"b-1","title":"$name","text":"$words"}]}"""
        val read = """{"agents":[{"sessionId":"b-1","title":"Ada","text":"$words"}]}"""
        assertEquals(read, call("GET", "team-directory").second)
        // The team is named in the path alone, and is still to be asked about.
        TeamKeys.lock()
        TeamKeys.forgetEncrypted()
        assertEquals(read, call("GET", "$team/triggers", query = "", root = "teams").second)
        val before = opens
        for (path in listOf("$team/vault", "$team/attachments/f"))
            assertEquals(path, reply, call("GET", path, query = "", root = "teams").second)
        assertEquals(before, opens)
    }

    @Test fun `a team that does not encrypt gets the words as they are, and no key is opened`() {
        state = "{}"
        val body = """{"messageId":"m", "text":"plain"}"""
        call("POST", "conversations/s-1/steer", body)
        state = """{"encryption":{"state":"off"}}"""
        call("POST", "conversations/s-1/steer", body)
        assertEquals(listOf(body, body), sent.filter { it.first.method == "POST" }.map { it.second })
        assertEquals(0, opens)
        // Turned on elsewhere since: the next send is sealed.
        state = """{"encryption":{"state":"enabling"}}"""
        call("POST", "conversations/s-1/steer", body)
        assertFalse("plain" in sent.last().second)
    }

    @Test fun `an envelope read in a team that does not encrypt leaves sending alone, without the key`() =
        readsAnEnvelopeInAPlainTeam(TeamKeys.Held(emptyMap(), TeamKeys.Missing.NoAccess))

    @Test fun `an envelope read in a team that does not encrypt leaves sending alone, with the key`() =
        readsAnEnvelopeInAPlainTeam(TeamKeys.Held(mapOf(1 to key)))

    private fun readsAnEnvelopeInAPlainTeam(held: TeamKeys.Held) {
        hold(held)
        state = """{"encryption":{"state":"off"}}"""
        val body = """{"messageId":"m","text":"plain"}"""
        val typed = """{"text":"e2e1.1.${"A".repeat(60)}"}"""
        assertEquals(200 to "{}", call("POST", "conversations/s-1/steer", body))
        reply = typed
        val read = call("GET", "conversations/s-1").second
        reply = "{}"
        assertEquals(200 to "{}", call("POST", "conversations/s-1/steer", body))
        assertEquals(body, sent.last().second)
        assertEquals("the words are shown as they were typed", typed, read)
        assertEquals(0, opens)
    }

    @Test fun `nothing is sent while it is unknown whether the team encrypts`() {
        stateCode = 503
        assertEquals(503, call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""").first)
        stateCode = 200; state = "<html>"
        assertThrows(IOException::class.java) { call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""") }
        assertTrue(sent.all { it.first.url.encodedPath == "/api/teams/$team" })
    }

    @Test fun `an envelope is not opened or kept while it is unknown whether the team encrypts`() {
        reply = """{"text":"${sealed("SECRET")}"}"""
        stateCode = 503
        assertThrows(IOException::class.java) { call("GET", "conversations/s-1") }
        stateCode = 200; state = "<html>"
        assertThrows(IOException::class.java) { call("GET", "conversations/s-1") }
        assertEquals(0, opens)
        assertFalse(TeamKeys.encrypts(team))
    }

    @Test fun `the team is asked about once for a whole stream, and not at all without an envelope`() {
        type = "text/event-stream"
        reply = "data: {\"delta\":\"plain\"}\n"
        call("GET", "conversations/s-1/stream")
        assertEquals(1, sent.size)
        state = """{"encryption":{"state":"off"}}"""
        reply = "data: {\"delta\":\"${sealed("one")}\"}\n".repeat(3)
        assertEquals(reply, call("GET", "conversations/s-1/stream").second)
        assertEquals(3, sent.size)
    }

    @Test fun `without the key a send is refused with the reason, and nothing leaves`() {
        for (missing in TeamKeys.Missing.entries) {
            hold(TeamKeys.Held(emptyMap(), missing)); TeamKeys.lock()
            val (code, answer) = call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""")
            assertEquals(422, code)
            assertTrue(answer, ai.nuphos.android.model.Words(missing.send) in Http.json.parseToJsonElement(answer).toString())
        }
        TeamKeys.host = null; TeamKeys.lock()
        assertThrows(IOException::class.java) { call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""") }
        assertTrue(sent.all { it.first.method == "GET" })
    }

    @Test fun `what is read is opened, rows by their own conversation`() {
        reply = """{"conversations":[{"sessionId":"a","title":"${sealed("Alpha", "a", kind = "title")}"},{"sessionId":"b","title":"${sealed("Beta", "b", kind = "title")}"}]}"""
        assertEquals(Http.json.parseToJsonElement("""{"conversations":[{"sessionId":"a","title":"Alpha"},{"sessionId":"b","title":"Beta"}]}"""),
            Http.json.parseToJsonElement(call("GET", "conversations").second))
        reply = """{"messages":[{"id":"m","mine":true,"text":"${sealed("queued \"words\"")}"}]}"""
        assertEquals(Http.json.parseToJsonElement("""{"messages":[{"id":"m","mine":true,"text":"queued \"words\""}]}"""),
            Http.json.parseToJsonElement(call("GET", "conversations/s-1/queue").second))
        assertTrue(TeamKeys.encrypts(team))
    }

    @Test fun `a team known to encrypt is remembered by the next launch`() {
        val kept = mutableMapOf<String, Any?>()
        TeamKeys.remember(preferences(kept))
        call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""")
        val next = kept.toMutableMap()
        TeamKeys.forgetEncrypted()
        assertFalse(TeamKeys.encrypts(team))
        TeamKeys.remember(preferences(next))
        assertTrue(TeamKeys.encrypts(team))
    }

    /** Preferences over [values], with the calls [TeamKeys] makes. */
    private fun preferences(values: MutableMap<String, Any?>): SharedPreferences {
        lateinit var editor: SharedPreferences.Editor
        editor = fake { name, args ->
            when (name) {
                "putBoolean" -> { values[args[0] as String] = args[1]; editor }
                "clear" -> { values.clear(); editor }
                else -> null
            }
        }
        return fake { name, _ -> if (name == "edit") editor else values }
    }

    private inline fun <reified T> fake(crossinline call: (String, Array<Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, method, args ->
            call(method.name, args ?: emptyArray())
        } as T

    @Test fun `the chats a Bot was brought into are named, each by its own conversation`() {
        reply = """{"chats":[{"sessionId":"c-1","title":"${sealed("Launch", "c-1", kind = "title")}","bots":[]},{"sessionId":"c-2","title":"","bots":["Ada"]}]}"""
        assertEquals("""{"chats":[{"sessionId":"c-1","title":"Launch","bots":[]},{"sessionId":"c-2","title":"","bots":["Ada"]}]}""",
            call("GET", "conversations/bot-1/guest-chats").second)
    }

    @Test fun `a chat read through a Bot in it opens as that chat`() {
        reply = """{"messages":[{"index":0,"sender":null,"sentAt":null,"text":"${sealed("hello", "c-1")}"}]}"""
        assertEquals("""{"messages":[{"index":0,"sender":null,"sentAt":null,"text":"hello"}]}""",
            call("GET", "conversations/bot-1/guest-chats/c-1").second)
    }

    @Test fun `a running turn is opened line by line`() {
        type = "text/event-stream"
        reply = ": ping\n\ndata: {\"type\":\"text-delta\",\"id\":\"1\",\"delta\":\"${sealed("one")}${sealed(" two")}\"}\n\ndata: {\"type\":\"finish\"}\n\ndata: [DONE]"
        assertEquals(": ping\n\ndata: {\"type\":\"text-delta\",\"id\":\"1\",\"delta\":\"one two\"}\n\ndata: {\"type\":\"finish\"}\n\ndata: [DONE]",
            call("GET", "conversations/s-1/stream").second)
    }

    @Test fun `words that cannot be opened say so, and are never sent back`() {
        val locked = ai.nuphos.android.model.Words(TeamKeys.Missing.Locked.read)
        reply = """{"text":"${sealed("SECRET")}","other":"${sealed("SECRET", "s-9")}"}"""
        assertTrue(ai.nuphos.android.model.Words(ai.nuphos.android.R.string.team_text_elsewhere) in call("GET", "conversations/s-1").second)
        hold(TeamKeys.Held(emptyMap(), TeamKeys.Missing.Locked)); TeamKeys.lock()
        val read = call("GET", "conversations/s-1").second
        assertTrue(locked in read); assertFalse("e2e1." in read)
        val shown = (Http.json.parseToJsonElement(read) as kotlinx.serialization.json.JsonObject)["text"].toString()
        val message = ChatMessage(id = "m", parts = listOf(ChatPart.from(JsonValue.parse("""{"type":"text","text":$shown}""")!!)))
        assertTrue(message.isIncomplete); assertFalse(message.isUnreadable)
        assertFalse(ChatMessage(id = "n", parts = listOf(ChatPart.from(JsonValue.parse("""{"type":"text","text":"fine"}""")!!))).isIncomplete)
        hold(TeamKeys.Held(mapOf(2 to key)))
        assertEquals(422, call("PUT", "conversations/s-1/transcript", """{"messages":[{"id":"m","role":"user","parts":[{"type":"text","text":$shown}]}]}""").first)
        assertTrue(sent.all { it.first.method == "GET" })
    }

    @Test fun `a running turn is read without the mark that came with it`() {
        val quoted = TeamText.UNREADABLE + "quoted"
        type = "text/event-stream"
        reply = "data: {\"delta\":\"$quoted\"}\n\ndata: {\"delta\":\"${sealed(quoted)}\"}\n\ndata: [DONE]"
        assertEquals("data: {\"delta\":\"quoted\"}\n\ndata: {\"delta\":\"quoted\"}\n\ndata: [DONE]",
            call("GET", "conversations/s-1/stream").second)
    }

    @Test fun `words that came with the mark of what cannot be opened are read without it`() {
        val quoted = TeamText.UNREADABLE + "quoted"
        reply = """{"text":"$quoted","other":"${sealed(quoted)}","moved":"${sealed("SECRET", "s-9")}"}"""
        val read = Http.json.parseToJsonElement(call("GET", "conversations/s-1").second) as JsonObject
        assertEquals(listOf("quoted", "quoted"), listOf("text", "other").map { (read.getValue(it) as JsonPrimitive).content })
        assertTrue((read.getValue("moved") as JsonPrimitive).content.startsWith(TeamText.UNREADABLE))
        // Nothing in it is sealed, as in a team that does not encrypt.
        reply = """{"text":"$quoted"}"""
        assertEquals("""{"text":"quoted"}""", call("GET", "conversations/s-1").second)
    }

    @Test fun `an unlock that was declined is asked for again only to send`() {
        hold(TeamKeys.Held(emptyMap(), TeamKeys.Missing.Locked))
        reply = """{"text":"${sealed("words")}"}"""
        repeat(3) { call("GET", "conversations/s-1"); clock += 120_000 }
        assertEquals(1, opens)
        hold(TeamKeys.Held(mapOf(2 to key)))
        call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""")
        assertEquals(2, opens)
        assertTrue("words" in call("GET", "conversations/s-1").second)
    }

    @Test fun `a version this phone lacks is looked for once a minute, and what it holds stays`() {
        reply = """{"text":"${sealed("words", version = 3)}"}"""
        repeat(3) { call("GET", "conversations/s-1") }
        assertEquals(1, opens)
        clock += 60_000
        hold(TeamKeys.Held(emptyMap(), TeamKeys.Missing.Failed)); call("GET", "conversations/s-1")
        assertEquals(2, opens)
        assertEquals(200, call("POST", "conversations/s-1/steer", """{"text":"SECRET"}""").first)
        clock += 60_000
        hold(TeamKeys.Held(mapOf(2 to key, 3 to key)))
        assertTrue("words" in call("GET", "conversations/s-1").second)
    }

    @Test fun `words for no named team are refused, and nothing leaves`() {
        for ((method, path) in listOf("POST" to "conversations/s-1/steer", "POST" to "chat", "PUT" to "devices/d-1/agents/codex/custom-provider")) {
            assertEquals(path, 422, call(method, path, """{"text":"SECRET"}""", query = "").first)
        }
        assertTrue(sent.isEmpty())
        assertEquals("a read needs none", 200, call("GET", "conversations", query = "").first)
    }

    @Test fun `other requests pass untouched`() {
        reply = """{"text":"${sealed("words")}"}"""
        assertEquals(reply, call("GET", "runtimes").second)
        type = "application/octet-stream"
        assertEquals(reply, call("GET", "conversations/s-1/attachments/g").second)
        assertEquals(0, opens)
    }
}
