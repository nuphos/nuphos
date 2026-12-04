package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.ConnectorCatalog
import ai.nuphos.android.data.ConnectorTransport
import ai.nuphos.android.session.ConnectorsStore
import ai.nuphos.android.ui.chats.openConnectorSignIn
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The first Bot chat's Connect button (#5679): a sign-in that cannot start or open says why and leaves nothing pending. */
class OnboardingConnectorSignInTest {
    private val linear = ConnectorCatalog.named("linear")!!
    private val requests = mutableListOf<String>()
    private fun store() = ConnectorsStore(ConnectorTransport { method, team, path, _, _ ->
        requests += "$method:$team:$path"
        if (method == "POST") JsonValue.parse("""{"authorizeUrl":"https://provider.example/oauth","state":"abc","expiresAt":"2030-01-01T00:00:00Z"}""")!!
        else JsonValue.obj()
    }, now = { 0 })

    @Test fun browserThatCannotOpenCancelsTheSignInAndSaysSo() = runTest {
        val store = store()
        store.select(Team("team", role = "ADMINISTRATOR"))
        // On a device this is ActivityNotFoundException, which the JVM's android.jar cannot construct.
        val message = openConnectorSignIn(store, linear) { throw IllegalStateException("No Activity found to handle Intent") }
        assertEquals("The browser could not open. Refresh connectors before trying again.", message)
        assertNull(store.pending)
        assertTrue(requests.contains("DELETE:team:linear-workspaces/start-oauth/abc"))
    }

    @Test fun signInThatCannotStartStillSaysSomething() = runTest {
        val store = store()
        store.select(Team("team", role = "MEMBER"))
        val message = openConnectorSignIn(store, linear) { error("opened") }
        assertEquals("Could not start authorization. Try again.", message)
    }

    @Test fun openBrowserReturnsNothingToShow() = runTest {
        val store = store()
        store.select(Team("team", role = "ADMINISTRATOR"))
        var opened: String? = null
        assertNull(openConnectorSignIn(store, linear) { opened = it })
        assertEquals("https://provider.example/oauth", opened)
    }
}
