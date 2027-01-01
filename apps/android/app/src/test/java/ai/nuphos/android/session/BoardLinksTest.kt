package ai.nuphos.android.session

import ai.nuphos.android.data.BackendOrigin
import org.junit.Assert.*
import org.junit.Test

class BoardLinksTest {
    private val team = "507f1f77bcf86cd799439011"
    private val path = "/teams/$team/boards/launch_plan-1"
    private val url = "https://nuphos.ai$path"
    private val board = BoardLink(team, "launch_plan-1")

    private fun encoded(value: String) = java.net.URLEncoder.encode(value, "UTF-8")
    private fun envelope(value: String = url) = "nuphos://open?url=${encoded(value)}"

    @Test fun aBoardAddressOrPathNamesItsTeamAndBoard() {
        for (link in listOf(url, "$url/", path, "$path/", "$url?view=1", "$url#item", "$url/?view=1#item")) assertEquals(link, board, BoardLink.parse(link))
        assertEquals(url, board.url)
    }

    @Test fun otherPagesAndSitesAreNotBoards() {
        listOf(
            "https://nuphos.ai/teams/$team/boards", "https://nuphos.ai/teams/$team/boards/", "$url/items", "$url//",
            url.replace("/boards/", "/designs/"), url.replace("/boards/", "/agent/"), url.replace(team, "other"),
            url.replace("https:", "http:"), url.replace("nuphos.ai", "nuphos.ai.evil.example"), url.replace("nuphos.ai", "www.nuphos.ai"),
            url.replace("nuphos.ai", "user@nuphos.ai"), url.replace("nuphos.ai", "nuphos.ai:443"), "//evil.example$path",
            url.replace("/teams/", "/%74eams/"), "$url%2fitems", "not a URL", "", envelope(),
        ).forEach { assertNull(it, BoardLink.parse(it)) }
    }

    /** What nuphos.ai sends: `path` carries the page's query and fragment too. */
    @Test fun theWebsitesEnvelopeNamesTheSameBoard() {
        for (page in listOf(url, "$url/", "$url?view=1#item")) {
            assertEquals(page, board, BoardLink.parseIncoming(page))
            assertEquals(page, board, BoardLink.parseIncoming(envelope(page)))
            assertEquals(page, board, BoardLink.parseIncoming("${envelope(page)}&path=${encoded(page.removePrefix("https://nuphos.ai"))}"))
        }
    }

    @Test fun ambiguousOrUntrustedEnvelopesAreRejected() {
        listOf(
            "${envelope()}&path=${encoded("/teams/$team/boards/another")}", "${envelope()}&path=x", "${envelope()}&unknown=x",
            "${envelope()}&url=${encoded(url)}", "${envelope()}#fragment", envelope(envelope()), envelope(encoded(url)),
            envelope(url.replace("nuphos.ai", "evil.example")), envelope().replace("//open?", "//google-callback?"),
            "nuphos://open?path=${encoded(path)}", "nuphos://open",
        ).forEach { assertNull(it, BoardLink.parseIncoming(it)) }
    }

    @Test fun aSelfHostedServersBoardsAreItsOwn() {
        try {
            BackendOrigin.select("https://nuphos.example.test")
            assertEquals(board, BoardLink.parse("https://nuphos.example.test$path"))
            assertNull(BoardLink.parse(url))
        } finally { BackendOrigin.select(BackendOrigin.DEFAULT) }
    }

    @Test fun aLinkIsAConversationOrABoard() {
        val chat = "https://nuphos.ai/teams/$team/agent/chat-1"
        for ((link, expected) in listOf(url to board, chat to ConversationLink(team, "chat-1"))) {
            assertEquals(expected, InAppLink.parse(link))
            assertEquals(expected, InAppLink.parseIncoming(envelope(link)))
            assertNull(InAppLink.parse(envelope(link)))
        }
        assertNull(InAppLink.parseIncoming(envelope("https://nuphos.ai/teams/$team/designs/poster")))
    }
}
