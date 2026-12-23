package ai.nuphos.android.ui.profile

import ai.nuphos.android.ui.components.NuphosSheetHeader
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

    ModalBottomSheet(onDismissRequest = { if (!busy) onDismiss() },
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
        NuphosSheetHeader(
            title = stringResource(R.string.profile_edit_title),
            leading = { NuphosSheetTextAction(stringResource(R.string.cancel), onDismiss, enabled = !busy) },
            actions = {
                NuphosSheetTextAction(
                    if (busy) stringResource(R.string.profile_edit_saving) else stringResource(R.string.profile_edit_save),
                    { if (!busy) onSave(name, username, user.avatarURL) },
                    enabled = !busy && profileValidationError(name, username) == null, emphasized = true,
                )
            },
        )
        Column(Modifier.fillMaxWidth().weight(1f, fill = false).verticalScroll(rememberScrollState()).padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(stringResource(R.string.profile_edit_section), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                NuphosAvatar(user, size = 56.dp)
                TextButton(onClick = onChoosePhoto, enabled = !busy) {
                    Text(if (user.avatar == null) stringResource(R.string.profile_edit_choose_photo) else stringResource(R.string.profile_edit_change_photo))
                }
                if (user.avatar != null) TextButton(onClick = onRemovePhoto, enabled = !busy) { Text(stringResource(R.string.profile_edit_remove_photo)) }
            }
            OutlinedTextField(name, { name = it }, label = { Text(stringResource(R.string.profile_name)) }, enabled = !busy, shape = NuphosRadius.button, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(username, { username = it }, label = { Text(stringResource(R.string.profile_username)) }, enabled = !busy, shape = NuphosRadius.button, modifier = Modifier.fillMaxWidth())
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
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
