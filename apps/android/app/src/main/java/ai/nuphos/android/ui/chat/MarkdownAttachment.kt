package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import ai.nuphos.android.data.TransferDownloadFile
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.data.isTransferGone
import ai.nuphos.android.ui.components.MarkdownText
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.foundation.background
import ai.nuphos.android.ui.theme.NuphosTheme
import ai.nuphos.android.ui.components.NuphosIconButton
import ai.nuphos.android.ui.components.NuphosSpinner
import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosTopBar
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import ai.nuphos.android.ui.theme.LocalDarkTheme
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.URI
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal val TransferDownloadFile.isMarkdown: Boolean
    get() = !isImage && !isVideo && fileName.endsWith(".md", ignoreCase = true)

internal fun isDocumentWebLink(raw: String): Boolean = runCatching {
    val uri = URI(raw)
    !uri.host.isNullOrEmpty() && uri.scheme?.lowercase() in setOf("http", "https")
}.getOrDefault(false)

internal const val PREVIEW_LIMIT = 32 * 1024

internal class PreviewBuffer : ByteArrayOutputStream() {
    var exceeded = false
        private set

    override fun write(bytes: ByteArray, offset: Int, length: Int) {
        if (length > PREVIEW_LIMIT - count) {
            exceeded = true
            throw IOException("Preview limit exceeded")
        }
        super.write(bytes, offset, length)
    }

    fun decode(): String = buf.decodeToString(0, count, throwOnInvalidSequence = true).removePrefix("\uFEFF")
}

@Composable
internal fun MarkdownAttachment(
    file: TransferDownloadFile,
    downloads: TransferDownloads,
    fresh: suspend () -> TransferDownloadFile,
    allowed: () -> Boolean,
    onLink: ((String) -> Unit)?,
    close: () -> Unit,
    save: () -> Unit,
) {
    if (!allowed()) return
    val handler = LocalUriHandler.current
    var attempt by remember(file.id) { mutableIntStateOf(0) }
    var body by remember(file.id) { mutableStateOf<String?>(null) }
    var error by remember(file.id) { mutableIntStateOf(0) }
    LaunchedEffect(file.id, attempt) {
        val buffer = PreviewBuffer()
        try {
            val remote = fresh()
            if ((remote.size ?: 0L) > PREVIEW_LIMIT) {
                error = R.string.md_unavailable
                return@LaunchedEffect
            }
            val text = withContext(Dispatchers.IO) {
                downloads.copy(remote, buffer, allowed)
                buffer.decode()
            }
            if (allowed()) body = text
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Exception) {
            error = when {
                buffer.exceeded || failure is java.nio.charset.CharacterCodingException -> R.string.md_unavailable
                failure.isTransferGone -> R.string.composer_attachments_expired
                else -> R.string.composer_attachments_unavailable
            }
        }
    }
    // Gone for good: neither a retry nor a save can read it.
    val gone = error == R.string.composer_attachments_expired
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        val view = LocalView.current
        val window = (view.parent as? DialogWindowProvider)?.window
        val dark = LocalDarkTheme.current
        SideEffect {
            window?.let {
                WindowCompat.getInsetsController(it, view).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
        }
        Column(Modifier.fillMaxSize().background(NuphosTheme.colors.canvas).navigationBarsPadding()) {
            NuphosTopBar(
                title = file.fileName,
                onBack = close,
                backContentDescription = stringResource(R.string.shell_close),
                actions = {
                    if (!gone) NuphosIconButton(save, stringResource(R.string.chats_file_save, file.fileName)) { tint ->
                        Icon(Icons.Outlined.FileDownload, null, tint = tint)
                    }
                },
            )
            val text = body
            if (!text.isNullOrBlank()) {
                MarkdownText(text, Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                    selectable = true, attachmentDocument = true, onLink = { url ->
                        if (allowed() && isDocumentWebLink(url)) {
                            if (onLink != null) { close(); onLink(url) }
                            else try { handler.openUri(url) } catch (_: IllegalArgumentException) { }
                        }
                    })
            } else Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    when {
                        error != 0 -> {
                            Text(stringResource(error), color = NuphosTheme.colors.textPrimary)
                            if (error == R.string.composer_attachments_unavailable) {
                                NuphosTextButton(onClick = { error = 0; attempt++ }) { Text(stringResource(R.string.chats_members_retry)) }
                            }
                            if (!gone) NuphosTextButton(onClick = save) { Text(stringResource(R.string.chats_file_save, file.fileName)) }
                        }
                        text != null -> Text(stringResource(R.string.md_empty), color = NuphosTheme.colors.textPrimary)
                        else -> NuphosSpinner()
                    }
                }
            }
        }
    }
}
