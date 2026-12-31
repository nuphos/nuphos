package ai.nuphos.android.data

import ai.nuphos.android.model.PlanLink
import kotlinx.coroutines.test.runTest
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RequestPathValidationTest {
    private fun fakeClient(requests: MutableList<Request>, body: String = "{}"): OkHttpClient =
        OkHttpClient.Builder().addInterceptor { chain ->
            requests.add(chain.request())
            Response.Builder()
                .request(chain.request())
                .protocol(Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(body.toResponseBody(Http.jsonMedia))
                .build()
        }.build()

    @Test
    fun planLinkRejectsInvalidIdsAndEncodedSegments() {
        assertEquals(PlanLink.Target("teamA", "plan-1_2"), PlanLink.target("https://nuphos.ai/teams/teamA/plans/plan-1_2"))
        assertEquals(PlanLink.Target("teamA", "planB"), PlanLink.target("https://nuphos.ai/teams/teamA/plans/planB/"))
        assertEquals(PlanLink.Target("teamA", "planB"), PlanLink.target("/teams/teamA/plans/planB"))

        val rejected = listOf(
            "https://nuphos.ai/teams/teamA/plans/..%5C..%5Cauth%5Cme",
            "https://nuphos.ai/teams/teamA/plans/%2e%2e",
            "https://nuphos.ai/teams/teamA/plans/%2E%2E%2Fother",
            "https://nuphos.ai/teams/teamA/plans/..",
            "https://nuphos.ai/teams/teamA/plans/.",
            "https://nuphos.ai/teams/..%5Cother/plans/planB",
            "https://nuphos.ai/teams/teamA/plans/plan%20B",
            "https://nuphos.ai/teams/teamA/plans/${"a".repeat(129)}",
            "https://nuphos.ai/teams/teamA/plans/planB/extra",
        )
        for (url in rejected) {
            assertNull(url, PlanLink.target(url))
        }
    }

    @Test
    fun agentChatApiRejectsMalformedPathsAndIdsBeforeDispatch() = runTest {
        val requests = mutableListOf<Request>()
        val original = Http.client
        Http.client = fakeClient(requests, """{"id":"plan_1-a","title":"Sample"}""")
        try {
            val badIds = listOf("..\\..\\auth\\me", "..", ".", "a/b", "a\\b", "%2e%2e", "%2E%2E%2Fother", "a%2Fb", "a%5cb", "x?y=1", "x#y", "", "a".repeat(129))
            for (bad in badIds) {
                assertTrue("plan($bad)", runCatching { AgentChatApi.plan("tok", "team1", bad) }.exceptionOrNull() is IllegalArgumentException)
                assertTrue("updatePlan($bad)", runCatching { AgentChatApi.updatePlan("tok", "team1", bad, "approved") }.exceptionOrNull() is IllegalArgumentException)
                assertTrue("feedback($bad)", runCatching { AgentChatApi.feedback("tok", "team1", "session1", bad, "up") }.exceptionOrNull() is IllegalArgumentException)
                assertTrue("setReaction($bad)", runCatching { AgentChatApi.setReaction("tok", "team1", "session1", bad, "\uD83D\uDC4D", true) }.exceptionOrNull() is IllegalArgumentException)
                assertTrue("unqueue($bad)", runCatching { AgentChatApi.unqueue("tok", "team1", "session1", bad) }.exceptionOrNull() is IllegalArgumentException)
            }

            val badPaths = listOf(
                "agent/plans/../../auth/me",
                "agent/plans/..\\..\\auth\\me",
                "agent/plans/%2e%2e/me",
                "agent/plans/%2E%2E",
                "agent/plans/a%2Fb",
                "agent/plans/a%5cb",
                "agent/plans/./me",
                "agent/plans/a?x=1",
                "agent/plans/a#x",
                "",
            )
            for (path in badPaths) {
                assertTrue("send($path)", runCatching { AgentChatApi.send("GET", path, "tok") }.exceptionOrNull() is IllegalArgumentException)
                assertTrue("send encoded($path)", runCatching { AgentChatApi.send("GET", path, "tok", encodedPath = true) }.exceptionOrNull() is IllegalArgumentException)
            }
            assertTrue(
                "setReaction bad emoji",
                runCatching { AgentChatApi.setReaction("tok", "team1", "session1", "msg_1", "..", true) }.exceptionOrNull() is IllegalArgumentException,
            )
            assertEquals("no malformed call may reach transport", 0, requests.size)

            val plan = AgentChatApi.plan("tok", "team1", "plan_1-a")
            assertEquals("plan_1-a", plan.id)
            AgentChatApi.feedback("tok", "team1", "session1", "msg_1-a", "up")
            AgentChatApi.setReaction("tok", "team1", "session1", "msg_1-a", "\uD83D\uDC4D", true)
            assertEquals(3, requests.size)
            assertEquals("/agent/plans/plan_1-a", requests[0].url.encodedPath)
            assertEquals("/agent/conversations/session1/messages/msg_1-a/feedback", requests[1].url.encodedPath)
            assertEquals("/agent/conversations/session1/messages/msg_1-a/reactions/%F0%9F%91%8D", requests[2].url.encodedPath)
        } finally {
            Http.client = original
        }
    }

    @Test
    fun nuphosApiConnectorApiAndAccountApiRejectMalformedPathsBeforeDispatch() = runTest {
        val requests = mutableListOf<Request>()
        val client = fakeClient(requests)
        val original = Http.client
        Http.client = client
        try {
            for (bad in listOf("..\\..\\auth\\me", "..", ".", "%2e%2e", "%2E%2E%2Fother", "a%5cb", "a?x=1", "a#x")) {
                assertTrue(
                    "conversationDetail($bad)",
                    runCatching { NuphosApi.conversationDetail(client, "tok", "team1", bad) }.exceptionOrNull() is IllegalArgumentException,
                )
            }
            assertTrue(
                "ConnectorApi bad path",
                runCatching { ConnectorApi("tok").request("GET", "team1", "../other", null, emptyMap()) }.exceptionOrNull() is IllegalArgumentException,
            )
            assertTrue(
                "ConnectorApi backslash",
                runCatching { ConnectorApi("tok").request("GET", "team1", "a\\b", null, emptyMap()) }.exceptionOrNull() is IllegalArgumentException,
            )
            assertTrue(
                "ConnectorApi bad team",
                runCatching { ConnectorApi("tok").request("GET", "..", "connectors", null, emptyMap()) }.exceptionOrNull() is IllegalArgumentException,
            )
            assertTrue(
                "AccountApi bad passkey id",
                runCatching { AccountApi("tok", client).removePasskey("../sessions", "123456") }.exceptionOrNull() is IllegalArgumentException,
            )
            assertEquals("no malformed call may reach transport", 0, requests.size)
        } finally {
            Http.client = original
        }
    }

    @Test
    fun conversationActionsSegmentRejectsDotSegments() {
        for (bad in listOf(".", "..", "")) {
            assertTrue("segment($bad)", runCatching { ConversationActions.segment(bad) }.exceptionOrNull() is IllegalArgumentException)
        }
        assertNull(ConversationActions.shareUrl("..", "session1"))
        assertNull(ConversationActions.shareUrl("team1", "."))
        assertEquals("a.b", ConversationActions.segment("a.b"))
    }

    @Test
    fun requestPathValidatorAcceptsValidPathsAndRejectsDotOrEncodedSegments() {
        for (bad in listOf(
            "agent/plans/../../auth/me",
            "agent/plans/%2e%2e/x",
            "agent/plans/%2E%2E",
            "a/./b",
            "a\\b",
            "a/b?x",
            "a/b#x",
            "a%2Fb",
            "a%5cb",
            ".",
            "..",
            "",
        )) {
            assertFalse(bad, NuphosApi.isSafeRequestPath(bad))
        }
        for (good in listOf(
            "agent/plans/plan-1_2",
            "agent/chat",
            "agent/conversations/s1/messages/m1/reactions/\uD83D\uDC4D",
            "a/b.c/d",
        )) {
            assertTrue(good, NuphosApi.isSafeRequestPath(good))
        }
    }
}
