package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.model.ReplyFiles
import ai.nuphos.android.model.TransferUpload
import ai.nuphos.android.session.BotQuestion
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowOutward
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant

/**
 * The top of a question card in a Bot's chat or a Task (#2879), as Desktop #3473 and iOS #3489 draw it: who
 * asked, when it was another Bot or Task, and how long ago; the question as the heading; its body cut at
 * four lines behind a full-width Show more. The options under it are the card's usual row of pills.
 */
@Composable
internal fun ChatQuestionHead(question: BotQuestion, showsFrom: Boolean, onOpen: () -> Unit, onLink: ((String) -> Unit)?) {
    Column {
        if (showsFrom) QuestionSourceRow(question, onOpen)
        Text(question.request.question, Modifier.semantics { heading() }.testTag("bot-question-heading"),
            style = MaterialTheme.typography.titleMedium.copy(fontSize = 17.sp, lineHeight = 22.sp), fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface)
        question.ownBody?.let { Spacer(Modifier.height(4.dp)); QuestionBody(question.id, it, onLink) }
        QuestionFiles(question, Modifier.padding(top = 12.dp))
    }
}

/**
 * The Bot or Task that asked, as iOS's `QuestionSource` (prominent): its 16dp face, its name (which opens
 * it) and ↗ in the heading colour, then "· 15 days" muted, all at 13sp.
 */
@Composable
internal fun QuestionSourceRow(question: BotQuestion, onOpen: () -> Unit, prominent: Boolean = true) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val heading = MaterialTheme.colorScheme.onSurface
    Row(Modifier.padding(bottom = if (prominent) 6.dp else 0.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.weight(1f, fill = false).clickable(onClick = onOpen).testTag("bot-question-from"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            AgentAvatar(question.sessionId, question.runtime, 16.dp, showBadge = false)
            // On a phone's Inbox detail the name is muted like the time, since the bar's arrow opens it too (iOS `prominent`).
            Text(question.title, style = IosText.footnote, fontWeight = if (prominent) FontWeight.Medium else FontWeight.Normal,
                color = if (prominent) heading else muted,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
            if (prominent) Icon(Icons.Outlined.ArrowOutward, null, Modifier.size(11.dp), tint = heading)
        }
        question.request.askedAt?.let { runCatching { Instant.parse(it) }.getOrNull() }?.let {
            Text("· " + HistoryTime.format(it), Modifier.testTag("bot-question-age"), style = IosText.footnote,
                color = muted, maxLines = 1)
        }
    }
}

/** Up to four lines, the last fading out, then a full-width Show more; a tap on the cut body opens it too. */
@Composable
internal fun QuestionBody(id: String, text: String, onLink: ((String) -> Unit)?) {
    val long = isLongBody(text)
    var expanded by rememberSaveable(id) { mutableStateOf(false) }
    val cut = long && !expanded
    val card = questionCardColor()
    // In the secondary text color, as on iOS, so the question stands out above it.
    val dense = if (LocalDenseQuestions.current) MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurfaceVariant) else null
    Box { MaterialTheme(colorScheme = MaterialTheme.colorScheme.copy(onSurface = MaterialTheme.colorScheme.onSurfaceVariant)) {
        QuestionMarkdown(text, (if (cut) Modifier.heightIn(max = 84.dp).clipToBounds().clickable { expanded = true } else Modifier)
            .testTag("bot-question-body"), onLink = onLink, compact = true, bodyStyle = dense) }
        if (cut) Box(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(30.dp)
            .background(Brush.verticalGradient(listOf(card.copy(alpha = 0f), card))))
    }
    if (long) Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).clickable { expanded = !expanded }.testTag("bot-question-more"),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(if (expanded) R.string.chats_show_less else R.string.chats_show_more),
            style = MaterialTheme.typography.bodyLarge.copy(fontSize = 15.sp), fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface)
        Spacer(Modifier.width(6.dp))
        Icon(if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurface)
    }
}

/** The Inbox page's body: all of it, 15 in the body colour with 18 above, as iOS sets it; no "Show more". */
@Composable
internal fun QuestionBodyFull(text: String, onLink: (String) -> Unit, modifier: Modifier = Modifier) {
    Box(modifier) { QuestionMarkdown(text, Modifier.testTag("bot-question-body"), onLink = onLink, bodyStyle = IosText.subheadline.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)) }
}

/**
 * A question's body: its Markdown, and each file it cites (`![…](https://nuphos.ai/_reply-images/<groupId>)`) as that
 * group's card, read with the viewer's access as a reply's are. Coil cannot load the citation itself.
 */
@Composable
private fun QuestionMarkdown(text: String, modifier: Modifier, onLink: ((String) -> Unit)? = null, compact: Boolean = false, bodyStyle: TextStyle? = null) {
    val segments = remember(text) { ReplyFiles.segments(text) }
    val only = segments.singleOrNull() as? ReplyFiles.Segment.Text
    if (only != null) return MarkdownText(only.text, modifier, onLink = onLink, compact = compact, bodyStyle = bodyStyle)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        segments.forEach { segment ->
            when (segment) {
                is ReplyFiles.Segment.Text -> MarkdownText(segment.text, onLink = onLink, compact = compact, bodyStyle = bodyStyle)
                is ReplyFiles.Segment.Files -> QuestionFileGroups(listOf(segment.groupId))
            }
        }
    }
}

/** The files the agent attached to decide from (`files`), under the body. */
@Composable
internal fun QuestionFiles(question: BotQuestion, modifier: Modifier = Modifier) {
    val files = question.request.files.orEmpty()
    if (files.isNotEmpty()) Box(modifier) { QuestionFileGroups(files) }
}

/**
 * Groups of files read with the viewer's access to the team, as a reply's are, and drawn as a channel post's:
 * images and videos in one grid that opens the pager, where a video plays.
 */
@Composable
private fun QuestionFileGroups(groupIds: List<String>) {
    val store = LocalAgentStore.current
    val auth = LocalAuthSession.current
    val teamId = store.selectedTeam?.id ?: return
    val downloads = remember { TransferDownloads() }
    ChannelFiles(groupIds.map { TransferUpload(it, emptyList()) }, mine = false, { store.transferGroup(teamId, it) },
        { auth.aiAllowed && store.selectedTeam?.id == teamId }, downloads)
}
