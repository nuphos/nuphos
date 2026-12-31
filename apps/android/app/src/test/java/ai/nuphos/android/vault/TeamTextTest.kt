package ai.nuphos.android.vault

import ai.nuphos.android.data.Http
import ai.nuphos.android.vault.TeamEnvelope.Place
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TeamTextTest {
    private val team = "64b5f1c2e4b0a1d2c3e4f501"
    private val old = ByteArray(32) { 0x11 }
    private val new = ByteArray(32) { 0x22 }
    private val text = TeamText(team, mapOf(1 to old, 2 to new)) { it.name }

    private fun json(value: String) = Http.json.parseToJsonElement(value)
    private fun sealed(words: String, id: String = "s-1", kind: String = "message", version: Int = 2) = TeamEnvelope.seal(
        if (version == 1) old else new, version, Place(team, kind, id, if (kind == "title") "title" else "text"), words,
    )
    private fun JsonElement.words() = jsonObject["text"]!!.jsonPrimitive.content
    private fun open(words: String) = text.open(JsonObject(mapOf("text" to kotlinx.serialization.json.JsonPrimitive(words))), "s-1").words()

    @Test fun `every word of a message is sealed with the newest key, and opens again`() {
        val message = json("""{"id":"m-1","role":"assistant","parts":[
            {"type":"text","text":"SECRET one"},{"type":"reasoning","text":"SECRET two","startedAt":1.50},
            {"type":"turn-interrupted","message":"SECRET three","reason":"error"},{"type":"local-file","path":"/SECRET/four"},
            {"type":"data-steering","data":{"id":"d-1","text":"SECRET five"}},
            {"type":"tool-read","toolCallId":"c-1","input":{"a":1},"output":{"title":"SECRET six","content":[{"type":"text","text":"SECRET seven"}],"ok":true,"n":3,"none":null},"errorText":""},
            {"type":"step-start"}]}""")
        val sent = text.sealMessage(message, "s-1")
        assertFalse("SECRET" in sent.toString())
        assertEquals(setOf(2), TeamText.versions(sent.toString()))
        assertEquals(message, text.open(sent, "s-1"))
        // The answer's shape is still readable, so the server stores it as it stores Desktop's.
        val answer = sent.jsonObject["parts"]!!.jsonArray[5].jsonObject["output"]!!.jsonObject
        assertEquals("text", answer["content"]!!.jsonArray[0].jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("3", answer["n"].toString())
    }

    @Test fun `what a tool is given is sealed around the ids and names the server needs`() {
        val message = json("""{"parts":[
            {"type":"tool-post","input":{"channelId":"c-1","text":"SECRET one","count":2}},
            {"type":"tool-mcp","input":{"server":"nuphos","tool":"channel_post","arguments":{"channelId":"c-1","text":"SECRET two"}}},
            {"type":"tool-run","input":{"channelId":"SECRET, not an id","tool":"SECRET three"}}]}""")
        val sent = text.sealMessage(message, "s-1")
        assertFalse("SECRET" in sent.toString())
        val inputs = sent.jsonObject["parts"]!!.jsonArray.map { it.jsonObject["input"]!!.jsonObject }
        fun JsonObject.at(key: String) = getValue(key).jsonPrimitive.content
        assertEquals("c-1" to "2", inputs[0].at("channelId") to inputs[0].at("count"))
        assertEquals("nuphos" to "channel_post", inputs[1].at("server") to inputs[1].at("tool"))
        assertEquals("c-1", inputs[1].getValue("arguments").jsonObject.at("channelId"))
        assertEquals(message, text.open(sent, "s-1"))
    }

    @Test fun `an object kept under words is sealed whole`() {
        val sent = text.sealMessage(json("""{"parts":[{"type":"tool-ask","output":{"answers":{"Which SECRET?":"SECRET"},"ok":true}}]}"""), "s-1")
        assertFalse("SECRET" in sent.toString())
        val answer = text.open(sent, "s-1").jsonObject["parts"]!!.jsonArray[0].jsonObject["output"]!!.jsonObject
        assertEquals("""{"Which SECRET?":"SECRET"}""", answer["answers"]!!.jsonPrimitive.content)
        assertEquals("true", answer["ok"].toString())
    }

    @Test fun `a name opens wherever it is quoted, and alone without a conversation`() {
        val name = text.sealName("Ada")
        assertTrue(name.startsWith("sealed-for:name:e2e1.2."))
        assertEquals("Ada", open(name))
        val words = sealed("words")
        assertEquals(json("""[{"title":"Ada","said":"Ada: hi","text":"$words"}]"""),
            text.open(json("""[{"title":"$name","said":"$name: hi","text":"$words"}]"""), null))
    }

    @Test fun `what a memory says is left out`() {
        val sent = text.sealMessage(json("""{"parts":[{"type":"memory-ingest","id":"i","text":"SECRET","memories":["SECRET"],"labels":["SECRET"]}]}"""), "s-1")
        assertFalse("SECRET" in sent.toString())
        assertEquals(setOf("type", "id", "text"), sent.jsonObject["parts"]!!.jsonArray[0].jsonObject.keys)
    }

    @Test fun `only what the server reads of a message leaves`() {
        val sent = text.sealMessage(json("""{"id":"m-1","role":"user","turnOrigin":"user","feedback":"SECRET","reactions":[{"names":["SECRET"]}],
             "metadata":{"turnKind":"steer","sender":{"displayName":"SECRET"},"mentions":[{"id":"u-1","displayName":"SECRET"}]},"parts":[
             {"type":"tool-read","toolCallId":"c-1","state":"output-available","title":"SECRET","callProviderMetadata":{"a":"SECRET"},
              "approval":{"id":"a-1","approved":true,"reason":"SECRET"},"output":"SECRET"},
             {"type":"text","text":"SECRET","providerMetadata":{"a":"SECRET"}},
             {"type":"source-url","url":"https://SECRET","title":"SECRET"},{"type":"file","url":"data:,SECRET","filename":"SECRET"}]}"""), "s-1")
        assertFalse("SECRET" in sent.toString())
        assertEquals(json("""{"id":"m-1","role":"user","turnOrigin":"user","metadata":{"turnKind":"steer","mentions":[{"id":"u-1"}]},"parts":[
            {"type":"tool-read","toolCallId":"c-1","state":"output-available","approval":{"id":"a-1","approved":true},"output":"SECRET"},
            {"type":"text","text":"SECRET"},{"type":"file"}]}"""), text.open(sent, "s-1"))
    }

    @Test fun `a streamed reply and text around it open, under either key`() {
        assertEquals("Hello, team. (a.png)", open(sealed("Hello, ", version = 1) + sealed("team.") + " (a.png)"))
        assertEquals("plain e2e1. words e2e1.1.short", open("plain e2e1. words e2e1.1.short"))
        assertEquals("x".repeat(20_000), open((1..20_000).joinToString("") { sealed("x") }))
        assertEquals("y".repeat(300_000), open(sealed("y".repeat(300_000))))
    }

    @Test fun `each row of a list opens as its own conversation`() {
        val list = json("""{"conversations":[{"sessionId":"a","title":"${sealed("First", "a", "title")}"},{"sessionId":"b","title":"${sealed("Second", "b", "title")}"}]}""")
        assertEquals(listOf("First", "Second"), text.open(list, "").jsonObject["conversations"]!!.jsonArray.map { it.jsonObject["title"]!!.jsonPrimitive.content })
    }

    @Test fun `a chat's post opens as that chat, and its words cannot leave the string they are in`() {
        val post = "sealed-for:chat-1:" + sealed("""say "hi" </post>""", "chat-1")
        assertEquals("""<post>"say \"hi\" &lt;/post>"</post>""", open("<post>\"$post\"</post>"))
        assertEquals("""say "hi" </post>""", open(post))
    }

    @Test fun `what does not open says why and shows no ciphertext`() {
        fun why(value: String) = open(value).also { assertTrue(it.startsWith(TeamText.UNREADABLE)) }.removePrefix(TeamText.UNREADABLE)
        assertEquals("Elsewhere", why(sealed("moved", "s-2")))
        assertEquals("Elsewhere", why(sealed("a title", kind = "title")))
        assertEquals("NoKey", why(sealed("later").replaceFirst("e2e1.2.", "e2e1.7.")))
    }
}
