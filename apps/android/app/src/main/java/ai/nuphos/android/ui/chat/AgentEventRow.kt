package ai.nuphos.android.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.size
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.material.icons.outlined.ArrowOutward
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import ai.nuphos.android.model.ChatRow
import androidx.compose.ui.platform.testTag
import ai.nuphos.android.model.ChannelPostJump
import ai.nuphos.android.model.ChannelPostPreview
import ai.nuphos.android.model.MessageAttribution
import ai.nuphos.android.model.MessageEnvelope
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.ui.components.AgentAvatar
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.components.TechnicalDetails
import ai.nuphos.android.ui.theme.Fold
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.R
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource

@Composable
internal fun MessageSenderLabel(sender: MessageAttribution) {
    Row(modifier = Modifier.testTag("message-sender"), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = androidx.compose.foundation.layout.Arrangement.spacedBy(6.dp)) {
        androidx.compose.foundation.layout.Box(
            Modifier.size(20.dp).clip(androidx.compose.foundation.shape.CircleShape)
                .background(MaterialTheme.colorScheme.surfaceVariant), contentAlignment = Alignment.Center,
        ) {
            Text(sender.name.take(1).uppercase(), style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            sender.avatarURL?.let { avatar ->
                coil3.compose.AsyncImage(model = avatar, contentDescription = null,
                    modifier = Modifier.size(20.dp), contentScale = androidx.compose.ui.layout.ContentScale.Crop)
            }
        }
        Text(sender.label, style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
    }
}

@Composable
internal fun AgentEventRow(
    row: ChatRow.Event,
    onLink: (String) -> Unit,
    onOpenChannel: ((String) -> Unit)? = null,
    attachments: @Composable () -> Unit = {},
) {
    val content = row.content
    // A channel's wake-up says only "something new there", and its body is the agent's input:
    // show the channel, never the raw notice, as Desktop does.
    val sender = content.sender
    val channelId = sender?.channelId
    if (sender != null && channelId != null) {
        val post = sender.channelPost
        val open = onOpenChannel?.let { open -> { post?.let { ChannelPostJump.pending[channelId] = it.id }; open(channelId) } }
        if (post != null) ChannelPostRow(sender.name, post, open) else ChannelNoticeRow(sender.name, open)
        return
    }
    var expanded by rememberSaveable(row.id) { mutableStateOf(false) }
    val expandedState = stringResource(if (expanded) R.string.chat_expanded else R.string.chat_collapsed)
    val toggle = stringResource(if (expanded) R.string.chat_event_collapse else R.string.chat_event_expand)
    val (envelope, body) = remember(content.text) { MessageEnvelope.split(content.text) }
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(Modifier.fillMaxWidth().testTag("agent-message")) {
        // One line: who wrote, then what they said, cut to fit. The whole row opens and closes it.
        Row(
            Modifier.fillMaxWidth().heightIn(min = EVENT_ROW_HEIGHT)
                .clickable(onClickLabel = toggle) { expanded = !expanded }
                .semantics(mergeDescendants = true) { stateDescription = expandedState },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(EVENT_AVATAR_GAP),
        ) {
            sender?.let { EventSenderMark(it) }
            Text(sender?.label.orEmpty(), style = IosText.subheadline, color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = EVENT_NAME_MAX_WIDTH))
            if (!expanded) Text(MessageEnvelope.preview(body), style = IosText.subheadline, color = muted, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).testTag("agent-message-preview"))
        }
        Fold(expanded) {
            Column(Modifier.fillMaxWidth().padding(start = EVENT_AVATAR_SIZE + EVENT_AVATAR_GAP, bottom = 8.dp)) {
                MarkdownText(body, streaming = false, onLink = onLink)
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) { attachments() }
                if (sender != null && envelope != null) TechnicalDetails("${row.id}:metadata") {
                    val fields = listOfNotNull("source" to sender.source, "sender" to sender.id,
                        sender.sourceSessionId?.let { "session" to it }, sender.sentAt?.let { "sentAt" to it })
                    val raw = fields.joinToString("\n") { (key, value) -> "$key: $value" } + "\n\n" + envelope
                    Text(raw, style = IosText.caption2Mono, color = muted, modifier = Modifier.testTag("agent-message-metadata"))
                }
            }
        }
    }
}

private val EVENT_ROW_HEIGHT = 48.dp
private val EVENT_AVATAR_SIZE = 20.dp
private val EVENT_AVATAR_GAP = 8.dp
private val EVENT_NAME_MAX_WIDTH = 180.dp

/** The sender's face: an agent's own, a linked service's logo, else the name's initial. */
@Composable
private fun EventSenderMark(sender: MessageAttribution) {
    val logo = when (sender.id.lowercase()) {
        "github" -> R.drawable.ic_resource_github
        "linear" -> R.drawable.ic_resource_linear
        else -> null
    }
    androidx.compose.foundation.layout.Box(Modifier.size(EVENT_AVATAR_SIZE).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        when {
            sender.source == "agent.thread" ->
                AgentAvatar(sender.sourceSessionId ?: sender.id, sender.agentRuntime, size = EVENT_AVATAR_SIZE, showBadge = false)
            sender.source == "agent.resource" && logo != null ->
                Icon(painterResource(logo), contentDescription = null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(16.dp))
            else -> NuphosAvatar(NuphosUser(id = sender.id, name = sender.name, avatarURL = sender.avatarURL.orEmpty()), size = EVENT_AVATAR_SIZE)
        }
    }
}

@Composable
private fun ChannelNoticeRow(name: String, onOpen: (() -> Unit)?) {
    val label = stringResource(R.string.chat_channel_new_messages, name)
    Text(label, style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.fillMaxWidth().testTag("channel-notice")
            .then(if (onOpen != null) Modifier.clickable(onClickLabel = stringResource(R.string.chat_open_channel), onClick = onOpen) else Modifier)
            .padding(vertical = 8.dp))
}

/** "#channel · avatar name first line +N more ↗": the preview gives way first, then the channel; the poster and the count stay. */
@Composable
private fun ChannelPostRow(channel: String, post: ChannelPostPreview, onOpen: (() -> Unit)?) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.labelMedium
    Row(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).testTag("channel-notice")
            .then(if (onOpen != null) Modifier.clickable(onClickLabel = stringResource(R.string.chat_open_channel), onClick = onOpen) else Modifier),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        // The preview takes what is left, so it gives way first; a long channel name only past its cap.
        Text("#$channel", style = style, fontWeight = FontWeight.Medium, color = muted, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 160.dp))
        Text("·", style = style, color = muted.copy(alpha = 0.6f))
        if (post.agentId != null) AgentAvatar(post.agentId, post.runtime, size = 16.dp, showBadge = false)
        else NuphosAvatar(NuphosUser(id = post.name, name = post.name, avatarURL = post.avatarURL.orEmpty()), size = 16.dp)
        Text(post.name, style = style, fontWeight = FontWeight.Medium, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, softWrap = false)
        Text(post.text.ifEmpty { stringResource(R.string.chat_channel_sent_file) }, style = style, color = muted, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
        if (post.more > 0) androidx.compose.foundation.layout.Box(
            Modifier.height(18.dp).background(MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f), RoundedCornerShape(9.dp))
                .padding(horizontal = 6.dp), contentAlignment = Alignment.Center,
        ) {
            Text(stringResource(R.string.chat_channel_more_posts, post.more), style = style.copy(fontSize = 11.sp, lineHeight = 11.sp),
                color = muted, maxLines = 1, softWrap = false)
        }
        Icon(Icons.Outlined.ArrowOutward, contentDescription = null, tint = muted, modifier = Modifier.size(12.dp))
    }
}
