package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.InsertDriveFile
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import ai.nuphos.android.data.TransferDownloadFile
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.data.isTransferGone
import ai.nuphos.android.model.TransferUpload
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/** Sent uploads resolve through the same team-scoped API as iOS; credentials never reach storage. */
@Composable
internal fun TransferCard(
    attachment: TransferUpload,
    loadGroup: suspend () -> TransferDownloadGroup,
    canAccess: Boolean,
    allowed: () -> Boolean,
    downloads: TransferDownloads = remember { TransferDownloads() },
    compact: Boolean = false,
    onLink: ((String) -> Unit)? = null,
) {
    if (!canAccess) {
        Text(stringResource(R.string.composer_attachments_unavailable), style = MaterialTheme.typography.bodySmall)
        return
    }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val directory = remember(attachment.groupId) { File.createTempFile("transfer-", "", context.cacheDir).apply { delete(); mkdirs() } }
    val cached = remember(directory) { ConcurrentHashMap<String, File>() }
    DisposableEffect(directory) { onDispose { directory.deleteRecursively() } }
    val latestAllowed by rememberUpdatedState(allowed)
    val latestLoad by rememberUpdatedState(loadGroup)
    var files by remember(attachment.groupId) { mutableStateOf<List<TransferDownloadFile>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var unavailable by remember { mutableStateOf(false) }
    var gone by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    var busy by remember { mutableStateOf<String?>(null) }
    var pendingSave by remember { mutableStateOf<File?>(null) }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val file = pendingSave
        pendingSave = null
        if (file != null) scope.launch {
            try {
                if (uri != null && latestAllowed()) withContext(Dispatchers.IO) {
                    context.contentResolver.openOutputStream(uri)?.use { output ->
                        file.inputStream().use { input ->
                            val buffer = ByteArray(8192)
                            while (true) {
                                ensureActive()
                                check(latestAllowed())
                                val count = input.read(buffer)
                                if (count < 0) break
                                output.write(buffer, 0, count)
                            }
                        }
                    } ?: error("Save unavailable")
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { failed = true }
            finally { file.delete() }
        }
    }
    LaunchedEffect(attachment.groupId, retry) {
        loading = true
        unavailable = false
        gone = false
        try {
            val group = latestLoad()
            check(latestAllowed())
            files = group.readyFiles(attachment.groupId)
        } catch (cancelled: CancellationException) { throw cancelled }
        catch (error: Exception) { files = emptyList(); unavailable = true; gone = error.isTransferGone }
        finally { loading = false }
    }
    suspend fun fresh(fileId: String): TransferDownloadFile {
        check(latestAllowed())
        val file = latestLoad().readyFiles(attachment.groupId).single { it.id == fileId }
        check(latestAllowed())
        return file
    }
    val imageLoader: MessageImageLoader = remember(directory, retry, downloads) {
        { id, edge ->
            try {
                check(latestAllowed())
                // A copy already on disk is decoded again without re-signing its link.
                val local = cached[id]?.takeIf { it.isFile } ?: withContext(Dispatchers.IO) {
                    val remote = fresh(id)
                    val file = File.createTempFile("image-", ".preview", directory)
                    try {
                        file.outputStream().use { downloads.copy(remote, it) { latestAllowed() } }
                        cached[id] = file
                        file
                    } catch (error: Exception) { file.delete(); throw error }
                }
                check(latestAllowed())
                MessageImageDecoder.decodeFile(local, edge)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { null }
        }
    }
    // Read, with no files in it: nothing to draw, as on iOS.
    if (!loading && !unavailable && files.isEmpty()) return
    Surface(shape = MaterialTheme.shapes.medium, color = MaterialTheme.colorScheme.surfaceContainer) {
        Column(Modifier.padding(if (compact) 4.dp else 12.dp).widthIn(max = 300.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (!compact) Text(stringResource(R.string.composer_attachments), style = MaterialTheme.typography.labelMedium)
            if (loading || unavailable) attachment.names.forEach { Text(it, style = MaterialTheme.typography.bodySmall) }
            if (loading) Text(stringResource(R.string.composer_loading_attachments), style = MaterialTheme.typography.bodySmall)
            val pictures = files.filter { it.isImage }
            if (pictures.isNotEmpty()) MessageImages(pictures.map { it.id }, "transfer.${attachment.groupId}", imageLoader, names = pictures.map { it.fileName },
                originalWriter = { id, destination ->
                    val remote = fresh(id)
                    destination.outputStream().use { downloads.copy(remote, it) { latestAllowed() } }
                    check(latestAllowed())
                    remote.safeName
                })
            files.forEach { file ->
                if (!compact && !file.isMarkdown) Text(file.fileName, style = MaterialTheme.typography.bodySmall)
                val saveLabel = stringResource(R.string.composer_save_file, file.fileName)
                val idle = busy == null && pendingSave == null
                val download: () -> Unit = {
                    busy = file.id
                    failed = false
                    scope.launch {
                        var local: File? = null
                        try {
                            val remote = fresh(file.id)
                            val destination = withContext(Dispatchers.IO) { File.createTempFile("save-", ".download", directory) }
                            local = destination
                            withContext(Dispatchers.IO) { destination.outputStream().use { downloads.copy(remote, it) { latestAllowed() } } }
                            check(latestAllowed())
                            pendingSave = local
                            save.launch(file.safeName)
                            local = null
                        } catch (cancelled: CancellationException) { throw cancelled }
                        catch (_: Exception) { failed = true }
                        finally { local?.delete(); busy = null }
                    }
                }
                var reading by remember(attachment.groupId, file.id) { mutableStateOf(false) }
                if (reading && latestAllowed()) {
                    MarkdownAttachment(file, downloads, { fresh(file.id) }, { latestAllowed() }, onLink,
                        close = { reading = false }, save = { reading = false; if (idle) download() })
                }
                NuphosTextButton(modifier = Modifier.semantics {
                    if (!file.isMarkdown) contentDescription = saveLabel
                }, enabled = idle, onClick = { if (file.isMarkdown) reading = true else download() }) {
                    if (compact) Icon(Icons.Outlined.InsertDriveFile, null, modifier = Modifier.size(18.dp).padding(end = 4.dp))
                    Text(if (busy == file.id) stringResource(R.string.composer_downloading) else if (compact || file.isMarkdown) file.fileName else saveLabel)
                }
            }
            if (unavailable) Text(stringResource(if (gone) R.string.composer_attachments_expired else R.string.entity_unavailable), style = MaterialTheme.typography.bodySmall)
            if (failed) Text(stringResource(R.string.composer_save_failed), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            if ((unavailable && !gone) || failed) NuphosTextButton(enabled = !loading && busy == null, onClick = { failed = false; retry++ }) { Text(stringResource(R.string.composer_retry_attachments)) }
        }
    }
}
