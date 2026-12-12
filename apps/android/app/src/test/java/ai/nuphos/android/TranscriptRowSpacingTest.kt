package ai.nuphos.android

import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.model.AnsweredQuestion
import ai.nuphos.android.model.ChatPart
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.ui.chat.transcriptRowSpacing
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant

/** The space under each kind of row is the one iOS `rowSpacing` gives it (ConversationView.swift). */
class TranscriptRowSpacingTest {
    private val tool = ChatRow.Tool("tool", "m", ChatPart.Tool(toolCallId = "t", toolName = "terminal", isDynamic = false, state = ChatPart.Tool.State.OutputAvailable), canDecide = false)
    private val user = ChatRow.User("user", "m", "Why did the build fail?", emptyList())

    @Test fun anAnswerClosesATurnWithTheMostRoom() {
        assertEquals(28.dp, transcriptRowSpacing(ChatRow.AssistantText("text", "m", "It failed at the lint step.", streaming = false)))
    }

    @Test fun aMessageSomeoneSentSitsTwentyTwoAboveWhatFollows() {
        assertEquals(22.dp, transcriptRowSpacing(user))
        assertEquals(22.dp, transcriptRowSpacing(ChatRow.Failed("Restart the pods", "The runtime could not take this message.")))
    }

    @Test fun workRowsAndTheTimeDividerSitFourteenApart() {
        val rows = listOf(
            ChatRow.Timestamp("time", Instant.EPOCH),
            ChatRow.Reasoning("reasoning", ChatPart.Reasoning(text = "Checking the logs")),
            tool,
            ChatRow.ToolRun("run", listOf(tool), live = false),
            ChatRow.Work("work", listOf(tool), duration = 4.0),
            ChatRow.Memory("memory", created = 1, updated = 0),
            ChatRow.MemoryRecall("recall", emptyList(), fetched = 0),
            ChatRow.Downloads("downloads", TransferDownloadGroup("g", "2030-01-01T00:00:00Z", emptyList())),
        )
        rows.forEach { assertEquals(it.id, 14.dp, transcriptRowSpacing(it)) }
    }

    @Test fun statusRowsSitEighteenApart() {
        val rows = listOf(ChatRow.Activity("Thinking"), ChatRow.Hint("hint", "Stopped", isError = false), ChatRow.Event("event", user))
        rows.forEach { assertEquals(it.id, 18.dp, transcriptRowSpacing(it)) }
    }

    @Test fun anAnsweredQuestionSitsCloseToWhatFollows() {
        assertEquals(6.dp, transcriptRowSpacing(ChatRow.Answered("answered", AnsweredQuestion("Preview User", "Deploy now?", "Yes"))))
    }

    @Test fun aMessagesEmojiSitSixUnderItAndTakeTheMessagesSpaceBelow() {
        val answer = ChatRow.AssistantText("text", "a1", "It failed at the lint step.", streaming = false)
        val answerEmoji = ChatRow.Reactions("reactions.a1", "a1", emptyList(), mine = false)
        val question = ChatRow.User("user", "q1", "Why did the build fail?", emptyList())
        val questionEmoji = ChatRow.Reactions("reactions.q1", "q1", emptyList(), mine = true)
        assertEquals(6.dp, transcriptRowSpacing(answer, answerEmoji))
        assertEquals(28.dp, transcriptRowSpacing(answerEmoji, question))
        assertEquals(6.dp, transcriptRowSpacing(question, questionEmoji))
        assertEquals(22.dp, transcriptRowSpacing(questionEmoji, answer))
    }

    @Test fun anotherMessagesEmojiDoNotPullARowCloser() {
        val answer = ChatRow.AssistantText("text", "a1", "It failed at the lint step.", streaming = false)
        assertEquals(28.dp, transcriptRowSpacing(answer, ChatRow.Reactions("reactions.q1", "q1", emptyList(), mine = true)))
        assertEquals(22.dp, transcriptRowSpacing(user, ChatRow.Reactions("reactions.a1", "a1", emptyList(), mine = false)))
    }

    @Test fun theEndMarkerAddsNothingUnderTheLastRow() {
        assertEquals(0.dp, transcriptRowSpacing(ChatRow.Bottom))
    }
}
