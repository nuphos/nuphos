package ai.nuphos.android.data

import ai.nuphos.android.R
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.session.RuntimeRemoval
import kotlinx.coroutines.test.runTest
import okhttp3.*
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test

class AgentRuntimeApiTest {
    private var status = 200
    private val runtime = """{"id":"saved-id","provider":"codex","label":"Saved","status":"active","kind":"external","defaults":{"secret":"must-not-be-kept"}}"""
    private val attemptId = "00000000-0000-4000-8000-000000000001"
    private var response = """{"runtimes":[$runtime]}"""
    private val requests = mutableListOf<Request>()
    private val api = AgentRuntimeApi("synthetic", "507f1f77bcf86cd799439011", OkHttpClient.Builder().addInterceptor {
        requests += it.request()
        Response.Builder().request(it.request()).protocol(Protocol.HTTP_1_1).code(status).message("fixture")
            .body(response.toResponseBody(Http.jsonMedia)).build()
    }.build())
    private fun payload() = Buffer().also { requests.last().body!!.writeTo(it) }.readUtf8()
    private fun login(state: String = "awaiting_authorization") = """{"attemptId":"$attemptId","state":"$state","expiresAt":"2030-01-01T00:00:00Z","verificationUri":"https://example.test/device","userCode":"SYNTHETIC","authorizationUrl":"https://example.test/claude","codeSubmitted":true}"""
    @Test fun computerObservationAlwaysScopesTeamAndRetainsOnlyDisplayIdentity() = runTest {
        response = """{"devices":[{"deviceId":"host","label":"Laptop","online":false,"metricsStatus":"offline","lastSeen":{"ip":"must-not-be-retained"}}]}"""
        assertEquals("host", api.devices().single().id)
        assertEquals("/agent/devices", requests.last().url.encodedPath)
        assertEquals("507f1f77bcf86cd799439011", requests.last().url.queryParameter("teamId"))
        assertEquals("true", requests.last().url.queryParameter("metrics"))
        api.devices(metrics = false)
        assertEquals("507f1f77bcf86cd799439011", requests.last().url.queryParameter("teamId"))
        assertNull(requests.last().url.queryParameter("metrics"))
        response = """{"runtimes":[{"id":"local","provider":"codex","label":"Computer agent","status":"active","kind":"local","local":{"deviceId":"host","deviceLabel":"Laptop","online":false,"signedIn":true}}]}"""
        assertEquals(RuntimeHost("host", "Laptop", false), api.catalog().single().local)
    }
    @Test fun statusWakesTheRuntimeAndRequiresAnOnlineAnswer() = runTest {
        response = """{"online":false,"kind":"local"}"""
        assertFalse(api.online("saved-id"))
        assertEquals("GET", requests.last().method)
        assertEquals("/teams/507f1f77bcf86cd799439011/agent-runtimes/saved-id/status", requests.last().url.encodedPath)
        assertEquals("1", requests.last().url.queryParameter("wake"))
        response = """{"online":true}"""
        assertTrue(api.online("saved-id", wake = false)); assertNull(requests.last().url.queryParameter("wake"))
        response = "{}"
        assertThrows(NuphosApi.Failure.InvalidResponse::class.java) { kotlinx.coroutines.runBlocking { api.online("saved-id") } }
    }
    @Test fun localRuntimeRetainsItsOwnNameSeparatelyFromComputerLabel() = runTest {
        response = """{"runtimes":[{"id":"local","provider":"codex","label":"Codex in Laptop","status":"active","kind":"local","local":{"deviceId":"host","deviceLabel":"Laptop","agentLabel":"Build helper","online":true}}]}"""
        val runtime = api.catalog().single()
        assertEquals("Laptop", runtime.local?.deviceLabel)
        assertEquals("Build helper", runtime.local?.agentLabel)
        assertEquals("Codex in Laptop", runtime.label)
    }
    @Test fun anAbsentAgentOnAConnectedComputerIsUnavailableNotOffline() = runTest { // #8830
        val reason = "Grok Build is not installed on this computer."
        response = """{"runtimes":[{"id":"local","provider":"grok","label":"Grok Build","status":"active","kind":"local","local":{"deviceId":"host","deviceLabel":"Laptop","online":false,"probeError":"$reason"}}]}"""
        val runtime = api.catalog().single()
        val presence = ComputerPresence.of(runtime.local, emptyList())
        for (refusal in listOf(null, "The computer running this runtime is offline. Open Nuphos on it, or switch to another runtime.")) {
            val hint = ChatRow.rows(emptyList(), error = refusal, presence = presence).filterIsInstance<ChatRow.Hint>().single()
            assertEquals(reason, hint.text)
        }
        assertEquals(R.string.agent_remove_local_body, RuntimeRemoval.description(runtime)?.resId)
    }
    @Test fun managementUsesExactPatchAndBothDeletionReceipts() = runTest {
        response = runtime
        api.update("saved-id", label = " Renamed ")
        assertEquals("PATCH", requests.last().method)
        assertEquals("""{"label":"Renamed"}""", payload())
        api.update("saved-id", status = "disabled")
        assertEquals("""{"status":"disabled"}""", payload())
        assertEquals("/teams/507f1f77bcf86cd799439011/agent-runtimes/saved-id", requests.last().url.encodedPath)
        status = 202; response = """{"status":"deleting"}"""
        assertTrue(api.remove("saved-id")); assertEquals("DELETE", requests.last().method)
        for (invalid in listOf("{}", """{"status":"disconnected"}""")) {
            response = invalid
            try { api.remove("saved-id"); fail() } catch (_: NuphosApi.Failure.InvalidResponse) { }
        }
        status = 204; response = ""; assertFalse(api.remove("saved-id"))
        val count = requests.size
        try { api.update("../other", label = "Name"); fail() } catch (_: IllegalArgumentException) { }
        try { api.update("saved-id", status = "invented"); fail() } catch (_: IllegalArgumentException) { }
        try { api.update("saved-id", label = " "); fail() } catch (_: IllegalArgumentException) { }
        assertEquals(count, requests.size)
    }
    @Test fun quotaSnapshotKeepsWindowsAndSkipsMalformedEntries() = runTest {
        response = """{"quotas":[{"runtimeId":"saved-id","available":true,"windows":[{"label":"5h","usedPercent":12.5,"resetsAt":"2030-01-01T00:00:00Z"},{"label":"7d","usedPercent":80}]},{"runtimeId":"offline","available":false,"reason":"Offline","windows":[]},{"runtimeId":"bad","available":true,"windows":[{"label":"bad","usedPercent":-1}]}]}"""
        val quotas = api.quotas()
        assertEquals(setOf("saved-id", "offline"), quotas.keys)
        assertEquals(12.5, quotas.getValue("saved-id").windows.first().usedPercent, 0.0)
        assertEquals("2030-01-01T00:00:00Z", quotas.getValue("saved-id").windows.first().resetsAt)
        assertFalse(quotas.getValue("offline").available)
        assertEquals("/teams/507f1f77bcf86cd799439011/agent-runtimes/quota", requests.last().url.encodedPath)
        response = "{}"
        try { api.quotas(); fail() } catch (_: NuphosApi.Failure.InvalidResponse) { }
    }
    @Test fun catalogReadsExistingRuntimesWithoutCreatingAny() = runTest {
        assertTrue(api.catalog().single().selectable)
        assertEquals("GET", requests.single().method)
        assertEquals("/teams/507f1f77bcf86cd799439011/agent-runtimes", requests.single().url.encodedPath)
    }
    @Test fun exactLoginCodeAndCancelBodiesAndStates() = runTest {
        status = 202; response = login(); val attempt = api.start("saved-id")
        assertEquals(attemptId, attempt.attemptId); assertEquals(0, payload().length)
        status = 200; api.code("saved-id", attemptId, " code#state ")
        assertEquals("""{"attemptId":"$attemptId","code":"code#state"}""", payload())
        assertTrue(requests.last().url.encodedPath.endsWith("/saved-id/login/code"))
        response = login("connected"); val connected = api.login("saved-id")
        assertNull(connected.userCode); assertNull(connected.authorizationUrl); assertNull(connected.verificationUri)
        status = 204; response = ""; api.cancel("saved-id", attemptId)
        assertEquals("DELETE", requests.last().method); assertEquals("""{"attemptId":"$attemptId"}""", payload())
    }
    @Test fun exact404AbsenceDiffersFromOther404And403DoesNotExpire() = runTest {
        status = 404; response = """{"error":{"code":"runtime_login_not_found"}}"""
        try { api.login("saved-id"); fail() } catch (_: RuntimeLoginAbsent) { }
        response = """{"error":{"code":"runtime_not_found"}}"""
        try { api.login("saved-id"); fail() } catch (e: RuntimeHttpFailure) { assertEquals("runtime_not_found", e.errorCode) }
        status = 403
        try { api.start("saved-id"); fail() } catch (e: RuntimeHttpFailure) { assertEquals(403, e.status) }
        status = 401
        try { api.catalog(); fail() } catch (_: NuphosApi.Failure.Unauthorized) { }
    }
    @Test fun malformedResponsesAndUnexpectedSuccessStatusAreRejected() = runTest {
        response = "{}"; try { api.catalog(); fail() } catch (_: NuphosApi.Failure.InvalidResponse) { }
        response = login("invented"); try { api.login("saved-id"); fail() } catch (_: NuphosApi.Failure.InvalidResponse) { }
        response = login().replace(attemptId, "bad"); try { api.login("saved-id"); fail() } catch (_: NuphosApi.Failure.InvalidResponse) { }
    }
    @Test fun typedStepsUseTheExistingActorBoundContract() = runTest {
        status = 200
        response = """{"attemptId":"$attemptId","state":"awaiting_authorization","expiresAt":"2030-01-01T00:00:00Z","step":{"kind":"choose","message":"Choose provider","options":[{"value":"option","label":"Synthetic option"}]}}"""
        val choice = api.login("saved-id")
        assertEquals("Synthetic option", choice.step!!.options.single().label)
        assertTrue(validRuntimeAnswer(choice,"option")); assertFalse(validRuntimeAnswer(choice,"another"))
        response = response.replace("awaiting_authorization","connected")
        assertNull(api.login("saved-id").step)
        response = login()
        api.code("saved-id",attemptId,"typed input")
        assertEquals("{\"attemptId\":\"$attemptId\",\"code\":\"typed input\"}",payload())
    }
    @Test fun codeAndIdentityValidationMakeNoRequestAndBrowserIsHttpsOnly() = runTest {
        for (code in listOf("", " ", "a\rvalue", "a\nvalue", "a\u0000value", "a".repeat(4097))) {
            try { api.code("saved-id", attemptId, code); fail() } catch (_: IllegalArgumentException) { }
        }
        try { api.start("../other"); fail() } catch (_: IllegalArgumentException) { }
        assertTrue(requests.isEmpty())
        for (url in listOf("http://example.test", "https://user:pass@example.test", "javascript:alert(1)", "https:///bad")) assertFalse(runtimeHttpsUrl(url))
        assertTrue(runtimeHttpsUrl("https://example.test/auth?state=synthetic"))
    }
    @Test fun antigravityCallbackAddressIsAcceptedOnThatHostAndWithinTheRuntimeLine() {
        val callback = "https://antigravity.google/oauth-callback?"
        for (ok in listOf(
            "${callback}code=4/0Ab-c_d&scope=https://www.googleapis.com/auth/cloud-platform&state=s",
            "${callback}state=s&code=4%2F0Ab",
            callback + "c".repeat(4096 - callback.length),
        )) assertTrue(ok.take(60), validRuntimeCode(ok))
        for (bad in listOf(
            "https://antigravity.google.evil/oauth-callback?code=4/0Ab",
            "https://antigravity.google@evil.example/oauth-callback?code=4/0Ab",
            "https://antigravity.google:8443/oauth-callback?code=4/0Ab",
            "http://antigravity.google/oauth-callback?code=4/0Ab",
            "https://antigravity.google/other?code=4/0Ab",
            "${callback}code=4/0Ab c",
            "https://antigravity.google/oauth-callback",
            callback + "c".repeat(4097 - callback.length),
        )) assertFalse(bad.take(60), validRuntimeCode(bad))
        assertTrue(validRuntimeCode("4/0Ab-c_d"))
        assertTrue(validRuntimeCode("http://127.0.0.1:51881/?code=x&state=s"))
    }
}
