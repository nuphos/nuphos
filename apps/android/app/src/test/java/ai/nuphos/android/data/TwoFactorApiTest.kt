package ai.nuphos.android.data

import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import kotlin.concurrent.thread

class TwoFactorApiTest {
    private val requests = mutableListOf<Request>()
    private val replies = ArrayDeque<Pair<Int, String>>()
    private fun client(vararg interceptors: okhttp3.Interceptor) = OkHttpClient.Builder().apply {
        interceptors.forEach { addInterceptor(it) }
        addInterceptor { chain ->
            requests.add(chain.request())
            val (status, body) = replies.removeFirst()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(status).message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }
    }.build()

    private val mfaRequired = """{"error":{"code":"mfa_required","message":"Enter the code","details":{"mfaToken":"challenge"}}}"""
    private val reauth = """{"error":{"code":"reauth_required","message":"Enter a code","details":{"method":"mfa"}}}"""

    @Test fun aSignInThatNeedsACodeCarriesItsChallenge() = runTest {
        replies += 401 to mfaRequired
        try { AccountApi("", client()).emailSignIn("a@example.com", "123456"); fail() }
        catch (e: NuphosApi.Failure.MfaRequired) { assertEquals("challenge", e.challenge) }
    }

    @Test fun aRefusedCodeIsNotASignedOutSession() = runTest {
        replies += 401 to """{"error":{"code":"invalid_mfa_code","message":"That code is not valid"}}"""
        try { AccountApi("", client()).verifyMfa("challenge", "000000"); fail() }
        catch (e: NuphosApi.Failure.Http) { assertEquals("That code is not valid", e.message) }
    }

    @Test fun theChallengeAndACodeStartTheSession() = runTest {
        replies += 200 to """{"token":"session","user":{"id":"u1"}}"""
        assertEquals("session", AccountApi("", client()).verifyMfa("challenge", " 123456 "))
        assertEquals("https://api.nuphos.ai/auth/mfa/verify", requests.single().url.toString())
        assertNull(requests.single().header("Authorization"))
    }

    @Test fun aPasskeyAnswerFinishesTheSignInAsIs() = runTest {
        replies += 200 to """{"token":"session","user":{"id":"u1"}}"""
        val answer = Http.json.parseToJsonElement("""{"id":"cred","type":"public-key","response":{"signature":"sig"}}""")
        assertEquals("session", AccountApi("", client()).verifyMfaPasskey("challenge", answer))
        val sent = okio.Buffer().also { requests.single().body!!.writeTo(it) }.readUtf8()
        assertEquals("""{"mfaToken":"challenge","passkey":{"id":"cred","type":"public-key","response":{"signature":"sig"}}}""", sent)
        assertNull(requests.single().header("Authorization"))
    }

    private val signIn = reauth.replace("\"mfa\"", "\"sign_in\"")

    @Test fun onlyAStepUpRefusalAsks() {
        assertEquals("mfa", StepUp.method(reauth))
        assertEquals("sign_in", StepUp.method(signIn))
        assertNull(StepUp.method("""{"error":{"code":"session_required"}}"""))
        assertNull(StepUp.method("not json"))
    }

    @Test fun aNewSignInRepeatsOnlyTheRefusedRequest() {
        StepUp.hosted = true
        replies += 403 to signIn
        replies += 201 to "{}"
        val ended = mutableListOf<Request>()
        val shared = Http.client
        Http.client = OkHttpClient.Builder().addInterceptor { chain ->
            ended += chain.request()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(204).message("").body("".toResponseBody()).build()
        }.build()
        val answerer = thread {
            while (StepUp.token == null) Thread.sleep(5)
            assertTrue(StepUp.signIn)
            StepUp.finish("fresh")
        }
        try {
            val response = client(StepUpInterceptor()).newCall(Request.Builder().url("https://api.nuphos.ai/agent/devices/d/agents/custom")
                .header("Authorization", "Bearer x").put("""{"command":"/a"}""".toRequestBody(Http.jsonMedia)).build()).execute()
            answerer.join()
            assertEquals(201, response.code)
        } finally { Http.client = shared; StepUp.hosted = false }
        assertEquals(listOf("Bearer x", "Bearer fresh"), requests.map { it.header("Authorization") })
        assertEquals(listOf("PUT", "PUT"), requests.map { it.method })
        assertEquals("""{"command":"/a"}""", okio.Buffer().also { requests.last().body!!.writeTo(it) }.readUtf8())
        // The session made for it does not stay behind.
        assertEquals("DELETE Bearer fresh", ended.single().let { "${it.method} ${it.header("Authorization")}" })
    }

    @Test fun cancellingTheSignInKeepsTheRefusal() {
        StepUp.hosted = true
        replies += 403 to signIn
        val answerer = thread { while (StepUp.token == null) Thread.sleep(5); StepUp.cancel() }
        val response = client(StepUpInterceptor()).newCall(
            Request.Builder().url("https://api.nuphos.ai/agent/devices/d/agents/custom").header("Authorization", "Bearer x").get().build(),
        ).execute()
        answerer.join(); StepUp.hosted = false
        assertEquals(403, response.code)
        assertEquals(1, requests.size)
    }

    @Test fun aSignInCancelledWhileItsCodeIsCheckedLeavesNoSession() = runTest {
        StepUp.hosted = true
        replies += 403 to signIn
        val sent = java.util.concurrent.CopyOnWriteArrayList<String>()
        val shared = Http.client
        Http.client = OkHttpClient.Builder().addInterceptor { chain ->
            sent += "${chain.request().method} ${chain.request().url.encodedPath} ${chain.request().header("Authorization").orEmpty()}".trim()
            // Cancel is tapped while the server is answering.
            StepUp.cancel()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("")
                .body("""{"token":"fresh"}""".toResponseBody(Http.jsonMedia)).build()
        }.build()
        var status = 0
        val call = thread {
            status = client(StepUpInterceptor()).newCall(Request.Builder().url("https://api.nuphos.ai/agent/devices/d/agents/custom")
                .header("Authorization", "Bearer x").get().build()).execute().code
        }
        try {
            while (StepUp.token == null) Thread.sleep(5)
            StepUp.submitSignIn("a@example.com", "123456")
            call.join()
        } finally { Http.client = shared; StepUp.hosted = false }
        assertEquals(403, status)
        assertEquals(1, requests.size)
        assertEquals(listOf("POST /auth/email/verify-code", "DELETE /auth/sessions/current Bearer fresh"), sent.toList())
    }

    @Test fun accountSettingsAskForASignInOnTheirOwnPage() {
        StepUp.hosted = true
        replies += 403 to signIn
        val response = client(StepUpInterceptor()).newCall(
            Request.Builder().url("https://api.nuphos.ai/auth/mfa/setup").header("Authorization", "Bearer x").get().build(),
        ).execute()
        StepUp.hosted = false
        assertEquals(403, response.code)
        assertNull(StepUp.token)
    }

    @Test fun withoutAHostTheRefusalPassesThrough() {
        StepUp.hosted = false
        replies += 403 to reauth
        val response = client(StepUpInterceptor()).newCall(
            Request.Builder().url("https://api.nuphos.ai/teams/t/members/m").header("Authorization", "Bearer x").get().build(),
        ).execute()
        assertEquals(403, response.code)
        assertEquals(1, requests.size)
    }

    @Test fun anAnsweredPromptSendsTheRequestAgain() {
        StepUp.hosted = true
        replies += 403 to reauth
        replies += 200 to "{}"
        // Answer as the dialog would, once the interceptor is waiting.
        val answerer = thread {
            while (StepUp.token == null) Thread.sleep(5)
            assertEquals("x", StepUp.token)
            StepUp.finish("x")
        }
        val response = client(StepUpInterceptor()).newCall(
            Request.Builder().url("https://api.nuphos.ai/teams/t/members/m").header("Authorization", "Bearer x").get().build(),
        ).execute()
        answerer.join()
        assertEquals(200, response.code)
        assertEquals(2, requests.size)
        StepUp.hosted = false
    }
}
