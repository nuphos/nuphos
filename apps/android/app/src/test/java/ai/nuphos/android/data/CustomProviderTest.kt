package ai.nuphos.android.data

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test

class CustomProviderTest {
    private val team = "507f1f77bcf86cd799439011"
    private val requests = mutableListOf<Request>()
    private var status = 200
    private var answer = "{}"
    private val api = AgentRuntimeApi("synthetic", team, OkHttpClient.Builder().addInterceptor {
        requests += it.request()
        Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(status).message("fixture").body(answer.toResponseBody(Http.jsonMedia)).build()
    }.build())
    private fun sent() = Json.parseToJsonElement(Buffer().also { requests.last().body!!.writeTo(it) }.readUtf8())
    private fun at() = requests.last().let { "${it.method} ${it.url.encodedPath}${it.url.encodedQuery?.let { query -> "?$query" }.orEmpty()}" }

    @Test fun keysBelongToTheirProvider() {
        val anthropic = "sk-ant-" + "a".repeat(20); val openAi = "sk-proj-" + "a".repeat(20)
        assertTrue(validApiKey(anthropic, "claude-code")); assertFalse(validApiKey(openAi, "claude-code"))
        assertTrue(validApiKey(" $openAi ", "codex")); assertFalse(validApiKey(anthropic, "codex"))
        assertFalse(validApiKey("sk-short")); assertFalse(validApiKey(openAi + " x"))
    }
    @Test fun endpointsFollowDesktopsRules() {
        fun draft(url: String, provider: String = "codex", key: String = "key", models: String = "") = CustomProviderDraft(provider, baseUrl = url, apiKey = key, models = models)
        assertTrue(draft("https://gateway.example.com/v1").ready)
        assertTrue(draft("http://127.0.0.1:4000").ready); assertTrue(draft("http://localhost:4000").ready); assertTrue(draft("http://[::1]:4000").ready)
        for (url in listOf("http://gateway.example.com", "https://user:pass@example.com", "ftp://example.com", "https://"))
            assertFalse(url, draft(url).ready)
        assertTrue(draft("http://gateway.example.com").urlInvalid)
        for (typing in listOf("", "h", "https:/")) assertFalse(typing, draft(typing).urlInvalid)
        assertFalse(draft("https://a.example", key = "").ready);
        assertFalse(draft("https://a.example", key = "two words").ready)
        assertTrue(draft("http://localhost:1", "opencode", "", "m").ready); assertFalse(draft("https://a.example", "opencode", "", "m").ready)
        assertFalse("OpenCode needs a model", draft("https://a.example", "opencode").ready)
        assertFalse(draft("https://a.example", models = "two words").ready)
        assertFalse(draft("https://a.example", "claude-code").offersAzure)
    }
    @Test fun azureTakesOnlyAResourceNameAndNeedsADeployment() {
        val azure = CustomProviderDraft("codex", azure = true, resource = "Acme-OpenAI", apiKey = "key", models = "gpt\n\n gpt \nmini")
        assertTrue(azure.ready); assertEquals("https://acme-openai.openai.azure.com", azure.url); assertEquals(listOf("gpt", "mini"), azure.modelIds)
        assertFalse(azure.copy(models = "").ready)
        assertTrue(azure.copy(resource = "https://acme-openai.openai.azure.com").resourceInvalid)
        assertEquals("acme-openai", CustomProviderDraft("codex", CustomProvider(azure.url, listOf("gpt"), true)).resource)
    }
    @Test fun aSavedKeyServesOnlyTheServerItWasSavedFor() {
        val saved = CustomProviderDraft("codex", CustomProvider("https://a.example/v1", listOf("m")))
        for (url in listOf("https://a.example/v1", "https://A.example:443/v2")) {
            val same = saved.copy(baseUrl = url, apiKey = "typed"); assertTrue(url, same.keepsKey && same.ready); assertFalse(url, "apiKey" in same.body())
        }
        for (url in listOf("https://b.example/v1", "https://a.example:8443/v1", "https://a.example.evil.test")) {
            val other = saved.copy(baseUrl = url); assertFalse(url, other.keepsKey || other.ready)
            assertEquals("new", other.copy(apiKey = "new").also { assertTrue(it.ready) }.body()["apiKey"]!!.jsonPrimitive.content)
        }
        assertFalse(saved.copy(azure = true, resource = "acme-openai").ready)
        assertFalse("Replacing asks for a new one", saved.copy(savedAt = null).ready)
    }
    @Test fun secretsStayOutOfText() {
        assertFalse(CustomProviderDraft("codex", apiKey = "hidden").toString().contains("hidden"))
        assertFalse(CustomAcpDraft("/a", "--key hidden", "A=hidden").toString().contains("hidden"))
    }
    @Test fun endpointRequestsNameTheTeamAndSendAKeyOnlyWhenTyped() = runTest {
        val path = "/agent/devices/a%2Fb/agents/codex/custom-provider"
        answer = """{"provider":null}"""; assertNull(api.customProvider("a/b", "codex")); assertEquals("GET $path?teamId=$team", at())
        answer = """{"provider":{"baseUrl":"https://a.example","models":["m"],"type":"azure"}}"""
        assertEquals(CustomProvider("https://a.example", listOf("m"), true), api.customProvider("a/b", "codex"))
        answer = """{"provider":{"baseUrl":"http://localhost:1","models":["m"],"hasKey":false}}"""
        assertNull(CustomProviderDraft("opencode", api.customProvider("a/b", "opencode")!!).savedAt)
        val draft = CustomProviderDraft("codex", baseUrl = "https://a.example", apiKey = " key ", models = "m")
        answer = "{}"; api.saveCustomProvider("a/b", "codex", draft); assertEquals("PUT $path", at())
        assertEquals(Json.parseToJsonElement("""{"teamId":"$team","baseUrl":"https://a.example","models":["m"],"apiKey":"key"}"""), sent())
        api.saveCustomProvider("a/b", "codex", draft.copy(savedAt = "https://a.example/v1")); assertFalse("apiKey" in sent().jsonObject)
        answer = """{"host":"a.example","reached":true,"ms":212,"failure":{"reason":"redirect"}}"""
        assertEquals(CustomProviderCheck("a.example", true, 212, CustomProviderCheck.Failure.Redirect), api.checkCustomProvider("a/b", "codex", draft))
        assertEquals("POST $path/check", at())
        answer = """{"host":"a.example","reached":true,"ms":9,"models":{"answered":1,"total":2}}"""
        assertEquals(CustomProviderCheck("a.example", true, 9, null, 1, 2), api.checkCustomProvider("a/b", "codex", draft))
        status = 204; answer = ""; api.removeCustomProvider("a/b", "codex"); assertEquals("DELETE $path?teamId=$team", at())
    }
    @Test fun renameSendsATrimmedNameAndAnEmptyOne() = runTest {
        answer = """{"ok":true}"""
        api.rename("a/b", "codex", " Work "); assertEquals("PATCH /agent/devices/a%2Fb/agents/codex", at())
        assertEquals(Json.parseToJsonElement("""{"teamId":"$team","label":"Work"}"""), sent())
        api.rename("a/b", "codex", ""); assertEquals("", sent().jsonObject["label"]!!.jsonPrimitive.content)
    }
    @Test fun customAcpSendsOneArgumentPerLineAndSplitsAtTheFirstEquals() = runTest {
        status = 201; answer = """{"provider":"custom","runtimeId":"made"}"""
        assertEquals("made", api.createCustomAcp("a/b", " Mine ", CustomAcpDraft(" /opt/agent ", "--acp\n\n--name=x y", "TOKEN=a=b\n_X=")))
        assertEquals("PUT /agent/devices/a%2Fb/agents/custom", at())
        assertEquals(Json.parseToJsonElement("""{"teamId":"$team","label":"Mine","command":"/opt/agent","args":["--acp","--name=x y"],"env":{"TOKEN":"a=b","_X":""}}"""), sent())
        assertFalse(CustomAcpDraft("agent").ready); assertTrue(CustomAcpDraft("C:\\Tools\\agent.exe").ready); assertFalse(CustomAcpDraft("/a", env = "1X=a").ready); assertTrue(CustomAcpDraft("/a", env = "NOVALUE").envInvalid)
        assertFalse(CustomAcpDraft("/a", args = List(65) { "a" }.joinToString("\n")).ready)
    }
    @Test fun computersSayWhatTheyLetAPhoneSet() {
        fun device(extra: String) = decodeRuntimeDevices(Json.parseToJsonElement("""{"devices":[{"deviceId":"d","label":"Mac","online":true$extra}]}""").jsonObject).single()
        assertEquals(emptySet<String>(), device("").customProviders); assertFalse(device("").customAgentRemote)
        assertEquals(setOf("codex"), device(""","customProviders":["codex"],"customAgentRemote":true""").customProviders)
        assertTrue(device(""","customAgentRemote":true""").customAgentRemote)
    }
}
