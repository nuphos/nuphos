package ai.nuphos.android.ui.profile

import ai.nuphos.android.ui.components.InsetActionRow
import ai.nuphos.android.ui.components.InsetTextFieldRow
import ai.nuphos.android.ui.components.InsetDivider
import ai.nuphos.android.ui.components.InsetSectionDefaults
import ai.nuphos.android.ui.components.InsetSection
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.IosColor
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.clickable
import ai.nuphos.android.ui.components.nuphosSheetTopInset
import ai.nuphos.android.ui.components.NuphosSheetHeader
import ai.nuphos.android.ui.components.NuphosCloseButton
import ai.nuphos.android.ui.components.NuphosSheetTextAction
import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.unit.dp
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.NuphosAvatar
import ai.nuphos.android.ui.theme.NuphosRadius
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ai.nuphos.android.model.profileValidationError
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun EditProfileSheet(user: NuphosUser, onDismiss: () -> Unit) {
    val auth = LocalAuthSession.current
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val current = auth.user?.takeIf { it.id == user.id } ?: user
    var busy by remember(user.id) { mutableStateOf(false) }
    var error by remember(user.id) { mutableStateOf<String?>(null) }

    // `uri` null removes the photo.
    fun setAvatar(uri: Uri?) {
        if (auth.user?.id != user.id) return
        busy = true
        error = null
        scope.launch {
            val image = uri?.let { withContext(Dispatchers.IO) { avatarJpeg(context, it) } }
            error = when {
                uri != null && image == null -> resources.getString(R.string.profile_edit_image_unreadable)
                !auth.setAvatar(image) -> auth.profileError ?: resources.getString(R.string.profile_edit_photo_failed)
                else -> null
            }
            busy = false
        }
    }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) setAvatar(uri) }

    ai.nuphos.android.ui.components.NuphosModalBottomSheet(onDismissRequest = { if (!busy) onDismiss() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MaterialTheme.colorScheme.background, dragHandle = null) {
        EditProfileForm(current, busy, error, onDismiss = onDismiss,
            onChoosePhoto = { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
            onRemovePhoto = { setAvatar(null) }, onSave = { newName, newUsername, _ ->
                error = profileValidationError(newName, newUsername)
                if (!busy && error == null && auth.user?.id == user.id) {
                    busy = true
                    val token = auth.token
                    val generation = auth.generation
                    scope.launch {
                        if (auth.token != token || auth.generation != generation || auth.user?.id != user.id) return@launch
                        val saved = auth.updateProfile(newName.trim(), newUsername.trim(), current.avatarURL)
                        if (auth.token != token || auth.generation != generation || auth.user?.id != user.id) return@launch
                        busy = false
                        if (saved) onDismiss() else error = auth.profileError ?: resources.getString(R.string.profile_edit_save_failed)
                    }
                }
            })
    }
}

@Composable
internal fun EditProfileForm(user: NuphosUser, busy: Boolean, error: String?,
    onDismiss: () -> Unit, onChoosePhoto: () -> Unit, onRemovePhoto: () -> Unit, onSave: (String, String, String) -> Unit) {
    var name by rememberSaveable(user.id) { mutableStateOf(user.name) }
    var username by rememberSaveable(user.id) { mutableStateOf(user.username) }
    Column(Modifier.fillMaxWidth().imePadding()) {
        ai.nuphos.android.ui.components.NuphosSheetTopBar(header = { NuphosSheetHeader(
            title = stringResource(R.string.profile_edit_title),
            leading = { NuphosCloseButton(onClick = ai.nuphos.android.ui.components.rememberAnimatedDismiss(onDismiss), contentDescription = stringResource(R.string.cancel), enabled = !busy) },
            actions = {
                NuphosSheetTextAction(
                    if (busy) stringResource(R.string.profile_edit_saving) else stringResource(R.string.profile_edit_save),
                    { if (!busy) onSave(name, username, user.avatarURL) },
                    enabled = !busy && profileValidationError(name, username) == null, emphasized = true,
                )
            },
        ) }) {
            Column(Modifier.fillMaxWidth()) {
Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).nuphosSheetTopInset()
            .padding(start = InsetSectionDefaults.Margin, end = InsetSectionDefaults.Margin, top = 20.dp, bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(InsetSectionDefaults.SectionSpacing)) {
            InsetSection(header = stringResource(R.string.profile_edit_section)) {
                InsetTextFieldRow(name, { name = it }, stringResource(R.string.profile_name), enabled = !busy)
                InsetDivider()
                InsetTextFieldRow(username, { username = it }, stringResource(R.string.profile_username), enabled = !busy,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, autoCorrectEnabled = false))
            }
            InsetSection(footer = stringResource(R.string.profile_edit_photo_footer)) {
                Row(Modifier.fillMaxWidth().clickable(enabled = !busy, role = Role.Button, onClick = onChoosePhoto)
                    .padding(horizontal = InsetSectionDefaults.Inset, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    NuphosAvatar(user, size = 56.dp)
                    Text(if (user.avatar == null) stringResource(R.string.profile_edit_choose_photo) else stringResource(R.string.profile_edit_change_photo),
                        style = IosText.body, color = IosColor.link)
                }
                if (user.avatar != null) {
                    InsetDivider()
                    InsetActionRow(stringResource(R.string.profile_edit_remove_photo), IosColor.destructive, enabled = !busy, onClick = onRemovePhoto)
                }
            }
            error?.let { Text(it, Modifier.padding(horizontal = InsetSectionDefaults.Inset), style = IosText.footnote, color = IosColor.destructive) }
        }
            }
        }
    }
}

/** The centered square of a picked image, at most 1024px, as JPEG. The backend re-encodes it to a 256px WebP. */
internal fun avatarJpeg(context: Context, uri: Uri): ByteArray? = runCatching {
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
        val scale = minOf(1.0, 1024.0 / minOf(info.size.width, info.size.height))
        decoder.setTargetSize((info.size.width * scale).toInt().coerceAtLeast(1), (info.size.height * scale).toInt().coerceAtLeast(1))
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    }
    val side = minOf(bitmap.width, bitmap.height)
    val square = Bitmap.createBitmap(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side)
    ByteArrayOutputStream().also { square.compress(Bitmap.CompressFormat.JPEG, 90, it) }.toByteArray()
}.getOrNull()
