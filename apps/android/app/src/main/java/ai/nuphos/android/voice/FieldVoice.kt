package ai.nuphos.android.voice

import ai.nuphos.android.R
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.components.NuphosAlertDialog
import ai.nuphos.android.ui.components.NuphosDialogButton
import android.Manifest
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

/** A text field's voice input: its state, and what the field's microphone does. */
class FieldVoice(val input: VoiceInput, val start: () -> Unit)

/** Several fields on one page: one records at a time. */
class VoiceTurn {
    private var holder by mutableStateOf<VoiceInput?>(null)
    val free get() = holder?.active != true
    fun start(voice: FieldVoice) {
        if (!free) return
        holder = voice.input
        voice.start()
    }
    fun cancel() { holder?.cancel() }
}

/**
 * Voice input for the text field that [owner] identifies, with the access check, the microphone permission and the
 * failure dialog. It stops when the field, its owner, the account or the workspace goes away, when the app leaves the
 * screen, and when [enabled] turns false. [onText] takes the transcript, and answers whether the field kept it.
 */
@Composable
fun rememberFieldVoice(owner: Any?, teamId: String?, enabled: Boolean, accountId: String? = null, onText: (String) -> Boolean): FieldVoice {
    val store = LocalAgentStore.current
    val auth = LocalAuthSession.current
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val focusManager = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val injected = LocalVoiceServices.current
    val services = remember(context, injected) { injected ?: deviceVoiceServices(context) }
    val latestOnText by rememberUpdatedState(onText)
    val latestEnabled by rememberUpdatedState(enabled)
    val token = auth.token.orEmpty()
    val account = auth.user?.id
    val consentRevision = AiAccess.revision
    val voice = remember(owner, services, token, account, teamId, auth.generation, store.workspaceRevision, consentRevision) {
        val authGeneration = auth.generation
        val workspaceRevision = store.workspaceRevision
        fun current() = latestEnabled && token.isNotBlank() && account != null && teamId != null &&
            auth.token == token && auth.generation == authGeneration && auth.user?.id == account &&
            store.workspaceRevision == workspaceRevision && store.selectedTeam?.id == teamId &&
            AiAccess.allows(token) && (accountId == null || accountId == account)
        val access = VoiceAccess(token, teamId.orEmpty(), ::current,
            unauthorized = { if (current()) auth.signOut(NuphosApi.Failure.Unauthorized.message) })
        VoiceInput(services, scope, access) { latestOnText(it) }
    }
    var permissionTarget by remember { mutableStateOf<VoiceInput?>(null) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        permissionTarget?.permissionResult(granted)
        permissionTarget = null
    }
    fun record() {
        try {
            voice.awaitingPermission()
            if (services.microphonePermissionGranted()) voice.permissionResult(true)
            else if (permissionTarget == null) { permissionTarget = voice; permission.launch(Manifest.permission.RECORD_AUDIO) }
            else voice.cancel()
        } catch (_: Exception) { voice.cancel(); voice.error = resources.getString(R.string.composer_voice_start_failed) }
    }
    fun start() {
        if (voice.active || !enabled) return
        if (!voice.available) { voice.error = resources.getString(R.string.composer_voice_unavailable); return }
        focusManager.clearFocus()
        keyboard?.hide()
        voice.checkAccess(::record)
    }
    val view = LocalView.current
    val recording = voice.phase == VoiceInput.Phase.Recording
    // The fields of a page share the view: one that is not recording must not save or restore what another set.
    DisposableEffect(recording, view) {
        if (!recording) return@DisposableEffect onDispose {}
        val previous = view.keepScreenOn
        view.keepScreenOn = true
        onDispose { view.keepScreenOn = previous }
    }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(voice, lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_STOP) { voice.cancel() }
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); voice.cancel() }
    }
    LaunchedEffect(enabled) { if (!enabled) voice.cancel() }
    BackHandler(enabled = voice.active) { voice.cancel() }
    voice.error?.let { message ->
        NuphosAlertDialog(onDismissRequest = { voice.error = null }, title = { Text(stringResource(R.string.composer_voice_failed)) },
            text = { Column {
                Text(message)
                voice.pendingText?.let { words -> SelectionContainer { Text(words) } }
            } },
            confirmButton = {
                if (voice.pendingText != null) NuphosDialogButton(onClick = voice::retryText) { Text(stringResource(R.string.composer_add_to_draft)) }
                else NuphosDialogButton(onClick = { voice.error = null }) { Text(stringResource(R.string.composer_ok)) }
            },
            dismissButton = if (voice.pendingText != null) ({ NuphosDialogButton(onClick = voice::discardText) { Text(stringResource(R.string.composer_discard_transcript)) } }) else null)
    }
    return FieldVoice(voice, ::start)
}
