package ai.nuphos.android.ui.chats

import ai.nuphos.android.R
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.ui.components.BotFace
import ai.nuphos.android.ui.theme.AvatarBackgroundOrder
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.theme.avatarBackground
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * Mirrors iOS `EditBotSheet.swift`: lets a Bot's owner edit its name, character,
 * background tint, and standing instructions. Save sends only what changed.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun EditBotSheet(
    botId: String,
    title: String,
    avatar: String,
    background: String?,
    instructions: String?,
    pickable: Set<String>?,
    onSave: suspend (title: String?, face: Pair<String, String>?, instructions: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val initialBackground = background ?: "none"
    val initialInstructions = instructions.orEmpty()
    // Key drafts only on botId (matching iOS @State): partial saves or background reloads must not wipe unsaved edits.
    var name by remember(botId) { mutableStateOf(title) }
    var face by remember(botId) { mutableStateOf(avatar) }
    var tint by remember(botId) { mutableStateOf(initialBackground) }
    var text by remember(botId) { mutableStateOf(initialInstructions) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    // A Bot keeps the face it already wears, even when the team can no longer pick it.
    val faces = remember(pickable, avatar) {
        BotAvatars.files.map { it.removeSuffix(".svg") }.filter { pickable == null || it in pickable || it == avatar }
    }
    val trimmed = name.trim()
    val canSave = trimmed.isNotEmpty() && trimmed.length <= 120 && !saving
    val fieldShape = RoundedCornerShape(12.dp)
    val fieldFill = LocalMuted.current.copy(alpha = 0.12f)
    val hairline = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)

    fun commit() {
        val nextTitle = trimmed.takeUnless { it == title }
        val nextFace = if (face == avatar && tint == initialBackground) null else face to tint
        val nextInstructions = text.takeUnless { it == initialInstructions }
        if (nextTitle == null && nextFace == null && nextInstructions == null) {
            onDismiss()
            return
        }
        saving = true
        scope.launch {
            try {
                onSave(nextTitle, nextFace, nextInstructions)
                onDismiss()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failure = e.message ?: e.toString()
            } finally {
                saving = false
            }
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.statusBarsPadding().padding(top = 8.dp).testTag("edit-bot-sheet"),
        containerColor = MaterialTheme.colorScheme.background,
        dragHandle = {
            Box(Modifier.height(14.dp).wrapContentHeight(unbounded = true)) {
                BottomSheetDefaults.DragHandle(width = 36.dp, height = 5.dp)
            }
        },
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight().imePadding()) {
            // Inline bar matching iOS EditBotSheet navigation bar: Cancel | Edit Bot | Save.
            Box(
                Modifier.fillMaxWidth().padding(horizontal = 8.dp).heightIn(min = 48.dp),
                contentAlignment = Alignment.Center,
            ) {
                TextButton(
                    onClick = onDismiss,
                    enabled = !saving,
                    modifier = Modifier.align(Alignment.CenterStart).testTag("edit-bot-cancel"),
                ) {
                    Text(stringResource(R.string.cancel), style = IosText.body, color = MaterialTheme.colorScheme.onSurface)
                }
                Text(
                    stringResource(R.string.chat_bot_edit),
                    style = IosText.headline,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.testTag("edit-bot-title"),
                )
                TextButton(
                    onClick = ::commit,
                    enabled = canSave,
                    modifier = Modifier.align(Alignment.CenterEnd).testTag("edit-bot-save"),
                ) {
                    Text(
                        stringResource(R.string.chat_save),
                        style = IosText.headline,
                        color = if (canSave) MaterialTheme.colorScheme.onSurface else LocalMuted.current,
                    )
                }
            }

            Column(
                Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                EditBotField(stringResource(R.string.chat_bot_edit_name)) {
                    Box(
                        Modifier.fillMaxWidth().height(44.dp).background(fieldFill, fieldShape)
                            .padding(horizontal = 14.dp),
                        contentAlignment = Alignment.CenterStart,
                    ) {
                        if (name.isEmpty()) {
                            Text(
                                stringResource(R.string.chat_bot_edit_name),
                                style = IosText.callout,
                                color = LocalMuted.current,
                                maxLines = 1,
                            )
                        }
                        BasicTextField(
                            value = name,
                            onValueChange = { name = it },
                            enabled = !saving,
                            singleLine = true,
                            textStyle = IosText.callout.copy(color = MaterialTheme.colorScheme.onSurface),
                            cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                            modifier = Modifier.fillMaxWidth().testTag("edit-bot-name"),
                        )
                    }
                }

                EditBotField(stringResource(R.string.chat_bot_edit_character)) {
                    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        faces.chunked(6).forEach { row ->
                            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                row.forEach { option ->
                                    val isSelected = option == face
                                    Box(
                                        Modifier.weight(1f).aspectRatio(1f)
                                            .border(
                                                2.dp,
                                                if (isSelected) MaterialTheme.colorScheme.onSurface else Color.Transparent,
                                                CircleShape,
                                            )
                                            .clip(CircleShape)
                                            .clickable(enabled = !saving, role = Role.RadioButton) { face = option }
                                            .testTag("edit-bot-face:$option")
                                            .semantics {
                                                contentDescription = option
                                                selected = isSelected
                                            }
                                            .padding(3.dp)
                                            .background(avatarBackground(tint), CircleShape)
                                            .padding(2.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        BotFace("$option.svg", 48.dp, Modifier.fillMaxSize())
                                    }
                                }
                                repeat(6 - row.size) { Spacer(Modifier.weight(1f)) }
                            }
                        }
                    }
                }

                EditBotField(stringResource(R.string.chat_bot_edit_background)) {
                    FlowRow(
                        Modifier.fillMaxWidth().padding(vertical = 3.dp),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        AvatarBackgroundOrder.forEach { option ->
                            val isSelected = option == tint
                            // 30dp swatch with 2dp selection ring offset 3dp outside (iOS `.padding(-3)`).
                            Box(
                                Modifier.size(36.dp)
                                    .border(
                                        2.dp,
                                        if (isSelected) MaterialTheme.colorScheme.onSurface else Color.Transparent,
                                        CircleShape,
                                    )
                                    .clip(CircleShape)
                                    .clickable(enabled = !saving, role = Role.RadioButton) { tint = option }
                                    .testTag("edit-bot-bg:$option")
                                    .semantics {
                                        contentDescription = option
                                        selected = isSelected
                                    },
                                contentAlignment = Alignment.Center,
                            ) {
                                Box(
                                    Modifier.size(30.dp).background(avatarBackground(option), CircleShape)
                                        .border(1.dp, hairline, CircleShape),
                                )
                            }
                        }
                    }
                }

                EditBotField(stringResource(R.string.chat_bot_edit_instructions)) {
                    Box(
                        Modifier.fillMaxWidth().heightIn(min = 140.dp).background(fieldFill, fieldShape)
                            .padding(horizontal = 13.dp, vertical = 14.dp),
                        contentAlignment = Alignment.TopStart,
                    ) {
                        if (text.isEmpty()) {
                            Text(
                                stringResource(R.string.chat_bot_edit_instructions_placeholder),
                                style = IosText.callout,
                                color = LocalMuted.current,
                            )
                        }
                        BasicTextField(
                            value = text,
                            onValueChange = { text = it },
                            enabled = !saving,
                            textStyle = IosText.callout.copy(color = MaterialTheme.colorScheme.onSurface),
                            cursorBrush = SolidColor(MaterialTheme.colorScheme.onSurface),
                            modifier = Modifier.fillMaxWidth().heightIn(min = 112.dp).testTag("edit-bot-instructions"),
                        )
                    }
                }
            }
        }
    }

    failure?.let { message ->
        AlertDialog(
            onDismissRequest = { failure = null },
            title = { Text(stringResource(R.string.chat_bot_edit_save_failed)) },
            text = { Text(message, modifier = Modifier.testTag("edit-bot-error")) },
            confirmButton = {
                TextButton(onClick = { failure = null }) {
                    Text(stringResource(R.string.chat_ok))
                }
            },
        )
    }
}

@Composable
private fun EditBotField(label: String, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            label,
            style = IosText.subheadline.copy(fontWeight = FontWeight.Medium),
            color = LocalMuted.current,
        )
        content()
    }
}
