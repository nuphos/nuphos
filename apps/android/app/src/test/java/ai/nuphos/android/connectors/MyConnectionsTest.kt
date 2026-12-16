package ai.nuphos.android.connectors

import ai.nuphos.android.R
import ai.nuphos.android.data.ConnectorHttpFailure
import ai.nuphos.android.data.ConnectorTransport
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.PersonalCredentialTransport
import ai.nuphos.android.model.PersonalConnectors
import ai.nuphos.android.model.PersonalCredential
import ai.nuphos.android.model.Team
import ai.nuphos.android.session.ConnectorsStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * My connections on the Connectors page (#6414), as Desktop's: any member lists and disconnects
 * their own accounts, Google and Microsoft ones per team, and a team without a Google OAuth client
 * cannot connect a Google account yet.
 */
class MyConnectionsTest {
    private val member = Team("team1", role = "MEMBER")
    private val calls = mutableListOf<String>()
    private var accounts = """{"credentials":[
        {"id":"gh1","provider":"github","login":"octo-ada","teamId":null,"connectedAt":"2026-12-01T00:00:00Z"},
        {"id":"gm1","provider":"gmail","login":"ada@example.com","teamId":"team1","connectedAt":"2026-12-01T00:00:00Z","status":"reconnect_required"},
        {"id":"gm2","provider":"gmail","login":"ada@other.example","teamId":"team2","connectedAt":"2026-12-01T00:00:00Z"},
        {"id":"ol1","provider":"outlook","login":"ada@contoso.example","teamId":"team1","connectedAt":"2026-12-01T00:00:00Z"}]}"""
    private var googleClient = """{"clientId":null}"""
    private var deleteFails = false
    private val personal = PersonalCredentialTransport { method, path, _, query ->
        calls += "$method $path ${query.toSortedMap()}"
        when (method) {
            "GET" -> JsonValue.parse(accounts)!!
            "DELETE" -> if (deleteFails) throw ConnectorHttpFailure(500) else JsonValue.Null
            else -> error("unexpected $method $path")
        }
    }
    private val team = ConnectorTransport { method, teamId, path, _, _ ->
        calls += "$method teams/$teamId/$path"
        if (path == "google-oauth-client") JsonValue.parse(googleClient)!! else JsonValue.obj()
    }
    private val store = ConnectorsStore(team, personal = personal)

    @Test fun decodesOwnAccountsAndKeepsTeamScopedOnesToTheirTeam() {
        val all = PersonalCredential.decode(JsonValue.parse(accounts)!!)
        assertEquals(listOf("gh1", "gm1", "gm2", "ol1"), all.map { it.id })
        assertTrue(all.single { it.id == "gm1" }.reconnectRequired)
        assertEquals(listOf("gh1"), PersonalConnectors.accounts(all, "github", "team2").map { it.id })
        assertEquals(listOf("gm1"), PersonalConnectors.accounts(all, "gmail", "team1").map { it.id })
        assertEquals(listOf("gm2"), PersonalConnectors.accounts(all, "gmail", "team2").map { it.id })
        assertEquals(emptyList<String>(), PersonalConnectors.accounts(all, "outlook", "team2").map { it.id })
    }

    @Test fun theListMatchesDesktop() {
        assertEquals(listOf("github", "linear", "gmail", "google-drive", "google-calendar", "google-sheets", "google-docs", "google-slides", "outlook", "outlook-calendar", "onedrive", "microsoft-teams"),
            PersonalConnectors.all.map { it.provider })
    }

    @Test fun sheetsDocsAndSlidesAreGoogleAccountsOfTheirTeam() {
        val all = PersonalCredential.decode(JsonValue.parse("""{"credentials":[
            {"id":"sh1","provider":"google-sheets","login":"ada@example.com","teamId":"team1"},
            {"id":"dc2","provider":"google-docs","login":"ada@other.example","teamId":"team2"},
            {"id":"sl1","provider":"google-slides","login":"ada@example.com","teamId":"team1"}]}""")!!)
        assertEquals(listOf("sh1"), PersonalConnectors.accounts(all, "google-sheets", "team1").map { it.id })
        assertEquals(emptyList<String>(), PersonalConnectors.accounts(all, "google-docs", "team1").map { it.id })
        assertEquals(listOf("sl1"), PersonalConnectors.accounts(all, "google-slides", "team1").map { it.id })
        for (provider in listOf("google-sheets", "google-docs", "google-slides")) {
            assertTrue(provider, PersonalConnectors.isGoogle(provider))
            assertEquals(provider, R.string.connectors_personal_disconnect_google, PersonalConnectors.disconnectDescription(provider))
        }
    }

    @Test fun aMemberReadsOwnAccountsAndTheTeamsGoogleClient() = runTest {
        store.select(member)
        calls.clear()
        store.refreshPersonal()
        assertEquals(listOf("GET personal-credentials {}", "GET teams/team1/google-oauth-client"), calls)
        assertEquals(4, store.personalCredentials?.size)
        assertTrue(store.googleClientMissing)
    }

    @Test fun composioOrAClientLetsGoogleConnect() = runTest {
        store.select(member)
        googleClient = """{"clientId":null,"composio":true}"""
        store.refreshPersonal()
        assertFalse(store.googleClientMissing)
        googleClient = """{"clientId":"client.apps.example"}"""
        store.refreshPersonal()
        assertFalse(store.googleClientMissing)
    }

    @Test fun unreadableAccountsStillReadTheGoogleClient() = runTest {
        accounts = "not json"
        store.select(member)
        store.refreshPersonal()
        assertNull(store.personalCredentials)
        assertTrue(store.googleClientMissing)
    }

    @Test fun aMemberDisconnectsOneGitHubAccountWithoutATeam() = runTest {
        store.select(member)
        store.refreshPersonal()
        calls.clear()
        assertTrue(store.disconnectPersonal(store.personalCredentials!!.first { it.id == "gh1" }))
        assertEquals("DELETE personal-credentials/github {connectionId=gh1}", calls.first())
        assertNull(store.notice)
        assertNull(store.disconnectingPersonal)
    }

    @Test fun aGoogleOrMicrosoftAccountIsDisconnectedFromItsTeam() = runTest {
        store.select(member)
        store.refreshPersonal()
        calls.clear()
        store.disconnectPersonal(store.personalCredentials!!.first { it.id == "gm1" })
        store.disconnectPersonal(store.personalCredentials!!.first { it.id == "ol1" })
        assertEquals(listOf("DELETE personal-credentials/gmail {connectionId=gm1, teamId=team1}",
            "DELETE personal-credentials/outlook {connectionId=ol1, teamId=team1}"), calls.filter { it.startsWith("DELETE") })
    }

    @Test fun aFailedDisconnectSaysSoAndReadsAgain() = runTest {
        store.select(member)
        store.refreshPersonal()
        deleteFails = true
        calls.clear()
        assertFalse(store.disconnectPersonal(store.personalCredentials!!.first { it.id == "gh1" }))
        assertEquals("Couldn't disconnect GitHub", store.actionError)
        assertEquals("GET personal-credentials {}", calls[1])
    }

    @Test fun aTeamOnlyTransportListsNoOwnAccounts() = runTest {
        val teamOnly = ConnectorsStore(ConnectorTransport { method, _, path, _, _ -> calls += "$method $path"; JsonValue.obj() })
        teamOnly.select(member)
        calls.clear()
        teamOnly.refreshPersonal()
        assertFalse(teamOnly.personalAvailable)
        assertEquals(emptyList<String>(), calls)
    }
}
