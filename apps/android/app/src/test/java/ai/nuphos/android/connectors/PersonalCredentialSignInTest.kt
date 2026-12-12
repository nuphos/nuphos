package ai.nuphos.android.connectors

import ai.nuphos.android.data.ConnectorHttpFailure
import ai.nuphos.android.data.ConnectorTransport
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.PersonalCredentialTransport
import ai.nuphos.android.session.ConnectorCallback
import ai.nuphos.android.session.ConnectorIntents
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.session.PersonalCredentialCallback
import ai.nuphos.android.session.PersonalCredentialIntents
import ai.nuphos.android.session.PersonalOutcome
import ai.nuphos.android.session.PersonalPending
import ai.nuphos.android.session.PersonalPendingStorage
import ai.nuphos.android.session.PersonalSignIn
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Signing in to the member's own Google account (#5851), as iOS `ConnectorsStore.connectPersonal`:
 * `start` with the team, the browser, a `nuphos://personal-credential` return checked for its
 * provider and state, then `complete` with the one-time code. The store holds the sign-in while the
 * browser is up, stored as a team sign-in is, so its return completes with no screen waiting.
 */
class PersonalCredentialSignInTest {
    private val calls = mutableListOf<String>()
    private var startFails = false
    private var completeFails = false
    private var time = 1_000L
    private val personal = PersonalCredentialTransport { method, path, body, _ ->
        calls += "$method $path ${body?.let(::render)}"
        when {
            path.endsWith("/start") -> if (startFails) throw ConnectorHttpFailure(400)
                else JsonValue.parse("""{"authorizeUrl":"https://accounts.example/o/oauth2/auth?x=1","state":"s1"}""")!!
            path.endsWith("/complete") -> if (completeFails) throw ConnectorHttpFailure(400) else JsonValue.obj("provider" to JsonValue.Str("gmail"))
            else -> error("unexpected $path")
        }
    }
    private val saved = object : PersonalPendingStorage {
        var value: PersonalPending? = null
        override fun read() = value
        override fun write(pending: PersonalPending?) { value = pending }
    }
    private fun newStore() = ConnectorsStore(ConnectorTransport { _, _, _, _, _ -> error("not a team route") },
        now = { time }, personal = personal, personalStorage = saved)
    private val store = newStore()

    private fun render(value: JsonValue): String =
        (value as JsonValue.Obj).value.entries.sortedBy { it.key }.joinToString(",", "{", "}") { "${it.key}=${it.value.stringValue}" }

    /** Starts, then the return reaches the store with no screen involved, as Home hands it over. */
    private suspend fun signIn(returnUri: String): PersonalSignIn? {
        assertEquals("https://accounts.example/o/oauth2/auth?x=1", store.startPersonal("gmail", "team1"))
        store.handlePersonalCallback(returnUri)
        return store.personalOutcome?.result
    }

    @After fun clear() { PersonalCredentialIntents.callback.value = null }

    @Test fun aMatchingReturnIsClaimedWithItsCode() = runTest {
        assertEquals(PersonalSignIn.Saved, signIn("nuphos://personal-credential?provider=gmail&state=s1&code=c%2B1"))
        assertEquals(PersonalOutcome("team1", "gmail", PersonalSignIn.Saved), store.personalOutcome)
        assertEquals(listOf(
            "POST personal-credentials/gmail/start {teamId=team1}",
            "POST personal-credentials/gmail/complete {code=c+1,state=s1}",
        ), calls)
        assertNull(store.connectingPersonal)
        assertNull(saved.value)
        store.consumePersonalOutcome()
        assertNull(store.personalOutcome)
    }

    /** #5900: a question's card runs the whole sign-in and takes its outcome for itself. */
    @Test fun aCardSignsInFromStartToEnd() = runTest {
        val opened = mutableListOf<String>()
        val result = store.connectPersonal("gmail", "team1") { url ->
            opened += url
            // Back from the browser with the return, as Home hands it to the store.
            store.handlePersonalCallback("nuphos://personal-credential?provider=gmail&state=s1&code=c1")
        }
        assertEquals(PersonalSignIn.Saved, result)
        assertEquals(listOf("https://accounts.example/o/oauth2/auth?x=1"), opened)
        assertTrue(calls.contains("POST personal-credentials/gmail/complete {code=c1,state=s1}"))
        assertNull(store.personalOutcome)
        assertNull(store.connectingPersonal)
    }

    @Test fun aCardSignInClosedWithoutAReturnEndsQuietly() = runTest {
        assertEquals(PersonalSignIn.Cancelled, store.connectPersonal("gmail", "team1") {})
        assertFalse(calls.any { it.contains("/complete") })
        assertNull(store.personalPending)
        assertNull(store.personalOutcome)
    }

    @Test fun aCardSignInThatCannotStartSaysWhy() = runTest {
        startFails = true
        assertTrue(store.connectPersonal("gmail", "team1") { error("not opened") } is PersonalSignIn.Failed)
        assertNull(store.personalOutcome)
    }

    @Test fun theSignInIsStoredWhileTheBrowserIsUp() = runTest {
        store.startPersonal("gmail", "team1")
        assertEquals(PersonalPending("team1", "gmail", "s1", 601_000), saved.value)
        assertEquals("gmail", store.connectingPersonal)
    }

    @Test fun aReturnAfterTheActivityAndItsStoreAreGoneStillCompletes() = runTest {
        store.startPersonal("gmail", "team1")
        // The Activity was destroyed in the background: Root builds a new store, which reads the sign-in back.
        val rebuilt = newStore()
        assertEquals(PersonalPending("team1", "gmail", "s1", 601_000), rebuilt.personalPending)
        assertEquals("gmail", rebuilt.connectingPersonal)
        rebuilt.handlePersonalCallback("nuphos://personal-credential?provider=gmail&state=s1&code=c1")
        assertEquals(PersonalOutcome("team1", "gmail", PersonalSignIn.Saved), rebuilt.personalOutcome)
        assertTrue(calls.contains("POST personal-credentials/gmail/complete {code=c1,state=s1}"))
        assertNull(saved.value)
    }

    @Test fun aReplayedReturnIsNotClaimedTwice() = runTest {
        val uri = "nuphos://personal-credential?provider=gmail&state=s1&code=c1"
        signIn(uri)
        store.consumePersonalOutcome()
        store.handlePersonalCallback(uri)
        assertEquals(1, calls.count { it.contains("/complete") })
        assertNull(store.personalOutcome)
    }

    @Test fun aReturnWithoutASignInIsIgnored() = runTest {
        store.handlePersonalCallback("nuphos://personal-credential?provider=gmail&state=s1&code=c1")
        assertTrue(calls.isEmpty())
        assertNull(store.personalOutcome)
    }

    /** Starts, then an unrelated return, which leaves the sign-in pending for the real one. */
    private suspend fun ignored(returnUri: String) {
        store.startPersonal("gmail", "team1")
        store.handlePersonalCallback(returnUri)
        assertNull(store.personalOutcome)
        assertEquals("s1", store.personalPending?.state)
        store.handlePersonalCallback("nuphos://personal-credential?provider=gmail&state=s1&code=c1")
        assertEquals(PersonalSignIn.Saved, store.personalOutcome?.result)
        assertEquals(1, calls.count { it.contains("/complete") })
    }

    @Test fun aSignInStaysUpAfterAnUnrelatedReturnResumedTheApp() = runTest {
        store.startPersonal("gmail", "team1")
        store.handlePersonalCallback("nuphos://personal-credential?provider=gmail&state=other&code=x")
        store.settlePersonal()
        assertNull(store.personalOutcome)
        assertEquals("s1", store.personalPending?.state)
    }

    @Test fun aSignInWithNoReturnAtAllIsCancelledOnceTheAppIsBack() = runTest {
        store.startPersonal("gmail", "team1")
        store.settlePersonal()
        assertEquals(PersonalSignIn.Cancelled, store.personalOutcome?.result)
        assertNull(store.personalPending)
    }

    @Test fun aReturnForAnotherStateIsIgnored() = runTest {
        ignored("nuphos://personal-credential?provider=gmail&state=other&code=c1")
    }

    @Test fun aReturnForAnotherProviderIsIgnored() = runTest {
        ignored("nuphos://personal-credential?provider=google-drive&state=s1&code=c1")
    }

    @Test fun aRepeatedKeyIsIgnored() = runTest {
        ignored("nuphos://personal-credential?provider=gmail&state=s1&state=s2&code=c1")
    }

    @Test fun anErrorForAnotherStateIsIgnored() = runTest {
        ignored("nuphos://personal-credential?provider=gmail&state=other&error=access_denied")
    }

    @Test fun anErrorWithoutStateIsIgnored() = runTest {
        ignored("nuphos://personal-credential?provider=gmail&error=access_denied")
    }

    @Test fun aReturnWithoutCodeSaysSo() = runTest {
        assertEquals(PersonalSignIn.Failed("The provider came back without a confirmation code. Please try again."),
            signIn("nuphos://personal-credential?provider=gmail&state=s1"))
        assertFalse(calls.any { it.contains("/complete") })
    }

    @Test fun theProvidersRefusalReadsAsCancelled() = runTest {
        assertEquals(PersonalSignIn.Failed("Authorization canceled. Refreshed connectors show the current saved state."),
            signIn("nuphos://personal-credential?provider=gmail&state=s1&error=access_denied&error_description=Shown+by+anyone"))
        assertFalse(calls.any { it.contains("/complete") })
    }

    @Test fun anotherErrorCodeReadsAsUnconfirmedNotAsItsText() = runTest {
        assertEquals(PersonalSignIn.Failed("Could not confirm authorization. Refresh and review connectors before starting again."),
            signIn("nuphos://personal-credential?provider=gmail&state=s1&error=exchange_failed&error_description=Shown+by+anyone"))
        assertFalse(calls.any { it.contains("/complete") })
    }

    @Test fun aBrowserClosedWithoutAReturnIsCancelledQuietly() = runTest {
        store.startPersonal("gmail", "team1")
        store.cancelPersonal()
        assertEquals(PersonalOutcome("team1", "gmail", PersonalSignIn.Cancelled), store.personalOutcome)
        assertNull(store.connectingPersonal)
        assertNull(saved.value)
        // Its late return is not claimed.
        store.handlePersonalCallback("nuphos://personal-credential?provider=gmail&state=s1&code=c1")
        assertFalse(calls.any { it.contains("/complete") })
    }

    @Test fun anExpiredSignInSaysSo() = runTest {
        store.startPersonal("gmail", "team1")
        time += 600_000
        store.expire()
        assertEquals(PersonalSignIn.Failed("Authorization expired. Refresh connectors and start again."), store.personalOutcome?.result)
        assertNull(saved.value)
    }

    @Test fun aStartThatFailsSaysSoAndOpensNothing() = runTest {
        startFails = true
        assertNull(store.startPersonal("gmail", "team1"))
        assertEquals(PersonalSignIn.Failed("Could not start authorization. Try again."), store.personalOutcome?.result)
        assertNull(store.personalPending)
    }

    @Test fun aBrowserThatCannotOpenSaysSo() = runTest {
        store.startPersonal("gmail", "team1")
        store.cancelPersonal("The browser could not open. Refresh connectors before trying again.")
        assertEquals(PersonalSignIn.Failed("The browser could not open. Refresh connectors before trying again."), store.personalOutcome?.result)
    }

    @Test fun aClaimThatFailsSaysSo() = runTest {
        completeFails = true
        assertEquals(PersonalSignIn.Failed("Could not confirm authorization. Refresh and review connectors before starting again."),
            signIn("nuphos://personal-credential?provider=gmail&state=s1&code=c1"))
        assertNull(store.connectingPersonal)
    }

    @Test fun oneSignInAtATime() = runTest {
        store.startPersonal("gmail", "team1")
        assertNull(store.startPersonal("google-drive", "team1"))
        assertEquals(1, calls.count { it.contains("/start") })
        assertEquals("gmail", store.personalPending?.provider)
    }

    @Test fun withoutAPersonalTransportItCannotStart() = runTest {
        val teamOnly = ConnectorsStore(ConnectorTransport { _, _, _, _, _ -> JsonValue.Null })
        assertNull(teamOnly.startPersonal("gmail", "team1"))
        assertEquals(PersonalSignIn.Failed("Could not start authorization. Try again."), teamOnly.personalOutcome?.result)
        assertNull(teamOnly.connectingPersonal)
    }

    @Test fun onlyThePersonalReturnReachesThePersonalSignIn() {
        val uri = "nuphos://personal-credential?provider=gmail&state=s1&code=c1"
        assertFalse(ConnectorCallback.isConnectorUri(uri))
        assertFalse(ConnectorIntents.dispatch(uri))
        assertFalse(PersonalCredentialIntents.dispatch("nuphos://linear-callback?state=s1"))
        assertTrue(PersonalCredentialIntents.dispatch(uri))
        assertEquals(uri, PersonalCredentialIntents.callback.value)
        assertNull(PersonalCredentialCallback.query("nuphos://personal-credential/extra?state=s1"))
        assertNull(PersonalCredentialCallback.query("https://personal-credential?state=s1"))
    }
}
