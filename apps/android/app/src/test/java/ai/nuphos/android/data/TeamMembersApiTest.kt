package ai.nuphos.android.data

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TeamMembersApiTest {
    private val calls = mutableListOf<String>()
    private fun api(reply: String = "{}") = TeamMembersApi("token", "t1") { method, path, _, _, body ->
        calls += "$method $path ${body?.compact.orEmpty()}".trim()
        reply
    }

    @Test fun membersSkipTheRemovedOnes() = runTest {
        val members = api("""{"members":[{"id":"a","name":"Ada","role":"ADMINISTRATOR"},{"id":"b","name":"Bob","removedAt":"2026-12-01T00:00:00.000Z"}]}""").members()
        assertEquals(listOf("GET teams/t1/members"), calls)
        assertEquals(listOf("a"), members.map { it.id })
    }

    @Test fun invitationsKeepOnlyThePendingOnes() = runTest {
        val pending = api("""{"invitations":[{"id":"a","teamId":"t1","inviteeEmail":"x@y.dev"},{"id":"b","teamId":"t1","acceptedAt":"2026-12-01T00:00:00.000Z"}]}""").invitations()
        assertEquals(listOf("GET teams/t1/invitations"), calls)
        assertEquals(listOf("a"), pending.map { it.id })
    }

    @Test fun inviteSendsTheEmailAndRoleAndReadsEmailSent() = runTest {
        assertTrue(api("""{"invitation":{"id":"a"},"emailSent":true}""").invite("x@y.dev", "VIEWER"))
        assertFalse(api("""{"invitation":{"id":"a"},"emailSent":false}""").invite("x@y.dev", "VIEWER"))
        assertEquals("POST teams/t1/invitations {\"inviteeEmail\":\"x@y.dev\",\"role\":\"VIEWER\"}", calls.first())
    }

    @Test fun writesUseTheTeamScopedPaths() = runTest {
        val a = api()
        a.resend("i1"); a.cancel("i1"); a.setRole("m1", "EDITOR"); a.remove("m1"); a.leave()
        assertEquals(listOf(
            "POST teams/t1/invitations/i1/resend",
            "DELETE teams/t1/invitations/i1",
            "PATCH teams/t1/members/m1 {\"role\":\"EDITOR\"}",
            "DELETE teams/t1/members/m1",
            "POST teams/t1/leave",
        ), calls)
    }
}
