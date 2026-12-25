package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.livevoice.LiveVoiceEnd
import ai.nuphos.android.livevoice.LiveVoicePhase
import ai.nuphos.android.livevoice.LiveVoiceSession
import ai.nuphos.android.model.ChatFace
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.NuphosTheme
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.delay

/**
 * The bar a live voice call takes the composer's place with (iOS `LiveVoiceCallBar`): the Bot's icon, a status dot,
 * what the call is doing with how long it has run, and Mute and End. Call-period posts wait above until it ends.
 */
@Composable
internal fun LiveVoiceCallBar(session: LiveVoiceSession, faces: List<ChatFace>, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    val muted = LocalMuted.current
    val phase = session.phase
    val isMuted = session.isMuted
    val live = phase == LiveVoicePhase.Listening || phase == LiveVoicePhase.Thinking || phase == LiveVoicePhase.Speaking
    val title = when {
        phase == LiveVoicePhase.Connecting -> R.string.live_voice_connecting
        phase == LiveVoicePhase.Reconnecting -> R.string.live_voice_reconnecting
        isMuted -> R.string.live_voice_muted
        phase == LiveVoicePhase.Speaking -> R.string.live_voice_speaking
        phase == LiveVoicePhase.Thinking -> R.string.live_voice_thinking
        else -> R.string.live_voice_listening
    }
    val detail = when {
        phase == LiveVoicePhase.Connecting -> stringResource(R.string.live_voice_calling, session.botName)
        phase == LiveVoicePhase.Reconnecting -> stringResource(R.string.live_voice_still_open)
        isMuted -> stringResource(R.string.live_voice_mic_off)
        phase == LiveVoicePhase.Speaking -> stringResource(R.string.live_voice_speak_to_interrupt)
        phase == LiveVoicePhase.Thinking -> session.activeRequestText?.takeIf { it.isNotEmpty() }
            ?: stringResource(R.string.live_voice_working_in_chat, session.botName)
        else -> stringResource(R.string.live_voice_talking_with, session.botName)
    }
    val dot = when {
        !live -> NuphosTheme.colors.warning
        isMuted -> muted
        phase == LiveVoicePhase.Thinking -> IosColor.link
        else -> IosColor.success
    }
    Surface(modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 8.dp).testTag("live-voice-bar"),
        shape = RoundedCornerShape(24.dp), color = colors.surface,
        border = BorderStroke(1.dp, colors.primary.copy(alpha = 0.08f)), shadowElevation = 2.dp) {
        Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            ChatIcon(faces, session.botName, 36.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Spacer(Modifier.size(7.dp).clip(CircleShape).background(dot))
                    Text(stringResource(title), style = IosText.footnote, fontWeight = FontWeight.SemiBold,
                        color = if (phase == LiveVoicePhase.Reconnecting) NuphosTheme.colors.warning else colors.onSurface,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("live-voice-status"))
                    session.startedAt?.let { Elapsed(it, muted) }
                }
                if (detail.isNotEmpty()) Text(detail, style = IosText.caption, color = muted, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.testTag("live-voice-detail"))
            }
            CallButton(if (isMuted) R.drawable.live_voice_lucide_mic_off else R.drawable.composer_lucide_mic,
                stringResource(if (isMuted) R.string.live_voice_unmute else R.string.live_voice_mute),
                container = if (isMuted) colors.onSurface else muted.copy(alpha = 0.2f),
                content = if (isMuted) colors.surface else colors.onSurface, tag = "live-voice-mute") { session.toggleMute() }
            CallButton(R.drawable.live_voice_lucide_phone_down, stringResource(R.string.live_voice_end),
                container = NuphosTheme.colors.danger, content = Color.White, tag = "live-voice-end") { session.end() }
        }
    }
}

/** How long the call has run, counting up each second: m:ss, and h:mm:ss past an hour. */
@Composable
private fun Elapsed(since: Instant, color: Color) {
    val seconds by produceState(Duration.between(since, Instant.now()).seconds, since) {
        while (true) {
            value = Duration.between(since, Instant.now()).seconds.coerceAtLeast(0)
            delay(1_000)
        }
    }
    val text = remember(seconds) {
        if (seconds >= 3_600) "%d:%02d:%02d".format(seconds / 3_600, seconds / 60 % 60, seconds % 60) else "%d:%02d".format(seconds / 60, seconds % 60)
    }
    Text(text, style = IosText.caption.copy(fontFamily = FontFamily.Monospace), color = color, maxLines = 1,
        modifier = Modifier.testTag("live-voice-timer"))
}

@Composable
private fun CallButton(icon: Int, label: String, container: Color, content: Color, tag: String, onClick: () -> Unit) {
    // A 40dp circle inside a 48dp target, Android's minimum touch size.
    Box(Modifier.size(48.dp).clickable(onClick = onClick).testTag(tag).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(40.dp).clip(CircleShape).background(container), contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, Modifier.size(18.dp), tint = content)
        }
    }
}

/**
 * A banner above the composer when a call ended with a limit or an error (iOS `LiveVoiceNoticeBar`);
 * a denied microphone also offers the app's settings. Nothing for a call the person ended.
 */
@Composable
internal fun LiveVoiceNoticeBar(reason: LiveVoiceEnd, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    val message = when (reason) {
        LiveVoiceEnd.Minutes -> stringResource(R.string.live_voice_minutes_used)
        LiveVoiceEnd.Limit -> stringResource(R.string.live_voice_too_long)
        LiveVoiceEnd.MicrophoneDenied -> stringResource(R.string.live_voice_mic_denied)
        LiveVoiceEnd.BotUnavailable -> stringResource(R.string.live_voice_bot_unavailable)
        // Android has no in-app purchase: a team without a subscription is told what the call needs.
        LiveVoiceEnd.SubscriptionRequired -> stringResource(R.string.shell_voice_subscription)
        is LiveVoiceEnd.Failed -> reason.message.ifEmpty { stringResource(R.string.live_voice_connect_failed) }
        LiveVoiceEnd.User -> return
    }
    val icon = when (reason) {
        LiveVoiceEnd.Minutes, LiveVoiceEnd.Limit -> R.drawable.ic_task_summary_clock
        LiveVoiceEnd.MicrophoneDenied -> R.drawable.live_voice_lucide_mic_off
        else -> R.drawable.task_circle_alert
    }
    val colors = MaterialTheme.colorScheme
    val context = LocalContext.current
    Row(modifier.fillMaxWidth().padding(horizontal = 16.dp).clip(RoundedCornerShape(16.dp)).background(IosColor.raised)
        .padding(horizontal = 14.dp, vertical = 10.dp).testTag("live-voice-notice"),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Icon(painterResource(icon), null, Modifier.size(16.dp), tint = NuphosTheme.colors.warning)
        Text(message, Modifier.weight(1f), style = IosText.caption, color = colors.onSurface)
        if (reason == LiveVoiceEnd.MicrophoneDenied) {
            Text(stringResource(R.string.live_voice_open_settings), style = IosText.caption, fontWeight = FontWeight.SemiBold,
                color = IosColor.link, modifier = Modifier.clickable {
                    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }.testTag("live-voice-notice-settings"))
        }
        // The visible mark is 16dp inside a 48dp target, Android's minimum touch size.
        Box(Modifier.size(48.dp).clickable(onClick = onDismiss).testTag("live-voice-notice-dismiss"), contentAlignment = Alignment.Center) {
            Icon(painterResource(R.drawable.dock_lucide_x), stringResource(R.string.live_voice_dismiss), Modifier.size(16.dp), tint = LocalMuted.current)
        }
    }
}
