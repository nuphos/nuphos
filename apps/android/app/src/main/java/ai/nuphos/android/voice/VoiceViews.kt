package ai.nuphos.android.voice

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.ensureActive
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector

/** The mic beside the field, an iOS `attachButton` (ChatComposerBar.swift:552-557): 34, a 17 glyph in the body colour. */
@Composable
fun VoiceMic(enabled: Boolean, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(34.dp),
        colors = IconButtonDefaults.iconButtonColors(contentColor = MaterialTheme.colorScheme.secondary)) {
        Icon(Icons.Outlined.Mic, contentDescription = stringResource(R.string.shell_voice_input), modifier = Modifier.size(17.dp))
    }
}

/** One of the recording bar's 34 discs (ChatComposerBar.swift:412-460). */
@Composable
private fun VoiceDisc(icon: ImageVector, label: String, enabled: Boolean, container: Color, content: Color, onClick: () -> Unit) {
    FilledIconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(34.dp),
        colors = IconButtonDefaults.filledIconButtonColors(containerColor = container, contentColor = content,
            disabledContainerColor = container.copy(alpha = container.alpha * 0.5f), disabledContentColor = content.copy(alpha = 0.5f))) {
        Icon(icon, label, Modifier.size(15.dp))
    }
}

/**
 * iOS `dictationBar` (ChatComposerBar.swift:412-460): Cancel, the waveform and a running timer in
 * `.subheadline` with monospaced digits, Finish, and Send, 10 apart. Cancel and Finish are muted 25%
 * discs with heading glyphs; Send is the heading disc with a canvas glyph.
 */
@Composable
fun VoiceRecordingBar(input: VoiceInput, canSend: Boolean = false, onSendReady: () -> Unit = {}) {
    val colors = MaterialTheme.colorScheme
    val muted = colors.onSurfaceVariant
    val heading = colors.onSurface
    Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        VoiceDisc(Icons.Outlined.Close, stringResource(R.string.shell_voice_cancel), true, muted.copy(alpha = 0.25f), heading, input::cancel)
        if (input.phase == VoiceInput.Phase.Transcribing) {
            CircularProgressIndicator(Modifier.size(16.dp), color = muted, strokeWidth = 2.dp)
            Text(stringResource(R.string.shell_voice_transcribing), Modifier.weight(1f), style = IosText.subheadline, color = muted)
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
                    drawRoundRect(if (index < blank) blankColor else heading, Offset(index * step, (size.height - height) / 2),
                        Size(bar, height), CornerRadius(bar / 2))
                }
            }
            Text("%d:%02d".format(input.seconds / 60, input.seconds % 60),
                style = IosText.subheadline.copy(fontFeatureSettings = "tnum"), color = muted)
        }
        VoiceDisc(Icons.Rounded.Stop, stringResource(R.string.shell_voice_transcribe_edit), input.phase == VoiceInput.Phase.Recording,
            muted.copy(alpha = 0.25f), heading) { input.finish() }
        VoiceDisc(Icons.Rounded.ArrowUpward, stringResource(R.string.shell_voice_transcribe_send), input.phase == VoiceInput.Phase.Recording && canSend,
            heading, colors.surface) { input.finish(onSendReady) }
    }
}

/** Voice input as an Account group row: the group supplies the title and footer. */
@Composable
fun VoiceSettingsField(services: VoiceServices) {
    var prompt by remember { mutableStateOf(runCatching { services.settings.prompt }.getOrDefault(DEFAULT_WHISPER_PROMPT)) }
    var error by remember { mutableStateOf<String?>(null) }
    val saveFailed = stringResource(R.string.shell_voice_prompt_save_failed)
    androidx.compose.material3.TextField(value = prompt, onValueChange = {
        prompt = it
        runCatching { services.settings.prompt = it }.onFailure { error = saveFailed }
    }, label = { Text(stringResource(R.string.shell_voice_prompt)) }, modifier = Modifier.fillMaxWidth(),
        colors = androidx.compose.material3.TextFieldDefaults.colors(focusedContainerColor = androidx.compose.ui.graphics.Color.Transparent,
            unfocusedContainerColor = androidx.compose.ui.graphics.Color.Transparent, focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent, unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent))
    if (prompt != DEFAULT_WHISPER_PROMPT) TextButton(onClick = {
        runCatching { services.settings.prompt = DEFAULT_WHISPER_PROMPT }.onSuccess { prompt = DEFAULT_WHISPER_PROMPT }
            .onFailure { error = saveFailed }
    }) { Text(stringResource(R.string.shell_voice_reset_prompt)) }
    error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
}
