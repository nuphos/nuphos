package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosDialogButton
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import ai.nuphos.android.ui.components.NuphosSecondaryButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.profile.avatarJpeg
import ai.nuphos.android.model.SenderAvatar
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import ai.nuphos.android.R
import ai.nuphos.android.model.BotAvatars
import ai.nuphos.android.ui.components.BotFace
import ai.nuphos.android.ui.components.BotPhotoPreview
import ai.nuphos.android.ui.theme.AvatarBackgroundOrder
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import ai.nuphos.android.ui.components.AvatarBackground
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
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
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
 * background tint, and standing instructions. Save sends only what changed. A photo is the
 * exception: like Desktop, it is uploaded and takes effect at once.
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
    onUploadPhoto: suspend (image: ByteArray) -> String,
    onSave: suspend (title: String?, face: Pair<String, String>?, instructions: String?) -> Unit,
    onDismiss: () -> Unit,
) {
    // The Bot as the sheet opened: a Bot changed elsewhere meanwhile is not mistaken for an edit
    // and written back over (#8438).
    val initialTitle = remember(botId) { title }
    val initialAvatar = remember(botId) { avatar }
    val initialBackground = remember(botId) { background ?: "none" }
    val initialInstructions = remember(botId) { instructions.orEmpty() }
    // Key drafts only on botId (matching iOS @State): partial saves or background reloads must not wipe unsaved edits.
    var name by remember(botId) { mutableStateOf(initialTitle) }
    var face by remember(botId) { mutableStateOf(initialAvatar) }
    var tint by remember(botId) { mutableStateOf(initialBackground) }
    var text by remember(botId) { mutableStateOf(initialInstructions) }
    var saving by remember { mutableStateOf(false) }
    var failure by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    // The face the Bot wears now: what it came in with, or the photo uploaded since.
    var current by remember(botId) { mutableStateOf(avatar) }
    var uploading by remember { mutableStateOf(false) }
    var photoFailure by remember { mutableStateOf<String?>(null) }
    val photoUrl = SenderAvatar.trusted(face)
    val unreadable = stringResource(R.string.profile_edit_image_unreadable)

    fun upload(uri: Uri) {
        uploading = true
        scope.launch {
            try {
                val image = withContext(Dispatchers.IO) { avatarJpeg(context, uri) }
                if (image == null) {
                    photoFailure = unreadable
                } else {
                    val url = onUploadPhoto(image)
                    face = url
                    current = url
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                photoFailure = e.message ?: e.toString()
            } finally {
                uploading = false
            }
        }
    }
    val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) upload(uri) }

    // A Bot keeps the face it already wears, even when the team can no longer pick it.
    val faces = remember(pickable, initialAvatar) { BotAvatars.offered(pickable, keep = initialAvatar) }
    val trimmed = name.trim()
    val canSave = trimmed.isNotEmpty() && trimmed.length <= 120 && !saving && !uploading
    val fieldShape = RoundedCornerShape(12.dp)
    val fieldFill = LocalMuted.current.copy(alpha = 0.12f)
    val hairline = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)

    fun commit() {
        val nextTitle = trimmed.takeUnless { it == initialTitle }
        // A photo was saved when it was uploaded; only a catalog face or its tint is left to send.
        val nextFace = if (photoUrl != null || (face == current && tint == initialBackground)) null else face to tint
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

    ai.nuphos.android.ui.components.NuphosModalBottomSheet(
        onDismissRequest = { if (!saving) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        modifier = Modifier.testTag("edit-bot-sheet"),
        containerColor = MaterialTheme.colorScheme.background,
        dragHandle = null,
    ) {
        Column(Modifier.fillMaxWidth().fillMaxHeight().imePadding()) {
            // iOS EditBotSheet's inline navigation bar: Cancel | Edit Bot | Save.
            ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(
                title = stringResource(R.string.chat_bot_edit),
                titleModifier = Modifier.testTag("edit-bot-title"),
                leading = { NuphosCloseButton(onClick = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), contentDescription = stringResource(R.string.cancel), modifier = Modifier.testTag("edit-bot-cancel"), enabled = !saving) },
                actions = { NuphosSheetTextAction(stringResource(R.string.chat_save), ::commit, Modifier.testTag("edit-bot-save"), enabled = canSave, emphasized = true) },
            ) }) {
            Column(Modifier.fillMaxWidth()) {
Column(
                Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState()).nuphosSheetTopInset().padding(20.dp),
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

                EditBotField(stringResource(R.string.chat_bot_edit_photo)) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        BotPhotoPreview(face, photoUrl, tint, 56.dp, Modifier.testTag("edit-bot-photo-preview"))
                        NuphosSecondaryButton(
                            text = stringResource(if (photoUrl == null) R.string.profile_edit_choose_photo else R.string.profile_edit_change_photo),
                            onClick = { photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                            modifier = Modifier.testTag("edit-bot-photo"),
                            enabled = !uploading && !saving,
                        )
                        if (uploading) NuphosSpinner()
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
                                            // The upload's photo would replace a character picked meanwhile.
                                            .alpha(if (uploading) 0.4f else 1f)
                                            .clickable(enabled = !saving && !uploading, role = Role.RadioButton) { face = option }
                                            .testTag("edit-bot-face:$option")
                                            .semantics {
                                                contentDescription = option
                                                selected = isSelected
                                            }
                                            .padding(3.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        AvatarBackground(tint, Modifier.fillMaxSize())
                                        Box(Modifier.fillMaxSize().padding(2.dp)) {
                                            BotFace("$option.svg", 48.dp, Modifier.fillMaxSize())
                                        }
                                    }
                                }
                                repeat(6 - row.size) { Spacer(Modifier.weight(1f)) }
                            }
                        }
                    }
                }

                // A photo covers the whole disc, so there is no tint to pick behind it.
                if (photoUrl == null) EditBotField(stringResource(R.string.chat_bot_edit_background)) {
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
                                    Modifier.size(30.dp).border(1.dp, hairline, CircleShape),
                                ) { AvatarBackground(option, Modifier.fillMaxSize()) }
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
        }
    }

    photoFailure?.let { message ->
        NuphosAlertDialog(
            onDismissRequest = { photoFailure = null },
            title = { Text(stringResource(R.string.chat_bot_edit_photo_failed)) },
            text = { Text(message, modifier = Modifier.testTag("edit-bot-photo-error")) },
            confirmButton = {
                NuphosDialogButton(onClick = { photoFailure = null }) {
                    Text(stringResource(R.string.chat_ok))
                }
            },
        )
    }

    failure?.let { message ->
        NuphosAlertDialog(
            onDismissRequest = { failure = null },
            title = { Text(stringResource(R.string.chat_bot_edit_save_failed)) },
            text = { Text(message, modifier = Modifier.testTag("edit-bot-error")) },
            confirmButton = {
                NuphosDialogButton(onClick = { failure = null }) {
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
