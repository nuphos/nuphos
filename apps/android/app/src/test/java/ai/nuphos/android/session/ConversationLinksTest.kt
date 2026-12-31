package ai.nuphos.android.session

import ai.nuphos.android.data.BackendOrigin
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class ConversationLinksTest {
    private val team = "69e989027ab63e8d6a0ffcb6"
    private val url = "https://nuphos.ai/teams/$team/agent/8dbdbda6-5c6a-4676-a8f9-dbead7d02741"

    @Test fun exactConversationPathAndOptionalTrailingSlash() {
        val target = ConversationLink.parse(url)!!
        assertEquals(team, target.teamId)
        assertEquals(target, ConversationLink.parse("$url/"))
        assertEquals(url, target.url)
    }

    @Test fun rejectUntrustedAndAmbiguousUrls() {
        listOf(
            url.replace("https:", "http:"), url.replace("https:", "nuphos:"),
            url.replace("nuphos.ai", "nuphos.ai.evil.example"),
            url.replace("nuphos.ai", "www.nuphos.ai"),
            url.replace("nuphos.ai", "user@nuphos.ai"),
            url.replace("nuphos.ai", "nuphos.ai:443"),
            url.replace("/teams/", "/%74eams/"),
            url.replace(team, "../other"), url.replace("/agent/", "/agents/"),
            "$url/extra", "$url//", "$url?token=secret", "$url?", "$url#fragment",
            url.replace("/agent/", "/agent/%2f"), "$url%00", "$url\\extra",
            "https://nuphos.ai/teams/$team/agent/", "not a URL",
        ).forEach { assertNull(it, ConversationLink.parse(it)) }
    }

    private fun encoded(value: String) = java.net.URLEncoder.encode(value, "UTF-8")
    private fun envelope(value: String = url) = "nuphos://open?url=${encoded(value)}"

    @Test fun websiteEnvelopeResolvesToTheSameAuthorizedDestination() {
        val expected = ConversationLink.parse(url)
        assertEquals(expected, ConversationLink.parseIncoming(url))
        assertEquals(expected, ConversationLink.parseIncoming(envelope()))
        assertEquals(expected, ConversationLink.parseIncoming("${envelope()}&path=${encoded(java.net.URI(url).rawPath)}"))
        assertEquals(expected, ConversationLink.parseIncoming("nuphos://open?path=${encoded(java.net.URI(url).rawPath)}&url=${encoded(url)}"))
        assertEquals(expected, ConversationLink.parseIncoming(envelope("$url/")))
        assertNull("Only the incoming-intent boundary unwraps envelopes", ConversationLink.parse(envelope()))
    }

    @Test fun rejectAmbiguousEnvelopesAndNestedOrUntrustedDestinations() {
        listOf(
            envelope().replace("//open?", "//open/?"),
            envelope().replace("//open?", "//user@open?"),
            envelope().replace("//open?", "//open:443?"),
            envelope().replace("//open?", "//google-callback?"),
            "${envelope()}#fragment", "${envelope()}&url=${encoded(url)}",
            "${envelope()}&path=x&path=x", "${envelope()}&unknown=x",
            "${envelope()}&", "nuphos://open?path=${encoded(java.net.URI(url).rawPath)}",
            "nuphos://open?%75rl=${encoded(url)}", "nuphos://open?url=%ZZ",
            "${envelope()}&path=${encoded("/teams/other/agent/other")}",
            envelope(url.replace("nuphos.ai", "evil.example")), envelope("$url?token=secret"),
            envelope("$url#fragment"), envelope(url.replace("/teams/", "/%74eams/")),
            envelope(encoded(url)), envelope(envelope()), envelope(url.replace("https:", "http:")),
            envelope(url.replace("nuphos.ai", "nuphos.ai.evil.example")),
            envelope(url.replace("nuphos.ai", "user@nuphos.ai")),
            envelope(url.replace("nuphos.ai", "www.nuphos.ai")),
            envelope(url.replace("/agent/", "/agent/%252f")),
            "nuphos://open?url=${"a".repeat(4096)}",
        ).forEach { assertNull(it, ConversationLink.parseIncoming(it)) }
    }

    private val site = "https://nuphos.ai/teams/$team"
    private val computerPages = listOf("$site/designs/board-1", "$site/designs/board-1?page=2#frame", "$site/designs/",
        "$site/settings/billing", "$site/home", "$site/new", "$site/devices/box-1", "$site/infra/aws/123456789012",
        "$site/agent/memories", "$site/agent/skills?tab=team#list")

    /** What nuphos.ai sends: `path` carries the page's query and fragment too. */
    private fun handoff(page: String) = "${envelope(page)}&path=${encoded(page.removePrefix("https://nuphos.ai"))}"

    @Test fun computersAndTheirScreensOpenInTheApp() {
        assertEquals(ComputersLink(team), ComputersLink.parse("$site/agents"))
        assertEquals(ComputersLink(team, "box-1"), ComputersLink.parse("$site/desktop/box-1"))
        assertEquals(ComputersLink(team, "box-1"), ComputersLink.parseIncoming(envelope("$site/desktop/box-1")))
        assertNull(ComputersLink.parse("$site/desktop"))
        assertNull(ComputersLink.parse("https://evil.example/teams/$team/agents"))
    }

    @Test fun teamPagesWithoutAScreenAreForAComputerTappedOrHandedOver() {
        for (page in computerPages) {
            assertTrue(page, ComputerPage.matches(page))
            assertTrue(page, ComputerPage.matches(page.removePrefix("https://nuphos.ai")))
            assertTrue(page, ComputerPage.matchesIncoming(page))
            assertTrue(page, ComputerPage.matchesIncoming(handoff(page)))
            assertTrue(page, ComputerPage.matchesIncoming(envelope(page)))
            assertFalse("Only the incoming-intent boundary unwraps envelopes", ComputerPage.matches(handoff(page)))
            assertNull(page, ConversationLink.parse(page))
            assertNull(page, ConversationLink.parseIncoming(handoff(page)))
        }
    }

    @Test fun linksThatAlreadyOpenSomewhereAreNotForAComputer() {
        listOf(
            url, "$url/", "$url?message=1", "$url#latest", "$site/agent", "$site/agent/memories-1", "$site/agent/memories/1",
            "$site/agent/archived", "$site/agent/archived/", "$site/chats", "$site/chats/chat-1",
            "$site/plans", "$site/plans/plan-1", "$site/plans/plan-1?tab=notes", "$site/plans/plan-1#step",
            "$site/boards", "$site/boards/", "$site/boards/board-1", "$site/boards/board-1?view=1#item", "$site/inbox", "$site/triggers", "$site/schedule",
            "$site/connectors", "$site/connectors?add-modal-opened=1", "$site/settings", "$site/settings/", "$site/settings/integrations",
            "$site/settings/members", "$site/settings/members/", "$site/agents", "$site/desktop/box-1",
            "https://nuphos.ai", "https://nuphos.ai/privacy", "https://nuphos.ai/terms", "https://nuphos.ai/changelog/designs",
            site, "$site/", "https://nuphos.ai/teams/other/designs/board-1", "https://docs.nuphos.ai/teams/$team/designs/board-1",
            "http://nuphos.ai/teams/$team/designs/board-1", "https://user@nuphos.ai/teams/$team/designs/board-1",
            "https://nuphos.ai.evil.example/teams/$team/designs/board-1", "//evil.example/teams/$team/designs/board-1",
            "https://example.com", "mailto:hi@example.com", "tel:+15550100", "not a URL", "",
        ).forEach {
            assertFalse(it, ComputerPage.matches(it))
            assertFalse(it, ComputerPage.matchesIncoming(it))
            assertFalse(it, ComputerPage.matchesIncoming(envelope(it)))
        }
        // Archived is still a page, not a conversation.
        for (archived in listOf("$site/agent/archived", "$site/agent/archived/")) {
            assertFalse(archived, ComputerPage.matchesIncoming(handoff(archived)))
            assertNull(archived, ConversationLink.parse(archived))
            assertNull(archived, ConversationLink.parseIncoming(handoff(archived)))
        }
        val page = computerPages.first()
        listOf(envelope(envelope(page)), "${envelope(page)}&unknown=x", "${envelope(page)}#fragment",
            envelope(page).replace("//open?", "//google-callback?"), "nuphos://open", "nuphos://open?path=${encoded("/teams/$team/designs/1")}",
        ).forEach { assertFalse(it, ComputerPage.matchesIncoming(it)) }
    }

    @Test fun aSelfHostedServersPagesStillOpenInTheBrowser() {
        try {
            BackendOrigin.select("https://nuphos.example.test")
            for (page in computerPages + "https://nuphos.example.test/teams/$team/designs/board-1") {
                assertFalse(page, ComputerPage.matches(page))
                assertFalse(page, ComputerPage.matchesIncoming(envelope(page)))
            }
        } finally { BackendOrigin.select(BackendOrigin.DEFAULT) }
    }

    @Test fun pendingSurvivesLoginAndRecreationAndIsConsumedOnce() {
        val pending = PendingConversationLink()
        pending.offer(ConversationLink.parse(url)!!)
        val saved = pending.value.value!!.destination.url
        val restored = PendingConversationLink().also { it.restore(saved) }
        val request = restored.value.value!!
        assertEquals(pending.value.value!!.destination, request.destination)
        assertTrue(restored.complete(request))
        assertFalse(restored.complete(request))
        assertNull(restored.value.value)
    }

    @Test fun aPendingBoardSurvivesRecreationToo() {
        val board = "https://nuphos.ai/teams/$team/boards/launch-plan"
        assertEquals(board, PendingConversationLink().also { it.restore(board) }.value.value?.destination?.url)
    }

    @Test fun lateCompletionCannotConsumeNewTapAndRestoreCannotReplaceIt() {
        val pending = PendingConversationLink()
        val first = ConversationLink.parse(url)!!
        pending.offer(first)
        val old = pending.value.value!!
        val next = first.copy(conversationId = "new-session")
        pending.offer(next)
        pending.restore(url)
        assertFalse(pending.complete(old))
        assertEquals(next, pending.value.value!!.destination)
    }

    @Test fun currentAccountMustHaveMembershipBeforeAnyConversationRead() = runTest {
        var reads = 0
        val resolver = ConversationLinkAccess(memberships = { listOf("other-team") },
            teamId = { it }, conversation = { reads++ })
        assertNull(resolver.resolve(ConversationLink.parse(url)!!))
        assertEquals(0, reads)
    }

    @Test fun authorizedOtherWorkspaceAndConversationAreReadBeforeResolution() = runTest {
        val destination = ConversationLink.parse(url)!!
        var read: ConversationLink? = null
        val resolver = ConversationLinkAccess(memberships = { listOf("other-team", team) },
            teamId = { it }, conversation = { read = it })
        assertEquals(team, resolver.resolve(destination)!!.second)
        assertEquals(destination, read)
    }

    @Test fun resolutionCarriesTheDetailKindSoAChatOpensAsAChat() = runTest {
        val destination = ConversationLink.parse(url)!!
        for (kind in listOf("channel", null)) {
            val detail = ai.nuphos.android.model.AgentConversationDetail(kind = kind)
            val resolver = ConversationLinkAccess(memberships = { listOf(team) }, teamId = { it }, conversation = { detail })
            val resolved = resolver.resolve(destination)!!.third
            assertSame(detail, resolved)
            assertEquals(kind == "channel", resolved.isChannel)
        }
    }

    @Test fun inaccessibleOrDeletedConversationNeverResolves() = runTest {
        for (code in listOf(403, 404, 401, 500)) {
            val resolver = ConversationLinkAccess(memberships = { listOf(team) },
                teamId = { it }, conversation = { throw IllegalStateException("HTTP $code") })
            try {
                resolver.resolve(ConversationLink.parse(url)!!)
                fail("Failed authorization must not resolve")
            } catch (expected: IllegalStateException) { assertEquals("HTTP $code", expected.message) }
        }
    }

    @Test fun identityOrWorkspaceChangeFencesMembershipAndConversationResponses() = runTest {
        val destination = ConversationLink.parse(url)!!
        for (changeDuringMembership in listOf(true, false)) {
            var current = true
            var detailReads = 0
            val resolver = ConversationLinkAccess(
                memberships = { if (changeDuringMembership) current = false; listOf(team) },
                teamId = { it },
                conversation = { detailReads++; current = false },
            )
            assertNull(resolver.resolve(destination) { current })
            assertEquals(if (changeDuringMembership) 0 else 1, detailReads)
        }
    }
}
