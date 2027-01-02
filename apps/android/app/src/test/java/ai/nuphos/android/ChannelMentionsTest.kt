package ai.nuphos.android

import ai.nuphos.android.data.ChannelMention
import ai.nuphos.android.data.ChannelMentionsApi
import ai.nuphos.android.session.ChannelMentions
import ai.nuphos.android.ui.inbox.MentionExcerpt
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

class ChannelMentionsTest {
    @Test fun listsMentionsButNotInvites() {
        val listed = ChannelMentionsApi.listed("""{"mentions":[
            {"channelId":"launch","kind":"channel","title":"Launch","messageId":"m1","at":"2026-12-28T07:00:00.000Z","invited":false,
             "sender":{"type":"user","id":"maya","name":"Maya Chen"},"text":"@Ana can you check the date?"},
            {"channelId":"design","kind":"channel","title":"Design","messageId":"invite:1","at":"2026-12-28T06:00:00.000Z","invited":true,
             "sender":{"type":"user","id":"maya","name":"Maya Chen"},"text":""},
            {"channelId":"task","kind":"agent","title":"Pricing","messageId":"m2","at":"2026-12-28T05:00:00.000Z","sender":null,"text":"@Ana look"}]}""")
        assertEquals(listOf("launch", "task"), listed.map { it.channelId })
        assertEquals(ChannelMention.Sender("Maya Chen", "user", "maya"), listed[0].sender)
        assertEquals("m1" to "2026-12-28T07:00:00.000Z", listed[0].messageId to listed[0].at)
        assertEquals(null, listed[1].sender)
    }

    @Test fun anEncryptedTeamsWordsAreNeverShownSealed() {
        val sealed = ChannelMention("launch", title = "e2e1.1.c2VhbGVk", text = "e2e1.1.c2VhbGVk")
        assertEquals("", sealed.place)
        assertEquals("", sealed.preview)
    }

    @Test fun aRowsWordsStartNearTheName() {
        fun shown(text: String, name: String? = "Ana Lee") = MentionExcerpt.of(text, name).let { it.text to it.mention?.let { at -> it.text.substring(at) } }
        assertEquals("@Ana Lee can you check?" to "@Ana Lee", shown("@Ana Lee can\n\n you check?"))
        val long = "The launch page is ready and the pricing table has the new numbers, @Ana Lee can you check them?"
        assertEquals("…the new numbers, @Ana Lee can you check them?" to "@Ana Lee", shown(long))
        assertEquals("…" + "字".repeat(20) + "@Ana Lee 看一下" to "@Ana Lee", shown("字".repeat(60) + "@Ana Lee 看一下"))
        // Twenty characters back is the second half of an emoji.
        assertEquals("…" + "😀".repeat(9) + "字@Ana Lee" to "@Ana Lee", shown("😀".repeat(30) + "字@Ana Lee"))
        assertEquals("a name that is not there leaves the message whole", long to null, shown(long, "Leo"))
        assertEquals(long to null, shown(long, null))
    }

    @Test fun anExcerptIsNoLongerThanItsRowShows() {
        val excerpt = MentionExcerpt.around("a".repeat(5_000) + "staging" + "b".repeat(5_000), 5_000..5_006)
        assertEquals("…" + "a".repeat(20) + "staging" + "b".repeat(300), excerpt.text)
        assertEquals("staging", excerpt.text.substring(excerpt.mention!!))
    }

    @Test fun aRowFindsTheViewersWholeNameInAnyCase() {
        fun found(text: String) = MentionExcerpt.of(text, "Ana").let { it.mention?.let { at -> it.text.substring(at) } }
        assertEquals(null, found("Ask @Anabel first"))
        assertEquals("@Ana", found("Ask @Anabel, then @Ana"))
        assertEquals("@ANA", found("Hi @ANA, look"))
    }

    /** A backend without the route answers 404; a failed read later keeps what was listed. */
    @Test fun aFailedReadKeepsTheList() = runBlocking {
        var answer: () -> List<ChannelMention> = { error("404") }
        val mentions = ChannelMentions { answer() }
        assertEquals(false, mentions.tried)
        mentions.refresh()
        assertEquals(true, mentions.tried)
        assertEquals(emptyList<ChannelMention>(), mentions.list)
        answer = { listOf(ChannelMention("launch")) }
        mentions.refresh()
        answer = { error("offline") }
        mentions.refresh()
        assertEquals(listOf("launch"), mentions.list.map { it.channelId })
        answer = { emptyList() }
        mentions.refresh()
        assertEquals(emptyList<ChannelMention>(), mentions.list)
    }
}
