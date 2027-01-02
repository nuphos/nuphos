package ai.nuphos.android.ui.inbox

import ai.nuphos.android.R
import ai.nuphos.android.data.ChannelMention
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.model.ChatTime
import ai.nuphos.android.ui.chats.Face
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.widget.BotWidgetSnapshot
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.dp
import java.time.Instant

/** The mentions listed before Show more. */
private const val NEWEST = 3
private val AvatarSize = 36.dp

/** The messages that @mention the viewer, above the questions: the newest three, then the rest in place. A tap opens the message. */
@Composable
internal fun InboxMentions(mentions: List<ChannelMention>, viewerName: String?, onOpen: (ChannelMention) -> Unit) {
    var expanded by rememberSaveable { mutableStateOf(false) }
    val shown = if (expanded) mentions else mentions.take(NEWEST)
    val more = mentions.size - shown.size
    Column(Modifier.fillMaxWidth().testTag("inbox-mentions")) {
        InboxSectionTitle("${stringResource(R.string.shell_inbox_mentions)} ${mentions.size}")
        shown.forEachIndexed { index, mention ->
            InboxCard(first = index == 0, last = more == 0 && index == shown.lastIndex, tag = "inbox-mention",
                onClick = { onOpen(mention) }, separator = InboxMetrics.inset + AvatarSize + InboxMetrics.rowGap) { MentionRow(mention, viewerName) }
        }
        if (more > 0) InboxCard(first = false, last = true, tag = "inbox-mentions-more", onClick = { expanded = true }) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterHorizontally)) {
                Text(stringResource(R.string.shell_inbox_mentions_more, more), style = IosText.subheadline, color = MaterialTheme.colorScheme.secondary)
                Icon(painterResource(R.drawable.home_toolbar_chevron_down), null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.secondary)
            }
        }
    }
}

@Composable
private fun MentionRow(mention: ChannelMention, viewerName: String?) {
    val heading = MaterialTheme.colorScheme.primary
    val sender = mention.sender
    val name = sender?.name?.takeIf { it.isNotBlank() } ?: stringResource(R.string.shell_inbox_mention_someone)
    val sent = runCatching { ChatTime.label(Instant.parse(mention.at)) }.getOrNull()
    InboxRowLayout(leading = {
        Face(ChatFace(sender?.id.orEmpty(), name, agent = if (sender?.type == "agent") ChatFace.Agent() else null), AvatarSize)
    }) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            InboxTitle(name, Modifier.weight(1f), maxLines = 1)
            if (sent != null) InboxDetail(AnnotatedString(sent), maxLines = 1)
        }
        // A Bot's own chat has the Bot's name: said once.
        if (mention.place.isNotEmpty() && mention.place != sender?.name)
            InboxDetail(AnnotatedString(stringResource(R.string.shell_inbox_mention_in, mention.place)), maxLines = 1)
        // Without its Markdown's marks, as on Desktop.
        val excerpt = MentionExcerpt.of(BotWidgetSnapshot.unmarked(mention.preview), viewerName)
        if (excerpt.text.isNotEmpty()) InboxDetail(buildAnnotatedString {
            append(excerpt.text)
            excerpt.mention?.let { addStyle(SpanStyle(color = heading), it.first, it.last + 1) }
        })
    }
}

/**
 * What a row shows of a message that mentions the viewer, or that a search found: a long one starts near the
 * viewer's name, or the words found; [mention] is where those are in [text].
 */
internal data class MentionExcerpt(val text: String, val mention: IntRange?) {
    companion object {
        /** A name this far in may fall outside the row's two lines. */
        private const val NEAR = 40
        /** What is kept before the name. */
        private const val LEAD = 20
        /** More than two lines hold. */
        private const val LONGEST = 300

        fun of(message: String, viewerName: String?): MentionExcerpt {
            val line = message.trim().replace(Regex("\\s+"), " ")
            // Found in any case, as on Desktop. "@Jordan" is not the mention in "@Jordana".
            val found = viewerName?.takeIf { it.isNotEmpty() }
                ?.let { Regex(Regex.escape("@$it") + "(?![\\p{L}\\p{N}_])", RegexOption.IGNORE_CASE).find(line) }?.range
                ?: return MentionExcerpt(line, null)
            return around(line, found)
        }

        fun around(line: String, found: IntRange): MentionExcerpt {
            val at = found.first
            var start = 0
            if (at > NEAR) {
                // From a word's start, where the language has spaces, and never inside an emoji.
                val space = line.indexOf(' ', at - LEAD).takeIf { it in 0 until at - 1 }
                start = space?.plus(1) ?: (at - LEAD)
                if (line[start].isLowSurrogate()) start++
            }
            var end = minOf(line.length, found.last + 1 + LONGEST)
            if (line[end - 1].isHighSurrogate()) end--
            val lead = if (start > 0) "…" else ""
            return MentionExcerpt(lead + line.substring(start, end), (at - start + lead.length).let { it..it + (found.last - at) })
        }
    }
}
