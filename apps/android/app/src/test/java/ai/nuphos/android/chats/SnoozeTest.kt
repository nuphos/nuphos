package ai.nuphos.android.chats

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ComputerDesktop
import ai.nuphos.android.model.InputRequest
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.session.ConversationNesting
import ai.nuphos.android.session.OpenQuestions
import ai.nuphos.android.session.SnoozePreset
import ai.nuphos.android.session.snoozeTimes
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

class SnoozeTest {
    private val zone = ZoneId.of("Asia/Taipei")
    private fun at(day: Int, hour: Int, minute: Int = 0) = ZonedDateTime.of(2026, 11, day, hour, minute, 0, 0, zone)
    private fun times(now: ZonedDateTime) = snoozeTimes(now).map { it.second }

    @Test fun offersAnHourTomorrowAtNineAndNextMondayAtNineInLocalTime() {
        // Tuesday 17 November 2026, 15:30.
        val now = at(17, 15, 30)
        assertEquals(listOf(SnoozePreset.Hour, SnoozePreset.Tomorrow, SnoozePreset.NextMonday), snoozeTimes(now).map { it.first })
        assertEquals(listOf(at(17, 16, 30), at(18, 9), at(23, 9)).map { it.toInstant() }, times(now))
    }

    @Test fun onAMondayNextMondayIsAWeekAway() {
        assertEquals(at(23, 9).toInstant(), times(at(16, 10))[2])
    }

    @Test fun onASundayTomorrowIsNextMondayOfferedOnce() {
        assertEquals(listOf(at(22, 21), at(23, 9)).map { it.toInstant() }, times(at(22, 20)))
    }

    private fun row(vararg asks: Pair<String, String?>) = AgentConversation(sessionId = "s", title = "Ops", isOwner = true,
        inputRequests = asks.mapIndexed { index, (id, until) ->
            InputRequest(id, "approval", "Ship $id?", listOf("Yes"), "2026-11-17T0$index:00:00Z", snoozedUntil = until)
        })

    private class Source(var rows: List<AgentConversation>) : OpenQuestions.Source {
        val dismissed = mutableListOf<Pair<String, String?>>()
        val snoozed = mutableListOf<Pair<String, String?>>()
        override suspend fun pending() = rows
        override suspend fun dismiss(sessionId: String, requestId: String, reason: String?) { dismissed += requestId to reason }
        override suspend fun snooze(sessionId: String, requestId: String, until: Instant?) { snoozed += requestId to until?.toString() }
    }

    @Test fun aQuestionSnoozedUntilALaterTimeLeavesTheInboxAndComesBackOnceItPasses() = runTest {
        var now = Instant.parse("2026-11-17T08:00:00Z")
        val source = Source(listOf(row("a" to null, "b" to "2026-11-17T09:00:00Z", "c" to "2026-11-17T07:00:00Z")))
        val inbox = OpenQuestions(source) { now }
        inbox.refresh()
        assertEquals(listOf("a", "c"), inbox.waiting.map { it.request.id })
        assertEquals(listOf("b"), inbox.snoozed.map { it.request.id })
        // A Bot's chat still shows it, and answers it there.
        assertEquals(listOf("a", "b", "c"), inbox.list.map { it.request.id })
        now = Instant.parse("2026-11-17T09:00:01Z")
        inbox.refresh()
        assertEquals(listOf("a", "b", "c"), inbox.waiting.map { it.request.id })
        assertTrue(inbox.snoozed.isEmpty())
    }

    private fun screenAsk(task: String, hour: Int, device: String = "mac", display: Int = 1, owner: Boolean = true) =
        AgentConversation(sessionId = task, title = task, isOwner = owner, inputRequests = listOf(InputRequest("q-$task", "computer",
            "Sign in to $task", askedAt = "2026-11-17T0$hour:00:00Z",
            desktop = ComputerDesktop(device, display, "Screen of $task"))))
    private fun List<BotQuestion>.ids() = map { it.request.id }

    @Test fun theInboxListsTheOldestCardOfAComputerScreenAndNoOtherTakesItsPlace() = runTest {
        val source = Source(listOf(screenAsk("calendar", 2), screenAsk("mail", 1), screenAsk("display", 3, display = 2),
            screenAsk("device", 4, device = "box"), row("a" to null, "b" to null)))
        val inbox = OpenQuestions(source) { Instant.parse("2026-11-17T08:00:00Z") }
        inbox.refresh()
        assertEquals(listOf("a", "b", "q-mail", "q-display", "q-device").sorted(), inbox.waiting.ids().sorted())
        assertTrue(inbox.snoozed.isEmpty())
        // Snoozed, the card holds its screen's place in Snoozed only.
        inbox.snooze(inbox.waiting.first { it.sessionId == "mail" }, Instant.parse("2026-11-18T01:00:00Z"), this)
        assertEquals(listOf("a", "b", "q-display", "q-device"), inbox.waiting.ids())
        assertEquals(listOf("q-mail"), inbox.snoozed.ids())
        inbox.snooze(inbox.snoozed.single(), null, this)
        // Answered here, before the next listing: the newer card stays out.
        inbox.answer(inbox.waiting.first { it.sessionId == "mail" }, "Done.", this, inInbox = true)
        assertEquals(listOf("a", "b", "q-display", "q-device"), inbox.waiting.ids())
        assertTrue(inbox.snoozed.isEmpty())
    }

    @Test fun aTeammatesOlderCardHidesNoneOfTheViewers() = runTest {
        val inbox = OpenQuestions(Source(listOf(screenAsk("theirs", 1, owner = false), screenAsk("calendar", 2), screenAsk("mail", 3))))
        inbox.refresh()
        assertEquals(listOf("q-calendar"), inbox.waiting.ids())
    }

    @Test fun aChatKeepsItsOwnCardForASharedScreen() = runTest {
        val inbox = OpenQuestions(Source(listOf(screenAsk("mail", 1), screenAsk("calendar", 2))))
        inbox.refresh()
        assertEquals(listOf("q-mail"), inbox.waiting.ids())
        assertEquals(listOf("q-mail", "q-calendar"), inbox.list.ids())
    }

    @Test fun snoozingAndUnsnoozingMoveTheQuestionAtOnceAndTellTheServer() = runTest {
        val now = Instant.parse("2026-11-17T08:00:00Z")
        val source = Source(listOf(row("a" to null)))
        val inbox = OpenQuestions(source) { now }
        inbox.refresh()
        val question = inbox.waiting.single()
        inbox.snooze(question, Instant.parse("2026-11-18T01:00:00Z"), this)
        assertTrue(inbox.waiting.isEmpty())
        assertEquals(listOf("a"), inbox.snoozed.map { it.request.id })
        testScheduler.advanceUntilIdle()
        inbox.snooze(inbox.snoozed.single(), null, this)
        assertEquals(listOf("a"), inbox.waiting.map { it.request.id })
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("a" to "2026-11-18T01:00:00Z", "a" to null), source.snoozed)
    }

    @Test fun anInboxDismissalLeavesAndTellsTheAgentWhyAtOnce() = runTest {
        val source = Source(listOf(row("a" to null, "b" to null)))
        val inbox = OpenQuestions(source)
        inbox.refresh()
        inbox.dismiss(inbox.waiting.first(), " Already shipped ", this)
        assertEquals(listOf("b"), inbox.waiting.map { it.request.id })
        testScheduler.runCurrent()
        assertEquals(listOf("a" to "Already shipped"), source.dismissed)
    }

    @Test fun aDismissalsReasonIsTrimmedAndKeptWithinWhatTheServerTakes() {
        assertEquals("Use the token in CI", ai.nuphos.android.session.dismissReason("  Use the token in CI \n"))
        assertNull(ai.nuphos.android.session.dismissReason(" \n "))
        assertNull(ai.nuphos.android.session.dismissReason(null))
        assertEquals(1_000, ai.nuphos.android.session.dismissReason("a".repeat(1_200))?.length)
    }

    @Test fun aChatDismissalIsSentAtOnceWithoutAReason() = runTest {
        val source = Source(listOf(row("a" to null)))
        val inbox = OpenQuestions(source)
        inbox.refresh()
        inbox.dismiss(inbox.list.single(), null, this)
        testScheduler.runCurrent()
        assertEquals(listOf("a" to null), source.dismissed)
        assertTrue(inbox.list.isEmpty())
    }

    @Test fun theWireBodies() {
        assertEquals(JsonValue.obj("resolution" to JsonValue.Str("dismissed"), "reason" to JsonValue.Str("No longer needed")),
            ai.nuphos.android.data.AgentChatApi.dismissBody("No longer needed"))
        assertEquals(JsonValue.obj("resolution" to JsonValue.Str("dismissed")), ai.nuphos.android.data.AgentChatApi.dismissBody(null))
        assertEquals(JsonValue.obj("until" to JsonValue.Str("2026-11-18T01:00:00Z")),
            ai.nuphos.android.data.AgentChatApi.snoozeBody(Instant.parse("2026-11-18T01:00:00Z")))
        assertEquals(JsonValue.obj("until" to JsonValue.Null), ai.nuphos.android.data.AgentChatApi.snoozeBody(null))
    }

    @Test fun aSnoozedQuestionWaitsOnNobodyUntilItsTime() {
        val now = Instant.parse("2026-11-17T08:00:00Z")
        assertTrue(row("a" to null).waiting(now))
        assertFalse(row("a" to "2026-11-17T09:00:00Z").waiting(now))
        assertTrue(row("a" to "2026-11-17T07:00:00Z").waiting(now))
        // Back at its time, as the Inbox: snoozed only while the time is still to come.
        assertTrue(row("a" to "2026-11-17T08:00:00Z").waiting(now))
        assertTrue(row("a" to "2026-11-17T09:00:00Z", "b" to null).waiting(now))
    }

    @Test fun aWaitingTasksRowNamesItsOldestQuestionThatIsNotSnoozed() {
        val now = Instant.parse("2026-11-17T08:00:00Z")
        assertEquals("b", row("a" to "2026-11-17T09:00:00Z", "b" to null).waitingOn(now)?.id)
        assertEquals("a", row("a" to "2026-11-17T07:00:00Z", "b" to null).waitingOn(now)?.id)
        assertNull(row("a" to "2026-11-17T09:00:00Z").waitingOn(now))
    }

    @Test fun aTaskWhoseOnlyQuestionIsSnoozedRanksByItsActivityOnTasksAndInItsParentsStatus() {
        fun task(id: String, seconds: Long, until: String?, parent: String? = null) = row(id to until)
            .copy(sessionId = id, teamId = "team", parentSessionId = parent, lastActiveAt = Instant.ofEpochSecond(seconds))
        val snoozed = task("snoozed", 30, "2999-01-01T00:00:00Z")
        val open = task("open", 10, null)
        val expired = task("expired", 5, "2000-01-01T00:00:00Z")
        val newest = task("newest", 40, null).copy(inputRequests = null)
        val tree = ConversationNesting.nest(listOf(snoozed, open, expired, newest), attention = { it.isWaiting }).rows
        assertEquals(listOf("open", "expired", "newest", "snoozed"), tree.map { it.conversation.sessionId })

        val parent = task("parent", 1, null).copy(inputRequests = null)
        val folded = ConversationNesting.nest(listOf(parent, task("child", 2, "2999-01-01T00:00:00Z", "parent")), folded = setOf("parent")).rows.single()
        assertNull(ConversationNesting.status(folded) { null })
    }

    @Test fun anUnreadTaskWhoseOnlyQuestionIsSnoozedCountsOnTheTasksBadge() {
        val unread = row("a" to "2999-01-01T00:00:00Z").copy(teamId = "team")
            .copy(unread = JsonValue.Bool(true), activitySeq = JsonValue.Number(2.0), readSeq = JsonValue.Number(1.0))
        assertEquals(1, ConversationNesting.unreadTaskCount(listOf(unread), emptyList(), "team"))
        assertEquals(0, ConversationNesting.unreadTaskCount(listOf(unread.copy(inputRequests = unread.inputRequests!!.map { it.copy(snoozedUntil = null) })), emptyList(), "team"))
    }
}
