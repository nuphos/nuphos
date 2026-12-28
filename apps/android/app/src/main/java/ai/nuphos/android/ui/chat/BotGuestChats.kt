package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.data.BotGuestChat
import ai.nuphos.android.data.BotGuestChatsApi
import ai.nuphos.android.data.GuestChatMessage
import ai.nuphos.android.ui.chats.bubbleColor
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.components.containsMarkdownTable
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** The newest five, the rest behind "Show more". */
@Composable
internal fun BotGuestChatsCard(chats: List<BotGuestChat>, showsAll: Boolean, onShowAll: (Boolean) -> Unit, onOpen: (BotGuestChat) -> Unit) = SummaryCard {
    SectionTitle(R.string.chat_guest_chats)
    (if (showsAll) chats else chats.take(5)).forEach { chat ->
        Row(
            Modifier.fillMaxWidth().clickable { onOpen(chat) }.padding(vertical = 3.dp).testTag("bot-guest-chat"),
            horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(when {
                chat.botToBot -> R.drawable.home_tab_bots
                chat.group -> R.drawable.home_lucide_users
                else -> R.drawable.share_lucide_message_circle
            }), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(chat.label, Modifier.weight(1f), style = IosText.subheadline.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (chat.group) Text(chat.user.name, style = IosText.caption, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        }
    }
    if (chats.size > 5) TextButton(onClick = { onShowAll(!showsAll) }) {
        Text(stringResource(if (showsAll) R.string.chat_show_less else R.string.chat_show_more))
    }
}

/** One of those chats: who said what, when. There is nothing to write with. */
@Composable
internal fun BotGuestTranscript(chat: BotGuestChat, bot: String, team: String, token: String, onLink: (String) -> Unit, modifier: Modifier = Modifier) {
    var messages by remember(chat.sessionId) { mutableStateOf<List<GuestChatMessage>?>(null) }
    var failed by remember(chat.sessionId) { mutableStateOf(false) }
    var attempt by remember(chat.sessionId) { mutableIntStateOf(0) }
    val list = remember(chat.sessionId) { LazyListState() }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    // Other Bots talk on their own, so read again while it is on screen. Desktop does every 5s; a phone every 20s.
    LaunchedEffect(chat.sessionId, attempt, lifecycle) {
        failed = false
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) {
                try {
                    val read = BotGuestChatsApi.messages(token, team, bot, chat.sessionId)
                    // Follow the newest message, unless the owner is reading further up.
                    if (!list.canScrollBackward) list.requestScrollToItem(0)
                    messages = read
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { failed = true }
                delay(20_000)
            }
        }
    }
    // Laid out from the newest message up, so a long chat opens at its end and only what shows is composed.
    LazyColumn(
        modifier.fillMaxWidth().testTag("bot-guest-transcript"), state = list, reverseLayout = true,
        contentPadding = PaddingValues(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.Top),
    ) {
        val listed = messages
        when {
            listed == null && failed -> item {
                Column {
                    Text(stringResource(R.string.chats_load_failed_title))
                    TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.shell_retry)) }
                }
            }
            listed == null -> item {
                Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            }
            listed.isEmpty() -> item { SummaryNote(stringResource(R.string.pins_no_messages)) }
            else -> items(listed.asReversed(), key = { it.index }) { GuestMessage(it, mine = it.sender?.id == bot, onLink) }
        }
        item {
            Text(stringResource(R.string.chat_bot_read_only), Modifier.fillMaxWidth(), style = IosText.caption,
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        }
    }
}

/** The Bot whose details these are sits on the right, as the owner's side of the chat. */
@Composable
private fun GuestMessage(message: GuestChatMessage, mine: Boolean, onLink: (String) -> Unit) = Column(
    Modifier.fillMaxWidth().padding(start = if (mine) 40.dp else 0.dp, end = if (mine) 0.dp else 40.dp),
    horizontalAlignment = if (mine) Alignment.End else Alignment.Start,
    verticalArrangement = Arrangement.spacedBy(2.dp),
) {
    val name = message.sender?.name ?: stringResource(R.string.chat_guest_unknown_sender)
    val time = message.sentAt?.let {
        runCatching { DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(Instant.parse(it)) }.getOrNull()
    }
    Text(listOfNotNull(name, time).joinToString(" "), style = IosText.caption, color = MaterialTheme.colorScheme.onSurfaceVariant)
    // As wide as its words, like a group chat's bubble; a table takes the column's width.
    Surface(
        modifier = (if (remember(message.text) { containsMarkdownTable(message.text) }) Modifier else Modifier.width(IntrinsicSize.Max)).testTag("bot-guest-bubble"),
        shape = RoundedCornerShape(18.dp),
        color = bubbleColor(false, mine),
    ) {
        Box(Modifier.padding(horizontal = 14.dp, vertical = 9.dp)) { MarkdownText(message.text, onLink = onLink, compact = true, ownBubble = mine) }
    }
}
