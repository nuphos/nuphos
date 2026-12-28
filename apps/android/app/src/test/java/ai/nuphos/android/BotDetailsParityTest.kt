package ai.nuphos.android

import ai.nuphos.android.data.BotActions
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.RuntimeQuota
import ai.nuphos.android.model.CredentialCatalog
import ai.nuphos.android.model.CredentialSelection
import ai.nuphos.android.ui.theme.AvatarBackgroundOrder
import ai.nuphos.android.ui.theme.avatarScene
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BotDetailsParityTest {

    @Test
    fun facesReadsTheTeamsPickableNames() = runBlocking {
        var path: String? = null
        var query: List<Pair<String, String>>? = null
        val faces = BotActions.faces("tok", "team-1") { _, p, _, q, _ ->
            path = p
            query = q
            """{"faces":["01-vermeer-girl","31-aurora"]}"""
        }
        assertEquals("agent/bot-faces", path)
        assertEquals(listOf("teamId" to "team-1"), query)
        assertEquals(setOf("01-vermeer-girl", "31-aurora"), faces)
    }

    @Test
    fun pickableFacesIsNullWhenTheListCannotBeRead() = runBlocking {
        org.junit.Assert.assertNull(BotActions.pickableFaces("tok", "team-1") { _, _, _, _, _ -> throw java.io.IOException("offline") })
        org.junit.Assert.assertNull(BotActions.pickableFaces("tok", "team-1") { _, _, _, _, _ -> """{"nope":1}""" })
        assertEquals(setOf("05-rembrandt"), BotActions.pickableFaces("tok", "team-1") { _, _, _, _, _ -> """{"faces":["05-rembrandt"]}""" })
        val cancelled = runCatching { BotActions.pickableFaces("tok", "team-1") { _, _, _, _, _ -> throw kotlinx.coroutines.CancellationException("gone") } }
        org.junit.Assert.assertTrue("A cancelled read is not a failed one", cancelled.exceptionOrNull() is kotlinx.coroutines.CancellationException)
    }

    @Test
    fun pickableFacesReadsAgainUpToItsAttempts() = kotlinx.coroutines.test.runTest {
        var reads = 0
        assertEquals(setOf("05-rembrandt"), BotActions.pickableFaces("tok", "team-1", attempts = 3) { _, _, _, _, _ ->
            if (++reads < 3) throw java.io.IOException("offline") else """{"faces":["05-rembrandt"]}"""
        })
        assertEquals(3, reads)
        reads = 0
        org.junit.Assert.assertNull(BotActions.pickableFaces("tok", "team-1", attempts = 3) { _, _, _, _, _ -> reads++; throw java.io.IOException("offline") })
        assertEquals("read more than its attempts", 3, reads)
    }

    @Test
    fun setAvatarSendsAvatarAndBackground() = runBlocking {
        var method: String? = null
        var path: String? = null
        var query: List<Pair<String, String>>? = null
        var body: JsonValue? = null
        BotActions.setAvatar(
            token = "tok",
            team = "team-1",
            session = "bot-1",
            avatar = "02-leonardo",
            background = "sky",
        ) { m, p, _, q, b ->
            method = m
            path = p
            query = q
            body = b
            "{}"
        }
        assertEquals("PATCH", method)
        assertEquals("agent/conversations/bot-1/avatar", path)
        assertEquals(listOf("teamId" to "team-1"), query)
        assertEquals("02-leonardo", body?.get("avatar")?.stringValue)
        assertEquals("sky", body?.get("background")?.stringValue)
    }

    @Test
    fun credentialSelectionCountsScopesIndependently() {
        val selection = CredentialSelection(
            ids = mapOf(
                "githubInstallationIds" to setOf("gh-1", "gh-2"),
                "notionIntegrationIds" to setOf("n-1"),
                "deviceIds" to setOf("dev-1", "dev-2", "dev-3"),
            ),
        )
        assertEquals(3, selection.count(devices = false))
        assertEquals(3, selection.count(devices = true))
        assertEquals(6, selection.count)
    }

    @Test
    fun reachingAppliesAllFlagsAndUnsetTeamWideProviders() {
        val github = CredentialCatalog.Provider("githubInstallations", "githubInstallationIds", "GitHub", "installationId", listOf("accountLogin"), emptyList())
        val devices = CredentialCatalog.Provider("devices", "deviceIds", "Computers", "id", listOf("label"), emptyList())
        val catalog = CredentialCatalog(
            sections = listOf(
                CredentialCatalog.Section(
                    provider = github,
                    items = listOf(
                        CredentialCatalog.Item(github, "gh-1", "org-a", null),
                    ),
                ),
                CredentialCatalog.Section(
                    provider = devices,
                    items = listOf(
                        CredentialCatalog.Item(devices, "dev-1", "Mac", null),
                        CredentialCatalog.Item(devices, "dev-off", "Offline", null, unavailable = true),
                    ),
                ),
            ),
        )
        val selection = CredentialSelection(stored = emptySet(), allDevices = true).reaching(catalog)
        assertEquals(setOf("gh-1"), selection.ids["githubInstallationIds"])
        assertEquals(setOf("dev-1"), selection.ids["deviceIds"])
        assertEquals(1, selection.count(devices = false))
        assertEquals(1, selection.count(devices = true))
    }

    @Test
    fun runtimeQuotaTightestSelectsHighestUsedWindowWhenAvailable() {
        val quota = RuntimeQuota(
            runtimeId = "rt-1",
            available = true,
            windows = listOf(
                RuntimeQuota.Window("5-hour", usedPercent = 38.0),
                RuntimeQuota.Window("weekly", usedPercent = 85.0),
            ),
        )
        assertEquals("weekly", quota.tightest?.label)
        assertEquals(15, quota.tightest?.leftPercent)

        val unavailable = quota.copy(available = false, reason = "Sign in required")
        assertNull(unavailable.tightest)
        assertTrue(unavailable.needsSignIn)
    }

    @Test
    fun avatarBackgroundOrderMatchesIosHexSortedOrder() {
        assertEquals(
            listOf("none", "mint", "sky", "slate", "sage", "lilac", "sand", "rose", "peach", "winter-grove"),
            AvatarBackgroundOrder,
        )
    }

    @Test
    fun aSceneHasItsBundledImageAndATintDoesNot() {
        assertEquals("bot-avatar-backgrounds/winter-grove.svg", avatarScene("winter-grove"))
        listOf(null, "", "none", "mint", "future-scene").forEach { assertNull(it, avatarScene(it)) }
    }
}
