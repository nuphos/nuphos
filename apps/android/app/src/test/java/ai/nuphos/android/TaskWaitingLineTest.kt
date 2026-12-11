package ai.nuphos.android

import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.ui.chat.questionLine
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A waiting Task's row says what it is waiting on: the first line of its oldest open question. */
class TaskWaitingLineTest {
    private fun task(vararg asked: InputRequest, onboarding: String? = null) =
        AgentConversation("t", inputRequests = asked.toList(), botOnboarding = onboarding)

    @Test fun theRowNamesTheOldestQuestionByItsFirstLine() {
        val waiting = task(InputRequest("q1", "approval", "\n  Ship 0.26 on Friday?  \nThe notes are ready.", null),
            InputRequest("q2", null, "Which channel?", null))
        assertEquals("q1", waiting.waitingOn?.id)
        assertEquals("Ship 0.26 on Friday?", questionLine(waiting.waitingOn!!.question))
    }

    @Test fun aQuestionWithNoWordsLeavesTheRowToSayItNeedsInput() {
        assertNull(questionLine(""))
        assertNull(questionLine(" \n\t\n"))
    }

    @Test fun aBotsSetupPreferenceIsNotWhatItWaitsOnWhileItIsSetUp() {
        val preference = InputRequest("p", "preference", "What should I call you?", null)
        val approval = InputRequest("a", "approval", "Deploy to staging?", null)
        assertEquals("a", task(preference, approval, onboarding = "active").waitingOn?.id)
        assertFalse(task(preference, onboarding = "pending").isWaiting)
        assertEquals("p", task(preference, approval).waitingOn?.id)
        assertTrue(task(preference).isWaiting)
    }
}
