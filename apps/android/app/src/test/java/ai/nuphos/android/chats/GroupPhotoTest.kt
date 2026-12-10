package ai.nuphos.android.chats

import ai.nuphos.android.data.Http
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.AgentConversationDetail
import ai.nuphos.android.model.groupPhotoBytes
import kotlinx.serialization.decodeFromString
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A group chat's own photo, as the backend sends it since #5991: base64 WebP on the row and the detail. */
class GroupPhotoTest {
    /** A 2×2 lossless WebP, the shape the backend's 96px render takes. */
    private val webp = "UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQooJ3r/+BiOh/AAA="

    @Test fun theRowAndTheOpenChatCarryThePhoto() {
        val row = Http.json.decodeFromString<AgentConversation>("""{"sessionId":"c1","title":"Launch plan","kind":"channel","groupPhoto":"$webp"}""")
        assertEquals(webp, row.groupPhoto)
        assertNull(Http.json.decodeFromString<AgentConversation>("""{"sessionId":"c1","title":"Launch plan"}""").groupPhoto)
        val detail = Http.json.decodeFromString<AgentConversationDetail>("""{"title":"Launch plan","messages":[],"groupPhoto":"$webp"}""")
        assertEquals(webp, detail.groupPhoto)
        assertNull(Http.json.decodeFromString<AgentConversationDetail>("""{"title":"Launch plan","messages":[]}""").groupPhoto)
    }

    /** Only plain base64 decodes, as Desktop takes it: no data URI, nothing past 64,000 characters. */
    @Test fun onlyPlainBase64Decodes() {
        assertArrayEquals(java.util.Base64.getDecoder().decode(webp), groupPhotoBytes(webp))
        for (bad in listOf(null, "", "data:image/webp;base64,$webp", "not base64!", "A".repeat(64_001), "AAAAA")) {
            assertNull("\"${bad?.take(24)}\" decoded", groupPhotoBytes(bad))
        }
    }
}
