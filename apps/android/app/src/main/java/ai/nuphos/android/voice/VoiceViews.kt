package ai.nuphos.android.voice

import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.Box
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTapIcon
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalMuted
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Stop
import ai.nuphos.android.ui.components.NuphosDisc
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

/** The mic beside the field, an iOS `micButton` (ChatComposerBar.swift:393-409): 34, a 17 Lucide glyph in `Theme.body`. */
@Composable
fun VoiceMic(enabled: Boolean, taskComposer: Boolean, onClick: () -> Unit) {
    NuphosTapIcon(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.size(34.dp),
        tint = MaterialTheme.colorScheme.secondary,
    ) {
        Icon(
            // iOS draws Lucide `mic` in every composer (ChatComposerBar.swift:412).
            painterResource(R.drawable.composer_lucide_mic),
            contentDescription = stringResource(R.string.shell_voice_input),
            modifier = Modifier.size(17.dp),
        )
    }
}

/** One of the recording bar's 34 discs (ChatComposerBar.swift:412-460). */
@Composable
private fun VoiceDisc(icon: Painter, taskComposer: Boolean, label: String, enabled: Boolean, container: Color, content: Color, onClick: () -> Unit) {
    NuphosDisc(
        onClick = onClick,
        enabled = enabled,
        modifier = Modifier.size(34.dp),
        shape = CircleShape,
        container = if (enabled) container else container.copy(alpha = container.alpha * 0.5f),
        ink = if (enabled) content else content.copy(alpha = 0.5f),
    ) {
        Icon(icon, label, Modifier.size(if (taskComposer) 14.dp else 15.dp))
    }
}

/**
 * iOS `dictationBar` (ChatComposerBar.swift:412-460): Cancel, the waveform and a running timer in
 * `.subheadline` with monospaced digits, Finish, and Send, 10 apart. Cancel and Finish are muted 25%
 * discs with heading glyphs; Send is the heading disc with a chatCanvas glyph.
 */
@Composable
fun VoiceRecordingBar(input: VoiceInput, canSend: Boolean = false, taskComposer: Boolean, onSendReady: () -> Unit = {}) {
    val colors = MaterialTheme.colorScheme
    val muted = if (taskComposer) LocalMuted.current else colors.onSurfaceVariant
    val heading = colors.onSurface
    val chatCanvas = if (taskComposer) LocalChatCanvas.current else colors.surface
    Row(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .testTag("composer-voice-bar"),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        VoiceDisc(
            if (taskComposer) painterResource(R.drawable.dock_lucide_x) else rememberVectorPainter(Icons.Outlined.Close),
            taskComposer,
            stringResource(R.string.shell_voice_cancel),
            true,
            muted.copy(alpha = 0.25f),
            heading,
            input::cancel,
        )
        if (input.phase == VoiceInput.Phase.Transcribing || input.phase == VoiceInput.Phase.Checking) {
            NuphosSpinner(Modifier.size(16.dp), color = muted)
            // iOS shows only the spinner while it checks access.
            if (input.phase == VoiceInput.Phase.Checking) Spacer(Modifier.weight(1f))
            else Text(stringResource(R.string.shell_voice_transcribing), Modifier.weight(1f), style = IosText.subheadline, color = muted)
        } else if (input.phase == VoiceInput.Phase.Permission) {
            Text(stringResource(R.string.shell_voice_waiting_permission), Modifier.weight(1f), style = IosText.subheadline, color = muted)
        } else {
            // iOS `DictationWaveform` (ChatComposerBar.swift:676-697): 2 wide rounded bars every 4, newest on
            // the right; the part not yet recorded is a dotted muted baseline.
            val blankColor = muted.copy(alpha = 0.5f)
            Canvas(Modifier.weight(1f).height(24.dp)) {
                val step = 4.dp.toPx()
                val bar = 2.dp.toPx()
                val count = (size.width / step).toInt()
                val recorded = input.levels.takeLast(count)
                val blank = count - recorded.size
                repeat(count) { index ->
                    val level = if (index < blank) 0f else recorded[index - blank]
                    val height = maxOf(bar, level * size.height)
                    drawRoundRect(
                        if (index < blank) blankColor else heading,
                        Offset(index * step, (size.height - height) / 2),
                        Size(bar, height),
                        CornerRadius(bar / 2),
                    )
                }
            }
            Text(
                "%d:%02d".format(input.seconds / 60, input.seconds % 60),
                style = IosText.subheadline.copy(fontFeatureSettings = "tnum"),
                color = muted,
            )
        }
        VoiceDisc(
            if (taskComposer) painterResource(R.drawable.composer_lucide_square) else rememberVectorPainter(Icons.Rounded.Stop),
            taskComposer,
            stringResource(R.string.shell_voice_transcribe_edit),
            input.phase == VoiceInput.Phase.Recording,
            muted.copy(alpha = 0.25f),
            heading,
        ) { input.finish() }
        VoiceDisc(
            if (taskComposer) painterResource(R.drawable.composer_lucide_arrow_up) else rememberVectorPainter(Icons.Rounded.ArrowUpward),
            taskComposer,
            stringResource(R.string.shell_voice_transcribe_send),
            input.phase == VoiceInput.Phase.Recording && canSend,
            heading,
            chatCanvas,
        ) { input.finish(onSendReady) }
    }
}

/** Voice input as an Account group row: the group supplies the title and footer. */
@Composable
fun VoiceSettingsField(services: VoiceServices) {
    var prompt by remember { mutableStateOf(runCatching { services.settings.prompt }.getOrDefault(DEFAULT_WHISPER_PROMPT)) }
    var error by remember { mutableStateOf<String?>(null) }
    val saveFailed = stringResource(R.string.shell_voice_prompt_save_failed)
    // iOS: a plain field in the group, two to six lines, with the label only while it is empty.
    val label = stringResource(R.string.shell_voice_prompt)
    val ink = MaterialTheme.colorScheme.onSurface
    androidx.compose.foundation.text.BasicTextField(
        value = prompt,
        onValueChange = {
            prompt = it
            runCatching { services.settings.prompt = it }.onFailure { error = saveFailed }
        },
        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("voice-prompt").semantics { contentDescription = label },
        textStyle = ai.nuphos.android.ui.theme.IosText.body.copy(color = ink),
        cursorBrush = androidx.compose.ui.graphics.SolidColor(ink),
        minLines = 2,
        maxLines = 6,
        decorationBox = { field ->
            Box {
                if (prompt.isEmpty()) Text(label, style = ai.nuphos.android.ui.theme.IosText.body, color = ai.nuphos.android.ui.theme.LocalMuted.current)
                field()
            }
        },
    )
    if (prompt != DEFAULT_WHISPER_PROMPT) NuphosTextButton(onClick = {
        runCatching { services.settings.prompt = DEFAULT_WHISPER_PROMPT }.onSuccess { prompt = DEFAULT_WHISPER_PROMPT }
            .onFailure { error = saveFailed }
    }) { Text(stringResource(R.string.shell_voice_reset_prompt)) }
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
}
