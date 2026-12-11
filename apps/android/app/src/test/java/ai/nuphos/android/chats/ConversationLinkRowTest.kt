package ai.nuphos.android.chats

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.session.AgentStore.TaskState
import ai.nuphos.android.session.ConversationLink
import ai.nuphos.android.ui.chats.LiftedLink
import ai.nuphos.android.ui.chats.LinkStatus
import ai.nuphos.android.ui.chats.PostLinks
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.Instant

/** Links to other conversations on a post's closing lines  become cards under its words. */
class ConversationLinkRowTest {
    private val team = "507f1f77bcf86cd799439011"
    private fun url(id: String, teamId: String = team) = ConversationLink(teamId, id).url
    private fun lifted(id: String, label: String?) = LiftedLink(ConversationLink(team, id), label)

    @Test fun aLinkOnTheLastLineLeavesItsWords() {
        val text = "I asked a second agent to read the diff before I merge.\n[Link check review](${url("task-a")})"
        assertEquals("I asked a second agent to read the diff before I merge." to listOf(lifted("task-a", "Link check review")),
            PostLinks.lift(text))
    }

    @Test fun linksOnTheirOwnLinesAndInAListAllLeave() {
        val text = "Both reviewers have started\n- [Accuracy review](${url("task-a")})\n\n2. <${url("task-b")}>\n"
        assertEquals("Both reviewers have started" to listOf(lifted("task-a", "Accuracy review"), lifted("task-b", null)),
            PostLinks.lift(text))
        assertEquals("" to listOf(lifted("task-a", null)), PostLinks.lift(url("task-a")))
    }

    @Test fun aLinkThatSharesItsLineStaysInIt() {
        listOf(
            "Read [the review](${url("task-a")}) before merging.",
            "I asked a second agent to read the diff. [Link check review](${url("task-a")})",
            "Both reviews: [Opus review](${url("task-a")}), [Style review](${url("task-b")})",
            "- [Opus review](${url("task-a")}) is done",
        ).forEach { assertEquals(it, it to emptyList<LiftedLink>(), PostLinks.lift(it)) }
    }

    @Test fun onlyTheClosingLinesOfConversationLinksLeave() {
        val text = "Read the review\n[site](https://example.com/docs)"
        assertEquals(text to emptyList<LiftedLink>(), PostLinks.lift(text))
        val after = "- [Opus review](${url("task-a")})\nI will merge after both."
        assertEquals(after to emptyList<LiftedLink>(), PostLinks.lift(after))
        val repeated = "Done.\n- [One](${url("task-a")})\n- [Again](${url("task-a")})"
        assertEquals("Done." to listOf(lifted("task-a", "One")), PostLinks.lift(repeated))
        assertEquals("Done." to listOf(lifted("task-a", "A [draft]")), PostLinks.lift("Done.\n[A \\[draft\\]](${url("task-a")})"))
    }

    @Test fun statusFollowsWhatTheViewerKnows() {
        val link = ConversationLink(team, "task-a")
        val started = Instant.parse("2026-12-11T09:00:00Z")
        val running = AgentConversation("task-a", activeRun = JsonValue.Obj(mapOf("startedAt" to JsonValue.Str(started.toString()))))
        assertEquals(LinkStatus.Unknown, PostLinks.status(link, null, null, setOf(team)))
        assertEquals(LinkStatus.Unknown, PostLinks.status(link, null, null, emptySet()))
        assertEquals(LinkStatus.Locked, PostLinks.status(ConversationLink("0".repeat(24), "x"), null, null, setOf(team)))
        assertEquals(LinkStatus.Waiting, PostLinks.status(link, running, TaskState.Waiting, setOf(team)))
        assertEquals(LinkStatus.Running(started), PostLinks.status(link, running, TaskState.Running, setOf(team)))
        assertEquals(LinkStatus.Running(null), PostLinks.status(link, AgentConversation("task-a"), TaskState.Running, setOf(team)))
        assertEquals(LinkStatus.Idle(started), PostLinks.status(link, AgentConversation("task-a", lastActiveAt = started), TaskState.Idle, setOf(team)))
    }
}
