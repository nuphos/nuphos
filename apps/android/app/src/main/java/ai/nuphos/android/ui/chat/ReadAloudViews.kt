package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.R
import ai.nuphos.android.readaloud.ReadAloud
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.filled.Stop
import androidx.compose.material.icons.outlined.Stop
import ai.nuphos.android.ui.components.NuphosMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.delay
import java.util.Locale

/**
 * Read aloud for one finished agent reply (#6007): whether it is being read, and the action that reads or stops
 * it. A long-press menu shows it with [ReadAloudMenuItem]; an always-visible button could take the same entry.
 */
internal class ReadAloudEntry(val reading: Boolean, val toggle: () -> Unit)

/** The entry for [messageId] in the chat [scopeId]; [text] is the reply's Markdown, read only when it starts. */
@Composable
internal fun rememberReadAloudEntry(messageId: String, scopeId: String, text: () -> String): ReadAloudEntry {
    val context = LocalContext.current
    return ReadAloudEntry(ReadAloud.isReading(messageId)) { ReadAloud.toggle(context, text, messageId, scopeId) }
}

/** "Read aloud", or "Stop reading" while this reply is read, in a message's long-press menu. */
@Composable
internal fun ReadAloudMenuItem(entry: ReadAloudEntry, closeMenu: () -> Unit) {
    NuphosMenuItem(
        text = stringResource(if (entry.reading) R.string.read_aloud_stop else R.string.read_aloud),
        leadingIcon = { Icon(if (entry.reading) Icons.Outlined.Stop else Icons.AutoMirrored.Outlined.VolumeUp, null, tint = it) },
        onClick = { closeMenu(); entry.toggle() },
        modifier = Modifier.testTag("message-read-aloud"),
    )
}

/**
 * Keeps Read aloud to the chat on screen: it stops when the chat [scopeId] leaves the screen or the app goes to
 * the background, as iOS stops on disappearing and on entering the background.
 */
@Composable
internal fun ReadAloudLifecycle(scopeId: String) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, scopeId) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_STOP) ReadAloud.stop(scopeId) }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            ReadAloud.close(scopeId)
        }
    }
}

/** iOS `ReadAloudBar` metrics: 14 before the icon, 6 after the stop button and above and below, 10 between. */
private object ReadAloudMetrics {
    val leading: Dp = 14.dp
    val trailing: Dp = 6.dp
    val vertical: Dp = 6.dp
    val spacing: Dp = 10.dp
    val button: Dp = 32.dp
    val outerHorizontal: Dp = 16.dp
    val outerTop: Dp = 8.dp
    val outerBottom: Dp = 4.dp
}

/**
 * At the top of a chat while one of its replies is read aloud: a capsule saying so with a button that stops it.
 * Otherwise the reason the last reply could not be read, for a few seconds.
 */
@Composable
internal fun ReadAloudStatus(scopeId: String, modifier: Modifier = Modifier) {
    val reading = ReadAloud.isReadingIn(scopeId)
    val notice = ReadAloud.notice
    val visible = reading || notice != null
    // What was shown stays put while it slides away, rather than going blank first.
    val held = remember { HeldStatus() }
    if (visible) { held.reading = reading; held.notice = notice }
    AnimatedVisibility(
        visible = visible,
        modifier = modifier.fillMaxWidth(),
        enter = expandVertically() + fadeIn(),
        exit = shrinkVertically() + fadeOut(),
    ) {
        // Its own row above the transcript, so it never covers a message.
        Box(Modifier.fillMaxWidth().padding(bottom = ReadAloudMetrics.outerBottom), contentAlignment = Alignment.Center) {
            val last = held.notice
            if (held.reading) ReadAloudBar(Modifier) else if (last != null) ReadAloudNotice(last, Modifier)
        }
    }
}

private class HeldStatus(var reading: Boolean = false, var notice: ReadAloud.Notice? = null)

@Composable
private fun ReadAloudCapsule(modifier: Modifier, content: @Composable () -> Unit) {
    // The composer's raised surface with its hairline ring stands in for iOS's glass capsule.
    Surface(
        modifier = modifier.padding(horizontal = ReadAloudMetrics.outerHorizontal).padding(top = ReadAloudMetrics.outerTop),
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(androidx.compose.ui.unit.Dp.Hairline, IosColor.separator),
        tonalElevation = 3.dp,
        shadowElevation = 2.dp,
    ) { content() }
}

@Composable
private fun ReadAloudBar(modifier: Modifier) {
    ReadAloudCapsule(modifier.testTag("read-aloud-bar")) {
        Row(
            Modifier.padding(start = ReadAloudMetrics.leading, end = ReadAloudMetrics.trailing,
                top = ReadAloudMetrics.vertical, bottom = ReadAloudMetrics.vertical),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(ReadAloudMetrics.spacing),
        ) {
            Icon(Icons.AutoMirrored.Outlined.VolumeUp, null, Modifier.size(18.dp), tint = IosColor.link)
            Text(stringResource(R.string.read_aloud_status), style = IosText.subheadline.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface, maxLines = 1,
                modifier = Modifier.testTag("read-aloud-status").semantics { liveRegion = LiveRegionMode.Polite })
            val stop = stringResource(R.string.read_aloud_stop)
            Surface(onClick = { ReadAloud.stop() }, shape = CircleShape,
                color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f),
                modifier = Modifier.size(ReadAloudMetrics.button).testTag("read-aloud-stop")) {
                Icon(Icons.Filled.Stop, stop, Modifier.padding(8.dp), tint = MaterialTheme.colorScheme.onSurface)
            }
        }
    }
}

@Composable
private fun ReadAloudNotice(notice: ReadAloud.Notice, modifier: Modifier) {
    val context = LocalContext.current
    val text = when (notice) {
        ReadAloud.Notice.NothingToRead -> stringResource(R.string.read_aloud_nothing)
        ReadAloud.Notice.NoEngine -> stringResource(R.string.read_aloud_no_engine)
        ReadAloud.Notice.Failed -> stringResource(R.string.read_aloud_failed)
        is ReadAloud.Notice.NoVoice -> {
            val appLocale = LocalConfiguration.current.locales[0]
            stringResource(R.string.read_aloud_no_voice, Locale.forLanguageTag(notice.language).getDisplayName(appLocale))
        }
    }
    val install = (notice as? ReadAloud.Notice.NoVoice)?.canInstall == true
    // Long enough to reach the button that adds a voice.
    LaunchedEffect(notice) {
        delay(if (install) 10_000 else 6_000)
        if (ReadAloud.notice == notice) ReadAloud.notice = null
    }
    Surface(
        modifier = modifier.padding(horizontal = ReadAloudMetrics.outerHorizontal).padding(top = ReadAloudMetrics.outerTop)
            .testTag("read-aloud-notice"),
        shape = RoundedCornerShape(22.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        border = BorderStroke(Dp.Hairline, IosColor.separator),
        tonalElevation = 3.dp,
        shadowElevation = 2.dp,
    ) {
        Row(Modifier.padding(start = 16.dp, end = if (install) 6.dp else 16.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(text, style = IosText.subheadline, color = MaterialTheme.colorScheme.onSurface,
                textAlign = if (install) TextAlign.Start else TextAlign.Center,
                modifier = Modifier.weight(1f, fill = false).semantics { liveRegion = LiveRegionMode.Polite })
            if (install) NuphosTextButton(onClick = { ReadAloud.notice = null; ReadAloud.openVoiceInstaller(context) },
                modifier = Modifier.testTag("read-aloud-get-voices")) { Text(stringResource(R.string.read_aloud_get_voices)) }
        }
    }
}
