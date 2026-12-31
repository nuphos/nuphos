package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.ConversationLink
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.LinkLead
import ai.nuphos.android.ui.components.isMention
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import java.time.Instant
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.MarkdownTokenTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.getTextInNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMFlavourDescriptor
import org.intellij.markdown.flavours.gfm.GFMTokenTypes
import org.intellij.markdown.parser.MarkdownParser

/** A post's closing link to another conversation, lifted out of its words; [label] is the markdown text it had. */
data class LiftedLink(val link: ConversationLink, val label: String?)

/** What a lifted link's row says under its title. */
sealed interface LinkStatus {
    /** Not in the viewer's lists yet: the row shows its title alone. */
    data object Unknown : LinkStatus
    /** In a team the viewer isn't in: the row says so with a lock instead of opening nothing. */
    data object Locked : LinkStatus
    data object Waiting : LinkStatus
    data class Running(val startedAt: Instant?) : LinkStatus
    data class Idle(val since: Instant) : LinkStatus
}

/**
 * The words of a post and the conversations it closes with: links that each stand on a line of their own,
 * bare or as a list item, become rows under the words. A link inside a sentence stays there, with a mark before it.
 */
object PostLinks {
    private val flavour = GFMFlavourDescriptor()
    private val token = Regex("""\[((?:\\.|[^\]\\])*)]\(<?(https?://[^\s)>]+)>?\)|<(https?://[^\s>]+)>|(https?://[^\s<>()\[\]]+)""")
    private val bullet = Regex("""^(?:[-*•+]|\d+[.)])[ \t]+""")

    fun lift(text: String): Pair<String, List<LiftedLink>> {
        val lines = text.trimEnd().lines()
        val prose = proseLines(text.trimEnd())
        val lifted = ArrayList<LiftedLink>()
        var keep = lines.size
        while (keep > 0) {
            val line = lines[keep - 1].trim().replace(bullet, "")
            if (line.isEmpty() && lifted.isNotEmpty()) { keep--; continue }
            if (keep - 1 !in prose) break
            val match = token.matchEntire(line) ?: break
            val link = ConversationLink.parse(match.groupValues[2].ifEmpty { match.groupValues[3] }.ifEmpty { match.groupValues[4] }) ?: break
            val label = plain(match.groupValues[1]).replace(Regex("""\\(.)"""), "$1").trim().takeIf { match.groupValues[2].isNotEmpty() && it.isNotEmpty() }
            lifted.add(0, LiftedLink(link, label))
            keep--
        }
        if (lifted.isEmpty()) return text to emptyList()
        return lines.take(keep).joinToString("\n").trimEnd() to lifted.distinctBy { it.link }
    }

    /** Whether [text] links a conversation of this site at all, bare or in Markdown. */
    fun linksAny(text: String): Boolean = text.contains(site)

    private val site = Regex(Regex.escape(ai.nuphos.android.data.NuphosWeb.SITE_URL) + "/teams/[a-fA-F0-9]{24}/agent/")

    /** The lines of top-level paragraphs and list items: a link in code, a quote or a table stays in place. */
    private fun proseLines(text: String): Set<Int> {
        val lines = mutableSetOf<Int>()
        fun line(offset: Int) = text.substring(0, offset).count { it == '\n' }
        fun walk(node: ASTNode) {
            when (node.type) {
                MarkdownElementTypes.PARAGRAPH -> lines.addAll(line(node.startOffset)..line(maxOf(node.startOffset, node.endOffset - 1)))
                MarkdownElementTypes.MARKDOWN_FILE, MarkdownElementTypes.UNORDERED_LIST, MarkdownElementTypes.ORDERED_LIST,
                MarkdownElementTypes.LIST_ITEM -> node.children.forEach(::walk)
            }
        }
        walk(MarkdownParser(flavour).buildMarkdownTreeFromString(text))
        return lines
    }

    /** A link's words without their emphasis, code or strikethrough marks, as the card shows them. */
    private fun plain(markdown: String): String = buildString {
        fun walk(node: ASTNode) {
            if (node.children.isNotEmpty()) return node.children.forEach(::walk)
            val markup = when (node.type) {
                MarkdownTokenTypes.EMPH -> node.parent?.type == MarkdownElementTypes.EMPH || node.parent?.type == MarkdownElementTypes.STRONG
                MarkdownTokenTypes.BACKTICK -> node.parent?.type == MarkdownElementTypes.CODE_SPAN
                GFMTokenTypes.TILDE -> node.parent?.type == GFMElementTypes.STRIKETHROUGH
                else -> false
            }
            if (!markup) append(node.getTextInNode(markdown))
        }
        walk(MarkdownParser(flavour).buildMarkdownTreeFromString(markdown))
    }

    /** What the viewer knows of a linked conversation; [teams] is empty until the team list loads. */
    fun status(link: ConversationLink, row: AgentConversation?, state: AgentStore.TaskState?, teams: Set<String>): LinkStatus = when {
        teams.isNotEmpty() && link.teamId !in teams -> LinkStatus.Locked
        row == null || state == null -> LinkStatus.Unknown
        state == AgentStore.TaskState.Waiting -> LinkStatus.Waiting
        state == AgentStore.TaskState.Running -> LinkStatus.Running(
            row.activeRun?.get("startedAt")?.stringValue?.let { runCatching { Instant.parse(it) }.getOrNull() })
        else -> LinkStatus.Idle(row.lastActiveAt)
    }
}

/** What the viewer knows of a linked conversation, and its row when the viewer has one. */
@Composable
private fun rememberLinkStatus(link: ConversationLink): Pair<AgentConversation?, LinkStatus> {
    val store = LocalAgentStore.current
    val row = store.botRow(link.conversationId)
    val teams = store.teams.mapTo(mutableSetOf()) { it.id }
    return row to PostLinks.status(link, row, row?.let(store::taskState), teams)
}

/** The mark before a conversation link: a Task, coloured by what it is doing, or a lock; a running one breathes. */
@Composable
internal fun ConversationLinkMark(link: ConversationLink, modifier: Modifier = Modifier) {
    val status = rememberLinkStatus(link).second
    val tint = when (status) {
        LinkStatus.Waiting -> IosColor.attention
        is LinkStatus.Running -> IosColor.success
        else -> LocalMuted.current
    }
    val breath = if (status is LinkStatus.Running) rememberInfiniteTransition(label = "link-mark").animateFloat(
        initialValue = 1f, targetValue = 0.25f,
        animationSpec = infiniteRepeatable(tween(LINK_BREATH_MS / 2, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "link-mark-alpha",
    ) else null
    val icon = if (status == LinkStatus.Locked) R.drawable.bot_access_lock else R.drawable.bot_task
    Icon(painterResource(icon), linkStatusText(status), modifier.graphicsLayer { alpha = breath?.value ?: 1f }
        .testTag("conversation-link-mark:${link.conversationId}"), tint = tint)
}

/** A linked conversation that stands on its own line, as a card under a post's words: its agent, title and state. */
@Composable
internal fun ConversationLinkRow(lifted: LiftedLink, onLink: (String) -> Unit) {
    val id = lifted.link.conversationId
    val (row, status) = rememberLinkStatus(lifted.link)
    val title = lifted.label ?: row?.displayTitle ?: stringResource(R.string.chat_agent_fallback_title)
    val muted = LocalMuted.current
    val open = status != LinkStatus.Locked
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier.widthIn(min = 240.dp).fillMaxWidth().heightIn(min = 48.dp).clip(shape)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape)
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
            // A locked card opens too: the link's own check reads the viewer's teams again and says why not.
            .clickable(role = Role.Button) { onLink(lifted.link.url) }
            .padding(12.dp).testTag("conversation-link-row:$id"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        AgentAvatar(id, row?.agentRuntime, 28.dp, showBadge = false)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = IosText.subheadline.copy(fontWeight = FontWeight.Medium), color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1, overflow = TextOverflow.Ellipsis)
            linkStatusText(status)?.let {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (open) ConversationLinkMark(lifted.link, Modifier.size(12.dp))
                    Text(it, style = IosText.caption, color = muted, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("conversation-link-status"))
                }
            }
        }
        if (open) Icon(painterResource(R.drawable.chat_lucide_chevron_right), null, Modifier.size(14.dp), tint = muted)
        else Icon(painterResource(R.drawable.bot_access_lock), null, Modifier.size(14.dp).testTag("conversation-link-lock"), tint = muted)
    }
}

/** A conversation link's mark in a post's words, as [MarkdownText] places it before the link. */
// A Bot named by mention already reads as its name, so it takes no mark.
internal val ConversationLinkLead = LinkLead(marks = { url, label -> ConversationLink.parse(url) != null && !isMention(url, label) }) { url ->
    ConversationLink.parse(url)?.let { link ->
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.CenterStart) { ConversationLinkMark(link, Modifier.fillMaxSize(0.82f)) }
    }
}

/** How long a running conversation's mark takes to fade and come back, as a typing dot does. */
private const val LINK_BREATH_MS = 1_200

@Composable
private fun linkStatusText(status: LinkStatus): String? = when (status) {
    LinkStatus.Unknown -> null
    LinkStatus.Locked -> stringResource(R.string.chats_link_no_access)
    LinkStatus.Waiting -> stringResource(R.string.chat_summary_needs_input)
    is LinkStatus.Running -> {
        val start = status.startedAt
        val now by produceState(Instant.now(), start) { while (start != null) { delay(1_000); value = Instant.now() } }
        if (start == null) stringResource(R.string.chat_summary_running)
        else stringResource(R.string.chats_link_running_for,
            ChatRow.formatWorkDuration(java.time.Duration.between(start, now).seconds.toInt().coerceAtLeast(0)))
    }
    is LinkStatus.Idle -> stringResource(R.string.chat_summary_idle_since, HistoryTime.format(status.since))
}
