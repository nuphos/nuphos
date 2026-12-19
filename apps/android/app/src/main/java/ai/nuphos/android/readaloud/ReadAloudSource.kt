package ai.nuphos.android.readaloud

import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart

/** Where a reply's words come from, before [ReadAloudText] makes them speakable. */
object ReadAloudSource {
    /** Every text part of a Task's agent message, as iOS reads the whole reply rather than the part pressed. */
    fun reply(messages: List<ChatMessage>, messageId: String): String =
        messages.lastOrNull { it.id == messageId }?.parts.orEmpty()
            .filterIsInstance<ChatPart.Text>().joinToString("\n\n") { it.text }
}
