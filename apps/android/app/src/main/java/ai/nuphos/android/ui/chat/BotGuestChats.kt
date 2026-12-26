package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.data.BotGuestChat
import ai.nuphos.android.data.BotGuestChatsApi
import ai.nuphos.android.data.GuestChatMessage
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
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
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** The newest five, the rest behind "Show more". */
@Composable
internal fun BotGuestChatsCard(chats: List<BotGuestChat>, onOpen: (BotGuestChat) -> Unit) = SummaryCard {
    var showsAll by remember { mutableStateOf(false) }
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
    if (chats.size > 5) TextButton(onClick = { showsAll = !showsAll }) {
        Text(stringResource(if (showsAll) R.string.chat_show_less else R.string.chat_show_more))
    }
}

/** One of those chats: who said what, when. There is nothing to write with. */
@Composable
internal fun BotGuestTranscript(chat: BotGuestChat, bot: String, team: String, token: String, onLink: (String) -> Unit) {
    var messages by remember(chat.sessionId) { mutableStateOf<List<GuestChatMessage>?>(null) }
    var failed by remember(chat.sessionId) { mutableStateOf(false) }
    var attempt by remember(chat.sessionId) { mutableIntStateOf(0) }
    // Other Bots talk on their own, so read again while it is open, as Desktop does.
    LaunchedEffect(chat.sessionId, attempt) {
        failed = false
        while (true) {
            try { messages = BotGuestChatsApi.messages(token, team, bot, chat.sessionId) }
            catch (e: CancellationException) { throw e }
            catch (_: Exception) { failed = true }
            delay(20_000)
        }
    }
    Column(Modifier.fillMaxWidth().testTag("bot-guest-transcript"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(stringResource(R.string.chat_bot_read_only), Modifier.fillMaxWidth(), style = IosText.caption,
            color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        val listed = messages
        when {
            listed == null && failed -> {
                Text(stringResource(R.string.chats_load_failed_title))
                TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.shell_retry)) }
            }
            listed == null -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
            listed.isEmpty() -> SummaryNote(stringResource(R.string.pins_no_messages))
            else -> listed.forEach { GuestMessage(it, mine = it.sender?.id == bot, onLink) }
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
    Column(
        Modifier.background(
            MaterialTheme.colorScheme.onSurface.copy(alpha = if (mine) 0.12f else 0.06f), RoundedCornerShape(18.dp),
        ).padding(horizontal = 14.dp, vertical = 9.dp),
    ) { MarkdownText(message.text, onLink = onLink, compact = true) }
}
