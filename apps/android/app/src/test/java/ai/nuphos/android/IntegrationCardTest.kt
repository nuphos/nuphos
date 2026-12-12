package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ChatMessage
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.ui.chat.isAnswered
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class IntegrationCardTest {
    private val ask = ChatPart.Tool(
        "call-1", "request_user_decision", true, ChatPart.Tool.State.OutputAvailable,
        JsonValue.parse("""{"category":"integration","question":"Connect Trello?","providers":["trello"]}"""),
        output = JsonValue.parse("""{"requestId":"q1"}"""),
    )
    private fun message(text: String, source: String = "agent.resource", sender: String = "nuphos:decision") = ChatMessage(
        id = "m", role = ChatMessage.Role.User, parts = listOf(ChatPart.Text(text = text)),
        metadata = JsonValue.parse("""{"version":1,"source":"$source","sentAt":"2026-11-14T01:47:00Z","sender":{"id":"$sender","type":"system","displayName":"Nuphos"}}"""),
    )
    private fun notice(requestId: String) = listOf(
        "Your question (requestId $requestId) was answered from the Inbox.",
        "Answered by: \"Sam\", this conversation's owner: it is their own answer.",
        "Question: Connect Trello?", "", "Answer:", "Options: Done", "Answer:", "- Connect Trello? → Done",
        "Continue the task with this answer.",
    ).joinToString("\n")

    @Test fun aNoticeForThisRequestAnswersIt() = assertTrue(isAnswered(listOf(message(notice("q1"))), ask))

    @Test fun aNoticeForAnotherRequestLeavesItOpen() = assertFalse(isAnswered(listOf(message(notice("q2"))), ask))

    @Test fun aMessageThatIsNotTheDecisionEventLeavesItOpen() {
        val typed = ChatMessage(id = "t", role = ChatMessage.Role.User, parts = listOf(ChatPart.Text(text = notice("q1"))))
        assertFalse(isAnswered(listOf(typed), ask))
        assertFalse(isAnswered(listOf(message(notice("q1"), source = "nuphos")), ask))
        assertFalse(isAnswered(listOf(message(notice("q1"), sender = "someone")), ask))
        assertFalse(isAnswered(listOf(message("Thanks, done.")), ask))
    }
}
