package ai.nuphos.android

import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.TransferDownloadFile
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.ChannelAgent
import ai.nuphos.android.model.ChannelPost
import ai.nuphos.android.model.ComposerAttachment
import ai.nuphos.android.model.TransferUpload
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.ui.chats.ChannelTranscript
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Synthetic files only: groups come from a fake chat and images from a fake storage call, never the network. */
@RunWith(AndroidJUnit4::class)
class ChannelFilesFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    /** A control in the viewer's bar, by the label it reads out. */
    private fun bar(label: String) = compose.onNode(hasContentDescription(label) and hasAnyAncestor(hasTestTag("viewer-bar")))
    /** The viewer's place in the set: shown in the bar, or read out by the file button where the name takes the room. */
    private fun at(place: String) = hasText(place) or hasStateDescription(place)
    private val dark get() = InstrumentationRegistry.getArguments().getString("darkTheme") == "true"
    private val fetched = ConcurrentHashMap<String, AtomicInteger>()

    private fun png(label: String, color: Int, width: Int = 300, height: Int = 300): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).apply {
            drawColor(color)
            drawText(label, width / 2f, height / 2f + 60, Paint().apply {
                this.color = android.graphics.Color.WHITE; textSize = 180f; textAlign = Paint.Align.CENTER; isAntiAlias = true })
        }
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }
    private val images = mapOf(
        "img1" to png("1", 0xFFE53935.toInt()), "img2" to png("2", 0xFF43A047.toInt()), "img3" to png("3", 0xFF1E88E5.toInt()),
        "img4" to png("4", 0xFFFB8C00.toInt()), "img5" to png("5", 0xFFD500F9.toInt(), 600, 400), "img6" to png("6", 0xFF00ACC1.toInt()),
        "wide" to png("W", 0xFF5E35B1.toInt(), 800, 200), "tall" to png("T", 0xFF6D4C41.toInt(), 360, 640), "long" to png("L", 0xFF546E7A.toInt(), 200, 800),
    )
    private val storage = TransferDownloads(OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val name = request.url.pathSegments.last()
        fetched.getOrPut(name) { AtomicInteger() }.incrementAndGet()
        val bytes = when (name) {
            "guide" -> """# Project notes

這是一份測試文件。讀完後可以直接儲存原始檔案。

| Item | Status |
| --- | --- |
| Reader | Ready |
| Export | Ready |

```swift
let answer = 42
```

[Guide](https://example.invalid/guide)
""".toByteArray()
            "large" -> ByteArray((1 shl 20) - 1) { 65 }
            "invalid" -> byteArrayOf(-1)
            else -> images[name] ?: ByteArray(16)
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
            .body(bytes.toResponseBody(null)).build()
    }.build())

    private fun file(id: String, name: String, type: String) =
        TransferDownloadFile(id, name, "ready", type, "https://fixture.invalid/$id")
    private val groups = mutableMapOf(
        "gA1" to listOf(file("img1", "one.png", "image/png"), file("img2", "two.png", "image/png")),
        "gA2" to listOf(file("img3", "three.png", "image/png")),
        "gB1" to listOf(file("img4", "four.png", "image/png"), file("clip", "clip.mp4", "video/mp4")),
        "gB2" to listOf(file("pdf", "report.pdf", "application/pdf"), file("txt", "notes.txt", "text/plain")),
        "gC1" to listOf(file("img5", "five.png", "image/png")),
        "gD2" to listOf(file("img6", "six.png", "image/png")),
        "gW" to listOf(file("wide", "wide.png", "image/png")), "gT" to listOf(file("tall", "tall.png", "image/png")),
        "gL" to listOf(file("long", "long.png", "image/png")),
    )
    /** Reads that fail now but may work later. */
    private val unread = mutableSetOf("gD1", "gE1", "gE2")
    /** Expired or removed on the server, by the code it answers with. */
    private val gone = mutableMapOf("gX1" to "transfer_expired", "gX2" to "transfer_not_found")
    /** How many times each group was asked for. */
    private val reads = mutableMapOf<String, Int>()

    private inner class Transport : ChannelSession.Transport {
        override suspend fun detail(tail: Int): AgentConversationDetail = error("Not read in this fixture")
        override suspend fun agents() = emptyList<ChannelAgent>()
        override suspend fun attachment(groupId: String): TransferDownloadGroup {
            reads[groupId] = (reads[groupId] ?: 0) + 1
            gone[groupId]?.let { throw ai.nuphos.android.data.NuphosApi.Failure.Http(410, "refused", it) }
            if (groupId in unread) error("Synthetic failed read")
            return TransferDownloadGroup(groupId, "2099-01-01T00:00:00Z", groups.getValue(groupId))
        }
        override suspend fun upload(attachments: List<ComposerAttachment>): String = error("Not posting in this fixture")
        override suspend fun post(text: String, id: String, upload: String?, replyTo: String?, mentions: List<String>) = error("Not posting in this fixture")
    }

    private fun post(id: String, minute: Int, text: String, downloads: List<String> = emptyList(), uploads: List<TransferUpload> = emptyList(),
                     agent: Boolean = true) = ChannelPost(id, if (agent) "agent-ops" else "diana", agent, if (agent) "Release ops" else "Diana Prince",
        text = text, uploads = uploads, downloads = downloads, sentAt = Instant.parse("2026-11-03T12:%02d:00Z".format(minute)))

    private fun render(posts: List<ChannelPost>? = null) {
        val session = ChannelSession("team", "chat-files", "release-planning", Transport())
        val posts = posts ?: listOf(
            post("p1", 0, "Single upload: the text sits below the image.", uploads = listOf(TransferUpload("gC1", listOf("five.png"))), agent = false),
            post("p2", 1, "Two groups, all images:", downloads = listOf("gA1", "gA2")),
            post("p3", 2, "Mixed groups:", downloads = listOf("gB1", "gB2")),
            post("p4", 3, "One group unread, one fine:", downloads = listOf("gD1", "gD2")),
            post("p5", 4, "Both groups unread:", uploads = listOf(TransferUpload("gE1", listOf("old-a.png")), TransferUpload("gE2", listOf("old-b.png"))), agent = false),
        )
        val agents = ai.nuphos.android.session.AgentStore("synthetic-no-credentials", androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().targetContext)
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                androidx.compose.material3.Surface {
                    androidx.compose.runtime.CompositionLocalProvider(ai.nuphos.android.ui.LocalAgentStore provides agents) { ChannelTranscript(session, ChannelPost.items(posts, emptyList(), emptyList()), viewerId = "me", onLink = {}, downloads = storage) }
                }
            }
        }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val inst = InstrumentationRegistry.getInstrumentation()
        java.io.File(inst.targetContext.getExternalFilesDir(null), "$name-${if (dark) "dark" else "light"}.png").outputStream().use {
            inst.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }
    private fun bounds(name: String) = compose.onNodeWithContentDescription(name).fetchSemanticsNode().boundsInRoot
    // A post is long-pressable, so its merged node is the whole post; the words' own node is in the unmerged tree.
    private fun words(text: String) = compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
    private fun scrollTo(text: String) = compose.onNodeWithTag("channel-transcript").performScrollToNode(hasText(text))

    private fun chip(index: Int) = compose.onAllNodesWithTag("attachment-chip", useUnmergedTree = true)[index]

    private fun chipsOpenTheirFiles() {
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("clip.mp4").fetchSemanticsNodes().isNotEmpty() }
        chip(1).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(at("2 / 2")).fetchSemanticsNodes().isNotEmpty() }
        bar("Close").performClick()
        chip(0).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(at("1 / 2")).fetchSemanticsNodes().isNotEmpty() }
        bar("Close").performClick()
    }

    @Test fun aChipInAPostOpensTheUploadedImageOrVideo() {
        render(listOf(post("p1", 0, "See [Image #1] and [Video #1].", uploads = listOf(TransferUpload("gB1", listOf("four.png", "clip.mp4"))), agent = false)))
        chipsOpenTheirFiles()
    }

    @Test fun aChipInATaskMessageOpensTheUploadedImageOrVideo() {
        val session = ChannelSession("team", "chat-files", "release-planning", Transport())
        val words = "See [Image #1] and [Video #1]."
        compose.setContent {
            NuphosTheme { androidx.compose.material3.Surface {
                val refs = ai.nuphos.android.ui.components.rememberAttachmentRefs(listOf("four.png", "clip.mp4"), words)
                ai.nuphos.android.ui.chat.UserMessageContent(null, words, selectable = false, refs = refs) {
                    ai.nuphos.android.ui.chats.ChannelFiles(listOf(TransferUpload("gB1", listOf("four.png", "clip.mp4"))), true,
                        session::transferGroup, { true }, storage, refs = refs)
                }
            } }
        }
        chipsOpenTheirFiles()
    }

    @Test fun aPostsGroupsShareOneGridAndOnePager() {
        render()
        scrollTo("Two groups, all images:")
        compose.waitUntil(5_000) { (fetched["img3"]?.get() ?: 0) > 0 }
        // Two groups, one row of three squares in posting order, below the agent's words.
        val one = bounds("one.png"); val two = bounds("two.png"); val three = bounds("three.png")
        assertEquals(one.top, three.top, 1f)
        assertTrue("$one $two $three", one.left < two.left && two.left < three.left)
        assertEquals(with(compose.density) { 84f * density }, one.width, 2f)
        assertTrue(words("Two groups, all images:").bottom <= one.top)
        shot("channel-files-grid")
        // The pager opens on the tapped image of the second group and pages across both groups.
        compose.onNodeWithContentDescription("three.png").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(at("3 / 3")).fetchSemanticsNodes().isNotEmpty() }
        shot("channel-files-pager")
        bar("Next").performClick()
        compose.onNode(at("1 / 3")).assertExists()
        bar("Next").performClick()
        compose.onNode(at("2 / 3")).assertExists()
        bar("Close").performClick()
        compose.onNode(at("2 / 3")).assertDoesNotExist()
    }

    @Test fun aLoneImageTakesItsOwnShape() {
        render(listOf(post("w", 0, "Wide", downloads = listOf("gW")), post("t", 1, "Tall", downloads = listOf("gT")),
            post("l", 2, "Long", downloads = listOf("gL")), post("s", 3, "Square", downloads = listOf("gD2"))))
        fun assertSize(name: String, text: String, width: Float, height: Float) {
            scrollTo(text)
            compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription(name).fetchSemanticsNodes().isNotEmpty() }
            compose.waitForIdle()
            val box = bounds(name)
            // The node's own size: a tall image can run past the bottom of the screen, which clips its bounds.
            val size = compose.onNodeWithContentDescription(name).fetchSemanticsNode().size
            with(compose.density) {
                assertEquals("$name width", width.dp.toPx(), size.width.toFloat(), 2f)
                assertEquals("$name height", height.dp.toPx(), size.height.toFloat(), 2f)
            }
            val said = words(text)
            val gap = box.top - said.bottom
            with(compose.density) { assertTrue("$name has no band above it: $gap", gap >= 0f && gap <= 16.dp.toPx()) }
        }
        // The longer side is 260, unless the row is narrower: it keeps 48 free on the other side, as iOS,
        // inside the transcript's 16 margins and 720 readable width. A wide image then keeps its shape.
        val row = with(compose.density) { compose.onNodeWithTag("channel-transcript").fetchSemanticsNode().size.width.toDp().value } - 32f
        val cap = minOf(260f, minOf(row, 720f) - 48f)
        assertSize("wide.png", "Wide", cap, cap / 4f)
        assertSize("tall.png", "Tall", 146.25f, 260f)
        assertSize("long.png", "Long", 65f, 260f)
        assertSize("six.png", "Square", cap, cap)
    }
    @Test fun mixedGroupsLoneImagesAndUnreadGroups() {
        render()
        // Mixed: images and videos in one grid, other files as chips below it; the pager holds the images and videos, as on iOS.
        scrollTo("Mixed groups:")
        val four = bounds("four.png"); val clip = bounds("clip.mp4")
        assertEquals(four.top, clip.top, 1f)
        val pdf = words("report.pdf")
        assertTrue("$four $pdf", pdf.top >= four.bottom)
        compose.onNodeWithText("notes.txt").assertExists()
        compose.onNodeWithContentDescription("four.png").performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(at("1 / 2")).fetchSemanticsNodes().isNotEmpty() }
        bar("Close").performClick()
        // One group unread: the other still shows, whole, and the unread one can be retried.
        scrollTo("One group unread, one fine:")
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("six.png").fetchSemanticsNodes().isNotEmpty() }
        assertTrue("A lone image is larger than a square", bounds("six.png").height > with(compose.density) { 200f * density })
        shot("channel-files-mixed")
        // Both unread: the names the post carried, above the person's words, and a retry.
        scrollTo("Both groups unread:")
        compose.waitUntil(5_000) { compose.onAllNodesWithText("old-a.png").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("old-b.png").assertExists()
        assertTrue(words("old-b.png").bottom <= words("Both groups unread:").top)
        assertTrue(compose.onAllNodesWithText("Unavailable", useUnmergedTree = true).fetchSemanticsNodes().size >= 2)
        shot("channel-files-unread")
        val retries = compose.onAllNodesWithText("Retry attachments").fetchSemanticsNodes().size
        assertTrue("Each post with an unread group offers a retry", retries >= 1)
        unread -= "gE1"; groups["gE1"] = listOf(file("img1", "back.png", "image/png"))
        // The retry of Diana's post: the closest one above her words.
        val said = words("Both groups unread:")
        val nodes = compose.onAllNodesWithText("Retry attachments").fetchSemanticsNodes()
        val mine = nodes.indices.filter { nodes[it].boundsInRoot.bottom <= said.top }.maxBy { nodes[it].boundsInRoot.bottom }
        compose.onAllNodesWithText("Retry attachments")[mine].performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("back.png").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("old-a.png").assertDoesNotExist()
        // The upload shows whole above Diana's words.
        scrollTo("Single upload: the text sits below the image.")
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("five.png").fetchSemanticsNodes().isNotEmpty() }
        assertTrue(bounds("five.png").bottom <= words("Single upload: the text sits below the image.").top)
    }

    private val expired = "File expired — no longer available."
    private fun count(text: String) = compose.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().size

    @Test fun expiredOrRemovedUploadsSaySoWithNoRetry() {
        render(listOf(post("x", 0, "Both expired:", uploads = listOf(TransferUpload("gX1", listOf("old-a.png")), TransferUpload("gX2", listOf("old-b.png"))), agent = false)))
        compose.waitUntil(5_000) { count(expired) == 2 }
        assertTrue(words("old-a.png").bottom <= words("old-b.png").top)
        assertEquals(0, count("Retry attachments"))
        shot("channel-files-expired")
    }

    @Test fun anExpiredUploadIsNamedBesideFilesThatStillRead() {
        render(listOf(post("x", 0, "One expired:", uploads = listOf(TransferUpload("gX1", listOf("old-a.png")), TransferUpload("gB2", listOf("report.pdf", "notes.txt"))), agent = false)))
        compose.waitUntil(5_000) { count(expired) == 1 }
        assertEquals(1, count("old-a.png")); assertEquals(1, count("report.pdf"))
        assertEquals(0, count("Retry attachments"))
    }

    @Test fun retryStaysForAFailedReadBesideAnExpiredUpload() {
        render(listOf(post("x", 0, "Mixed:", uploads = listOf(TransferUpload("gX1", listOf("old-a.png")), TransferUpload("gE1", listOf("old-b.png"))), agent = false)))
        compose.waitUntil(5_000) { count(expired) == 1 && count("Unavailable") == 1 }
        // The retry fails again, and now the expired file couldn't be read either. It still says expired.
        gone -= "gX1"; unread += "gX1"
        compose.onNodeWithText("Retry attachments", useUnmergedTree = true).performClick()
        compose.waitUntil(5_000) { reads["gE1"] == 2 && count("Retry attachments") == 1 }
        assertEquals(1, count(expired)); assertEquals(1, count("Unavailable"))
        assertEquals(1, reads["gX1"])
        unread -= "gE1"; groups["gE1"] = listOf(file("txt", "back.txt", "text/plain"))
        compose.onNodeWithText("Retry attachments", useUnmergedTree = true).performClick()
        compose.waitUntil(5_000) { count("back.txt") == 1 }
        assertEquals(1, count(expired)); assertEquals(0, count("Unavailable"))
        assertEquals(0, count("Retry attachments")); assertEquals(1, reads["gX1"])
    }

    @Test fun anAgentsExpiredFilesSaySoOnceWithoutNames() {
        render(listOf(post("x", 0, "Agent files expired:", downloads = listOf("gX1", "gX2"))))
        compose.waitUntil(5_000) { count(expired) == 1 }
        assertEquals(0, count("Retry attachments"))
    }

    @Test fun anAgentsExpiredFilesStayQuietBesideFilesThatStillRead() {
        render(listOf(post("x", 0, "One agent file expired:", downloads = listOf("gX1", "gB2"))))
        compose.waitUntil(5_000) { count("report.pdf") == 1 }
        assertEquals(0, count(expired)); assertEquals(0, count("Retry attachments"))
    }

    @Test fun filesThatReadEmptyInAChatHaveExpired() {
        groups["gZ"] = emptyList()
        render(listOf(post("x", 0, "Nothing left:", uploads = listOf(TransferUpload("gZ", listOf("old-a.png"))), agent = false)))
        compose.waitUntil(5_000) { count(expired) == 1 }
        assertEquals(1, count("old-a.png")); assertEquals(0, count("Retry attachments"))
    }

    @Test fun markdownFilesPreviewAndKeepSaveAvailable() {
        groups["docs"] = listOf(
            file("guide", "guide.MD", "text/markdown"),
            file("invalid", "bad.md", "text/plain"),
            file("large", "large.md", "text/markdown"),
        )
        render(listOf(post("docs", 0, "Files", downloads = listOf("docs"))))
        fun waitFor(label: String) {
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText(label, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
            }
        }
        waitFor("guide.MD")
        val chip = compose.onNodeWithText("guide.MD")
        val action = androidx.compose.ui.semantics.SemanticsActions.OnClick
        chip
            .assert(SemanticsMatcher("Opens the document") { it.config[action].label == "Open guide.MD" })
        chip.performClick()
        waitFor("Project notes")
        waitFor("Reader")
        waitFor("answer")
        waitFor("Guide")
        compose.onNodeWithContentDescription("Save guide.MD").assertExists()
        InstrumentationRegistry.getInstrumentation().uiAutomation.waitForIdle(300, 3_000)
        shot("markdown-preview")
        compose.onNodeWithContentDescription("Close").performClick()
        compose.onNodeWithText("bad.md").performClick()
        waitFor("Preview unavailable")
        compose.onNodeWithContentDescription("Save bad.md").assertExists()
        InstrumentationRegistry.getInstrumentation().uiAutomation.waitForIdle(300, 3_000)
        shot("markdown-unavailable")
        compose.onNodeWithContentDescription("Close").performClick()
        compose.onNodeWithText("large.md").performClick()
        waitFor("Preview unavailable")
        compose.onNodeWithContentDescription("Save large.md").assertExists()
    }

    /** One Markdown file that read when the chat opened, so its chip can be tapped. */
    private fun renderGuide() {
        groups["docs"] = listOf(file("guide", "guide.MD", "text/markdown"))
        render(listOf(post("docs", 0, "Files", downloads = listOf("docs"))))
        compose.waitUntil(10_000) { count("guide.MD") == 1 }
    }

    @Test fun aMarkdownFileGoneSinceTheChatOpenedSaysSoWithNoRetry() {
        renderGuide()
        listOf("transfer_expired", "transfer_not_found").forEach { code ->
            gone["docs"] = code
            compose.onNodeWithText("guide.MD").performClick()
            compose.waitUntil(10_000) { count(expired) + count("Attachments unavailable") == 1 }
            assertEquals("Retry after $code", 0, count("Retry"))
            assertEquals(1, count(expired))
            assertEquals(0, count("Save guide.MD"))
            compose.onAllNodesWithContentDescription("Save guide.MD").assertCountEquals(0)
            compose.onNodeWithContentDescription("Close").performClick()
        }
    }

    @Test fun aMarkdownFileThatFailedToReadOpensAfterRetry() {
        renderGuide()
        unread += "docs"
        compose.onNodeWithText("guide.MD").performClick()
        compose.waitUntil(10_000) { count("Attachments unavailable") == 1 }
        assertEquals(1, count("Retry")); assertEquals(0, count(expired))
        compose.onNodeWithContentDescription("Save guide.MD").assertExists()
        val before = reads.getValue("docs")
        unread -= "docs"
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Project notes", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(before + 1, reads["docs"])
        assertEquals(0, count("Attachments unavailable"))
    }
}
