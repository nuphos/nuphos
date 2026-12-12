package ai.nuphos.android

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.InvitationsTransport
import ai.nuphos.android.data.WorkspaceTransport
import ai.nuphos.android.model.InvitationTeam
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.TeamInvitation
import ai.nuphos.android.session.InvitationsStore
import ai.nuphos.android.ui.invitations.InvitationsBanner
import ai.nuphos.android.ui.invitations.InvitationsSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import kotlinx.coroutines.CompletableDeferred
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.time.Duration
import java.time.Instant

/**
 * Synthetic invitations rendered in light and dark. The pictures are written only when the run
 * hands the test an output directory, so a pull request can show what the cards look like.
 */
@RunWith(AndroidJUnit4::class)
class InvitationsScreenshotsDeviceTest {
    @get:Rule val compose = createComposeRule()
    private var dark by mutableStateOf(false)

    private fun invite(id: String, team: String, role: String, ago: Duration) = TeamInvitation(
        id = id, teamId = "507f1f77bcf86cd7994390" + id.takeLast(2), team = InvitationTeam("507f1f77bcf86cd7994390" + id.takeLast(2), team),
        inviteeEmail = "me@example.com", role = role, invitedAt = Instant.now().minus(ago).toString(),
    )
    private val alpha = invite("inv11", "Fixture Alpha", "EDITOR", Duration.ofDays(2))
    private val beta = invite("inv12", "Fixture Beta", "VIEWER", Duration.ofHours(3))
    private val gamma = invite("inv13", "Fixture Gamma", "ADMINISTRATOR", Duration.ofMinutes(10))

    private class Api(val list: List<TeamInvitation>, val hold: CompletableDeferred<Unit>? = null, val failAnswer: Boolean = false) : InvitationsTransport {
        override suspend fun pending(): List<TeamInvitation> { hold?.await(); return list }
        override suspend fun accept(id: String) { if (failAnswer) throw IOException("offline") }
        override suspend fun reject(id: String) { if (failAnswer) throw IOException("offline") }
    }
    private val teams = object : WorkspaceTransport {
        override suspend fun memberships() = emptyList<Team>()
        override suspend fun discoverable() = emptyList<Team>()
        override suspend fun create(name: String) = throw UnsupportedOperationException()
        override suspend fun join(teamId: String) = throw UnsupportedOperationException()
    }

    private fun render(api: InvitationsTransport, content: @androidx.compose.runtime.Composable (InvitationsStore) -> Unit): InvitationsStore {
        lateinit var made: InvitationsStore
        compose.setContent {
            val scope = rememberCoroutineScope()
            val resources = androidx.compose.ui.platform.LocalResources.current
            val store = remember { InvitationsStore(api, teams, scope, { true }, { _, _ -> true }, {}, resources) }
            made = store
            NuphosTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content(store) } }
        }
        return made
    }

    private fun shoot(name: String) {
        val dir = InstrumentationRegistry.getArguments().getString("additionalTestOutputDir") ?: return
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        instrumentation.waitForIdleSync()
        Thread.sleep(400)
        val image = instrumentation.uiAutomation.takeScreenshot() ?: error("No screenshot")
        File(dir, "$name.png").outputStream().use { image.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        image.recycle()
    }

    private fun bothThemes(name: String) {
        dark = false; shoot("$name-light")
        dark = true; shoot("$name-dark")
    }

    @Test fun bannerForOneInvitation() {
        render(Api(listOf(alpha))) { store -> Box { InvitationsBanner(store) {} }; androidx.compose.runtime.LaunchedEffect(store) { store.refresh() } }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitations-banner").fetchSemanticsNodes().isNotEmpty() }
        bothThemes("banner-one")
    }

    @Test fun bannerForSeveralInvitations() {
        render(Api(listOf(alpha, beta, gamma))) { store -> Box { InvitationsBanner(store) {} }; androidx.compose.runtime.LaunchedEffect(store) { store.refresh() } }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitations-banner").fetchSemanticsNodes().isNotEmpty() }
        bothThemes("banner-several")
    }

    @Test fun sheetWithCards() {
        render(Api(listOf(alpha, beta, gamma))) { store -> InvitationsSheet(store) {} }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv13").fetchSemanticsNodes().isNotEmpty() }
        bothThemes("sheet-cards")
    }

    @Test fun sheetWhileLoading() {
        render(Api(emptyList(), hold = CompletableDeferred())) { store -> InvitationsSheet(store) {} }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation-skeleton").fetchSemanticsNodes().isNotEmpty() }
        bothThemes("sheet-skeleton")
    }

    @Test fun sheetWithNothingPending() {
        render(Api(emptyList())) { store -> InvitationsSheet(store) {} }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitations-empty").fetchSemanticsNodes().isNotEmpty() }
        bothThemes("sheet-empty")
    }

    @Test fun sheetWithAFailedAnswer() {
        render(Api(listOf(alpha, beta), failAnswer = true)) { store -> InvitationsSheet(store) {} }
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation:inv12").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithText("Accept")[1].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("invitation-error:inv12").fetchSemanticsNodes().isNotEmpty() }
        bothThemes("sheet-card-error-retry")
    }
}
