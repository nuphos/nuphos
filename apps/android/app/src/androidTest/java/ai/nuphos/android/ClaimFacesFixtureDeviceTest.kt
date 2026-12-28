package ai.nuphos.android

import androidx.activity.compose.setContent
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.ui.onboarding.CloudOnboardingTour
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The claim page's face picker lists only the faces the new workspace can pick, as New Bot and
 * Edit Bot do since #7674: a closed face such as `30-christmas-napoleon` is refused by the backend
 * when the first Bot is given it. The backend is stubbed; the computer is ready at once.
 */
@RunWith(AndroidJUnit4::class)
class ClaimFacesFixtureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val app = InstrumentationRegistry.getInstrumentation().targetContext
    private val team = "cccccccccccccccccccccccc"
    private lateinit var original: OkHttpClient
    /** `GET agent/bot-faces`'s body, or null to fail it. */
    @Volatile private var faces: List<String>? = emptyList()

    private val allButClosed = BotAvatars.files.map { it.removeSuffix(".svg") } - "30-christmas-napoleon"

    @Before fun before() {
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val listed = faces
            val (code, text) = when {
                path == "/teams" -> 200 to """{"teams":[{"id":"$team","name":"Fixture Team","isOwner":true}]}"""
                path == "/agent/devices" -> 200 to """{"devices":[{"deviceId":"box-1","label":"Computer 1","online":true,"box":{"state":"running"}}]}"""
                path == "/teams/$team/agent-runtimes" -> 200 to
                    """{"runtimes":[{"id":"opencode-1","provider":"opencode","label":"OpenCode","status":"active","kind":"local","local":{"deviceId":"box-1","online":true}}]}"""
                path == "/agent/bot-faces" -> if (listed == null) 500 to """{"error":"fixture"}"""
                    else 200 to """{"faces":[${listed.joinToString(",") { "\"$it\"" }}]}"""
                else -> 404 to "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture")
                .body(text.toResponseBody(Http.jsonMedia)).build()
        }.build())
    }

    @After fun after() {
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    private fun claim(dark: Boolean = false) {
        compose.runOnIdle {
            compose.activity.setContent {
                NuphosTheme(darkTheme = dark) { CloudOnboardingTour(more = {}, onFinish = {}, startPage = 4, token = "synthetic-claim-faces") }
            }
        }
        val claimText = app.getString(R.string.onboarding_claim_claim)
        compose.waitUntil(10_000) { compose.onAllNodes(hasText(claimText)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("onboarding.next").performClick()
        val ready = app.getString(R.string.onboarding_claim_title_ready)
        compose.waitUntil(30_000) { compose.onAllNodes(hasText(ready)).fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
    }

    private fun tile(name: String) = hasAnyAncestor(hasTestTag("onboarding.claim.faces")) and hasContentDescription(name)
    private val anyTile = hasAnyAncestor(hasTestTag("onboarding.claim.faces")) and SemanticsMatcher.keyIsDefined(SemanticsProperties.Selected)
    private fun count(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().size

    private fun closedFaceIsNotListed(dark: Boolean) {
        faces = allButClosed
        claim(dark)
        // The last face the team can pick shares its column with the closed one, so this composes both.
        compose.onNodeWithTag("onboarding.claim.faces").performScrollToNode(tile("Amelia Earhart"))
        compose.waitForIdle()
        assertEquals("the closed face is listed", 0, count(tile("Christmas Napoleon")))
        capture(if (dark) "claim-faces-dark.png" else "claim-faces-light.png")
    }

    @Test fun aFaceTheWorkspaceCannotPickIsNotListedLight() = closedFaceIsNotListed(dark = false)

    @Test fun aFaceTheWorkspaceCannotPickIsNotListedDark() = closedFaceIsNotListed(dark = true)

    @Test fun theFaceDrawnForTheBotIsOneTheWorkspaceCanPick() {
        faces = listOf("05-rembrandt")
        claim()
        assertEquals("tiles listed", 1, count(anyTile))
        assertEquals("Rembrandt is not the face drawn", 1, count(tile("Rembrandt") and isSelected()))
    }

    // Read three times and still unread: no face is offered, so none the backend refuses can be picked.
    private fun anUnreadListOffersNoFace(dark: Boolean) {
        faces = null
        claim(dark)
        assertEquals("faces were offered from a list that couldn't be read", 0, count(anyTile))
        capture(if (dark) "claim-no-face-dark.png" else "claim-no-face-light.png")
    }

    @Test fun anUnreadListOffersNoFaceLight() = anUnreadListOffersNoFace(dark = false)

    @Test fun anUnreadListOffersNoFaceDark() = anUnreadListOffersNoFace(dark = true)

    private fun capture(name: String) {
        compose.waitForIdle()
        val bitmap = compose.onRoot().captureToImage().asAndroidBitmap()
        java.io.File(compose.activity.getExternalFilesDir(null), name).outputStream().use {
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }
}
