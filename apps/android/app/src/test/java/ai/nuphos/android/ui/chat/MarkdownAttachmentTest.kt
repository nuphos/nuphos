package ai.nuphos.android.ui.chat

import ai.nuphos.android.data.TransferDownloadFile
import java.io.IOException
import java.nio.charset.CharacterCodingException
import org.junit.Assert.*
import org.junit.Test

class MarkdownAttachmentTest {
    @Test fun routing() {
        fun file(name: String, type: String? = null) = TransferDownloadFile("id", name, "ready", type)
        assertTrue(file("附件.Md").isMarkdown)
        assertFalse(file("附件.md.txt").isMarkdown)
        assertFalse(file("附件.md", "video/mp4").isMarkdown)
        assertTrue(isDocumentWebLink("https://example.invalid/a#b"))
        assertTrue(isDocumentWebLink("http://example.invalid"))
        listOf("javascript:void(0)", "file:///local", "data:text/plain,a", "relative", "https:opaque",
            "nuphos://thread/test").forEach { assertFalse(isDocumentWebLink(it)) }
    }

    @Test fun decoding() {
        val buffer = PreviewBuffer()
        assertEquals("", buffer.decode())
        buffer.write("\uFEFF測試".toByteArray())
        assertEquals("測試", buffer.decode())
        buffer.write(byteArrayOf(-1))
        assertThrows(CharacterCodingException::class.java) { buffer.decode() }
    }

    @Test fun bounded() {
        val buffer = PreviewBuffer()
        buffer.write(ByteArray(PREVIEW_LIMIT))
        assertEquals(PREVIEW_LIMIT, buffer.size())
        assertThrows(IOException::class.java) { buffer.write(byteArrayOf(1)) }
        assertTrue(buffer.exceeded)
        assertEquals(PREVIEW_LIMIT, buffer.size())
    }
}
