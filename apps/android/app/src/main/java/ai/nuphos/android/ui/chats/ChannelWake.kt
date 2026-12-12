package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.data.AgentRuntime
import ai.nuphos.android.data.RuntimeDevice
import ai.nuphos.android.session.ChannelSession
import ai.nuphos.android.session.NewBox
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope

/** A Bot's chat waking the Bot's paused computer when a post is sent, as iOS (ChannelView.swift:42-50, 69-75, 489-500). */
internal object ChannelWake {
    /**
     * The paused Box the Bot runs on, when its owner ([owns], in the selected team) may resume it: the Bot is
     * neither online nor busy, its runtime is on a device, and that device is a Box [NewBox.resumable] says can wake.
     */
    fun pausedBox(presence: String?, owns: Boolean, runtimeId: String?, runtimes: List<AgentRuntime>?, devices: List<RuntimeDevice>?): RuntimeDevice? {
        if (presence == "online" || presence == "busy" || !owns || runtimeId == null) return null
        val deviceId = runtimes?.firstOrNull { it.id == runtimeId }?.local?.deviceId ?: return null
        return devices?.firstOrNull { it.id == deviceId && NewBox.resumable(it) }
    }

    /** What the subtitle says before the Bot's Tasks: "Starting computer…", "Paused", or an offline Bot's word. */
    @Composable
    fun stateWord(session: ChannelSession, paused: Boolean): String? {
        if (session.botId == null) return null
        if (session.wakingPostId != null) return stringResource(R.string.chats_wake_starting)
        if (paused) return stringResource(R.string.chats_wake_paused)
        val presence = session.agents.firstOrNull { it.sessionId == session.botId }?.presence
        return presence?.takeIf { it.state == "offline" }?.tag?.second
    }
}

/** Whether [WakeRow] shows over this post: its computer is starting, or the start failed and Retry waits. */
internal fun ChannelSession.showsWakeLine(postId: String): Boolean =
    wakingPostId == postId || (wakeFailed && waitingPostId == postId)

/** Over the post waiting for its computer: a small spinner and "Starting computer…", or the failure and Retry, at the trailing edge. */
@Composable
internal fun WakeRow(session: ChannelSession, postId: String, scope: CoroutineScope) {
    // Retry runs in [scope], the transcript's: this row leaves as soon as the wake succeeds, or when it scrolls
    // out of view, and the post that Retry sends must not leave with it.
    if (!session.showsWakeLine(postId)) return
    val failed = session.wakeFailed && session.waitingPostId == postId
    val muted = LocalMuted.current
    Row(Modifier.fillMaxWidth().testTag("channel-wake"), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
        verticalAlignment = Alignment.CenterVertically) {
        if (failed) {
            Text(stringResource(R.string.chats_wake_failed), style = IosText.caption, color = muted)
            Text(stringResource(R.string.chat_retry), style = IosText.caption, color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.clickable { session.retryBoxWake(scope) }.testTag("channel-wake-retry"))
        } else {
            CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = muted)
            Text(stringResource(R.string.chats_wake_starting), style = IosText.caption, color = muted)
        }
    }
}
