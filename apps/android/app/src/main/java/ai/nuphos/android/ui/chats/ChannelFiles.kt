package ai.nuphos.android.ui.chats

import ai.nuphos.android.ui.components.NuphosTextButton
import ai.nuphos.android.ui.components.NuphosSpinner
import androidx.compose.foundation.LocalIndication
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.Shape
import androidx.compose.runtime.getValue
import androidx.compose.runtime.SideEffect
import ai.nuphos.android.ui.components.AttachmentBadge
import ai.nuphos.android.ui.components.AttachmentRefState
import ai.nuphos.android.model.AttachmentRef
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.InsertDriveFile
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.nuphos.android.ui.chat.MarkdownAttachment
import ai.nuphos.android.ui.chat.isMarkdown
import ai.nuphos.android.data.TransferDownloadFile
import ai.nuphos.android.data.TransferDownloadGroup
import ai.nuphos.android.data.TransferDownloads
import ai.nuphos.android.data.isTransferGone
import ai.nuphos.android.model.TransferUpload
import ai.nuphos.android.ui.chat.ImageLoad
import ai.nuphos.android.ui.chat.MessageImageDecoder
import ai.nuphos.android.ui.chat.MessageImageLoader
import ai.nuphos.android.ui.chat.MessageImagePager
import ai.nuphos.android.ui.chat.MessageVideo
import ai.nuphos.android.ui.chat.imageLoad
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource

/** One file of a post, with the group it came from: each group keeps its own fresh links. */
internal data class PostFile(val groupId: String, val file: TransferDownloadFile) {
    /** The pager's and loader's handle for this file. */
    val key: String get() = "$groupId/${file.id}"
}

/** What a post's groups show, in posting order: one grid of images and videos, then other files. */
internal data class PostFiles(val media: List<PostFile>, val others: List<PostFile>) {
    val images: List<PostFile> get() = media.filter { it.file.isImage }
    /** A single image shows whole; anything more is a grid of squares. */
    val lone: PostFile? get() = media.singleOrNull()?.takeIf { it.file.isImage }

    companion object {
        fun of(groups: List<String>, loaded: Map<String, List<TransferDownloadFile>>): PostFiles {
            val files = groups.flatMap { group -> loaded[group].orEmpty().map { PostFile(group, it) } }
            val media = files.filter { it.file.isImage || it.file.isVideo }
            return PostFiles(media, files - media.toSet())
        }
    }
}

/**
 * What a post says about the files it can't show, as on iOS: by name with whether each is gone for good or,
 * when the post carried no names and nothing else shows, by the [reason] alone. Only a failed read offers a [retry].
 */
internal data class UnreadFiles(val named: List<Pair<String, Boolean>>, val reason: Boolean?, val retry: Boolean) {
    companion object {
        /** [unread] holds the groups that couldn't be read, and whether they are gone. With [emptyIsGone], a post whose groups read with no files at all has expired. */
        fun of(groups: List<TransferUpload>, loaded: Map<String, List<TransferDownloadFile>>, unread: Map<String, Boolean>, emptyIsGone: Boolean): UnreadFiles {
            val shows = loaded.values.any { it.isNotEmpty() }
            val missing = if (emptyIsGone && !shows) unread + loaded.mapValues { true } else unread
            val named = groups.flatMap { group -> missing[group.groupId]?.let { gone -> group.names.map { it to gone } }.orEmpty() }
            val reason = if (shows || missing.isEmpty() || groups.any { it.names.isNotEmpty() }) null else missing.values.all { it }
            return UnreadFiles(named, reason, retry = missing.containsValue(false))
        }
    }
}

private val TILE = 84.dp
private val GAP = 6.dp
private val LONE = 260.dp

/**
 * A post's file groups drawn as one, as on iOS: images and videos share one grid of squares and
 * one pager across every group; other files are chips below. A group that can't be read shows its
 * file names and why; it can be retried unless its files are expired or removed.
 */
@Composable
internal fun ChannelFiles(
    groups: List<TransferUpload>,
    mine: Boolean,
    loadGroup: suspend (String) -> TransferDownloadGroup,
    allowed: () -> Boolean,
    downloads: TransferDownloads,
    /** The message's references, when its words point at these files. */
    refs: AttachmentRefState? = null,
    /** Where these files' names start among [AttachmentRefState.names]. */
    refOffset: Int = 0,
    /** A chat's groups that read with no files have expired; elsewhere they show nothing, as on iOS. */
    emptyIsGone: Boolean = false,
    onLink: ((String) -> Unit)? = null,
) {
    if (groups.isEmpty()) return
    val ids = groups.map { it.groupId }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val directory = remember(ids) { File.createTempFile("transfer-", "", context.cacheDir).apply { delete(); mkdirs() } }
    val cached = remember(directory) { ConcurrentHashMap<String, File>() }
    DisposableEffect(directory) { onDispose { directory.deleteRecursively() } }
    val latestAllowed by rememberUpdatedState(allowed)
    val latestLoad by rememberUpdatedState(loadGroup)
    var loaded by remember(ids) { mutableStateOf<Map<String, List<TransferDownloadFile>>>(emptyMap()) }
    /** The groups that couldn't be read, and whether their files are gone for good. */
    var missing by remember(ids) { mutableStateOf<Map<String, Boolean>>(emptyMap()) }
    var loading by remember(ids) { mutableStateOf(true) }
    var retry by remember { mutableIntStateOf(0) }
    var failed by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf<String?>(null) }
    var pendingSave by remember { mutableStateOf<File?>(null) }
    var pager by remember(ids) { mutableIntStateOf(-1) }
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
    // Each group is read on its own, so one that is gone never hides the others. A retry doesn't read it again: it can't come back.
    LaunchedEffect(ids, retry) {
        loading = true
        val read = mutableMapOf<String, List<TransferDownloadFile>>()
        val unread = mutableMapOf<String, Boolean>()
        for (upload in groups) {
            val id = upload.groupId
            if (missing[id] == true) { unread[id] = true; continue }
            try {
                val group = latestLoad(id)
                check(latestAllowed())
                val inMessage = upload.inMessage.toMutableList()
                read[id] = group.readyFiles(id).filterNot { inMessage.remove(it.fileName.trim()) }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (error: Exception) { unread[id] = error.isTransferGone }
        }
        loaded = read; missing = unread; loading = false
    }
    suspend fun fresh(file: PostFile): TransferDownloadFile {
        check(latestAllowed())
        val remote = latestLoad(file.groupId).readyFiles(file.groupId).single { it.id == file.file.id }
        check(latestAllowed())
        return remote
    }
    val files = PostFiles.of(ids, loaded)
    val byKey = (files.media + files.others).associateBy { it.key }
    val loader: MessageImageLoader = remember(directory, retry, downloads, byKey.keys) {
        { key, edge ->
            try {
                val file = byKey[key] ?: error("Unknown file")
                val local = cached[key]?.takeIf { it.isFile } ?: run {
                    val remote = fresh(file)
                    withContext(Dispatchers.IO) {
                        val target = File.createTempFile("image-", ".preview", directory)
                        try {
                            target.outputStream().use { downloads.copy(remote, it) { latestAllowed() } }
                            cached[key] = target
                            target
                        } catch (error: Exception) { target.delete(); throw error }
                    }
                }
                check(latestAllowed())
                MessageImageDecoder.decodeFile(local, edge)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { null }
        }
    }
    fun download(file: PostFile) {
        busy = file.key
        failed = false
        scope.launch {
            var local: File? = null
            try {
                val remote = fresh(file)
                val destination = withContext(Dispatchers.IO) { File.createTempFile("save-", ".download", directory) }
                local = destination
                withContext(Dispatchers.IO) { destination.outputStream().use { downloads.copy(remote, it) { latestAllowed() } } }
                check(latestAllowed())
                pendingSave = local
                save.launch(file.file.safeName)
                local = null
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { failed = true }
            finally { local?.delete(); busy = null }
        }
    }
    val copying = remember(directory) { ConcurrentHashMap<String, Job>() }
    /**
     * Where a video plays from: the copy kept in this post's cache or, until that arrives, the file
     * itself, read as it plays, while the copy is fetched for the next time. Null when it can't be
     * read. With [again], the copy kept before is fetched anew.
     */
    suspend fun video(key: String, again: Boolean): MessageVideo? = try {
        val file = byKey[key] ?: error("Unknown file")
        if (again) { copying.remove(key)?.cancel(); cached.remove(key)?.delete() }
        val local = cached[key]?.takeIf { it.isFile }
        if (local != null) MessageVideo { it.setDataSource(local.absolutePath) }.takeIf { latestAllowed() }
        else {
            val remote = fresh(file)
            if (copying[key]?.isActive != true) copying[key] = scope.launch(Dispatchers.IO) {
                val target = File.createTempFile("video-", ".${file.file.fileName.substringAfterLast('.', "mp4")}", directory)
                try {
                    target.outputStream().use { downloads.copy(remote, it) { latestAllowed() } }
                    cached[key] = target
                } catch (_: Exception) { target.delete() }
            }
            MessageVideo { it.setDataSource(RangedVideo(downloads, remote) { latestAllowed() }) }
        }
    } catch (cancelled: CancellationException) { throw cancelled }
    catch (_: Exception) { null }
    // A video's tile wears its first frame, as on iOS: read from the copy the viewer keeps, or else just the start of the file.
    val frames: MessageImageLoader = remember(directory, retry, downloads, byKey.keys) {
        { key, edge ->
            try {
                val file = byKey[key.removeSuffix(FRAME)] ?: error("Unknown file")
                val remote = fresh(file)
                withContext(Dispatchers.IO) {
                    VideoFrames.first(cached[file.key]?.takeIf { it.isFile }, { RangedVideo(downloads, remote) { latestAllowed() } }, edge)
                }?.takeIf { latestAllowed() }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { null }
        }
    }
    val idle = busy == null && pendingSave == null
    // A file's reference is that of its name in its upload, so a group that can't be read doesn't renumber the rest.
    val refByKey = remember(refs, files) {
        if (refs == null) return@remember emptyMap()
        var index = refOffset
        buildMap {
            groups.forEach { group ->
                val unclaimed = loaded[group.groupId].orEmpty().toMutableList()
                group.names.forEach { name ->
                    val file = unclaimed.firstOrNull { it.fileName == name }
                    val ref = refs.refs.getOrNull(index++)
                    if (file != null) {
                        unclaimed -= file
                        if (ref != null) put(PostFile(group.groupId, file).key, ref)
                    }
                }
            }
        }
    }
    Column(horizontalAlignment = if (mine) Alignment.End else Alignment.Start, verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.testTag("channel-files")) {
        val lone = files.lone
        if (lone != null) LoneImage(lone, loader, mine, refs, refByKey[lone.key]) { pager = 0 }
        else if (files.media.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(GAP)) {
                files.media.chunked(3).forEach { row ->
                    Row(horizontalArrangement = Arrangement.spacedBy(GAP)) {
                        row.forEach { file ->
                            // A video opens in the viewer with the post's images, as on iOS.
                            Tile(file, loader, frames, busy == file.key, refs, refByKey[file.key]) { if (idle) pager = files.media.indexOf(file) }
                        }
                    }
                }
            }
        }
        var reading by remember(ids) { mutableStateOf<PostFile?>(null) }
        files.others.forEach { file ->
            Chip(file.file.fileName, busy == file.key, enabled = idle, opens = file.file.isMarkdown) {
                if (file.file.isMarkdown) reading = file else download(file)
            }
        }
        reading?.let { file ->
            if (file.key in byKey && latestAllowed()) {
                MarkdownAttachment(file.file, downloads, { fresh(file) }, { latestAllowed() }, onLink,
                    close = { reading = null }, save = { reading = null; if (idle) download(file) })
            }
        }
        val unread = if (loading) null else UnreadFiles.of(groups, loaded, missing, emptyIsGone)
        unread?.named?.forEach { (name, gone) -> Chip(name, busy = false, enabled = false, note = unreadReason(gone)) {} }
        unread?.reason?.let { gone -> Text(unreadReason(gone), color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall) }
        if (failed) Text(stringResource(R.string.chats_file_save_failed), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        if (unread?.retry == true) NuphosTextButton(enabled = idle, onClick = { failed = false; retry++ }) { Text(stringResource(R.string.chats_retry_attachments)) }
    }
    if (pager >= 0 && files.media.isNotEmpty()) {
        val media = files.media.map { it.key }
        MessageImagePager(media, pager.coerceAtMost(media.lastIndex), loader = loader, names = files.media.map { it.file.fileName },
            videos = files.media.filter { it.file.isVideo }.map { it.key }.toSet(),
            videoLoader = ::video,
            onSaveVideo = { key -> byKey[key]?.let { if (idle) download(it) } },
            originalWriter = { key, destination ->
                val file = byKey[key] ?: error("Unknown file")
                val remote = fresh(file)
                destination.outputStream().use { downloads.copy(remote, it) { latestAllowed() } }
                check(latestAllowed())
                remote.safeName
            }, onDismiss = { pager = -1 })
    }
}

@Composable
private fun LoneImage(file: PostFile, loader: MessageImageLoader, mine: Boolean, refs: AttachmentRefState?, ref: AttachmentRef?, onOpen: () -> Unit) {
    val load by imageLoad(file.key, 1024, loader)
    val shape = RoundedCornerShape(10.dp)
    Referenced(refs, ref, load, onOpen)
    // The frame takes the image's shape, with its longer side at LONE, so there's no empty band around a wide one.
    Box(Modifier.widthIn(max = LONE), contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
        val open = Modifier.clip(shape).tileEdge(shape)
            .clickable(refs?.let { state -> ref?.let(state::presses) }, LocalIndication.current, onClickLabel = stringResource(R.string.chats_file_open, file.file.fileName), onClick = onOpen)
        when (val result = load) {
            is ImageLoad.Ready -> {
                val ratio = result.bitmap.width.toFloat() / result.bitmap.height.coerceAtLeast(1)
                Image(result.bitmap, file.file.fileName, open.then(
                    if (ratio >= 1f) Modifier.width(LONE).aspectRatio(ratio) else Modifier.height(LONE).aspectRatio(ratio)),
                    contentScale = ContentScale.Fit)
            }
            else -> Box(open.size(LONE * 0.75f, LONE).background(MaterialTheme.colorScheme.surfaceContainerHigh))
        }
        if (ref != null && refs != null && ref in refs.referenced) AttachmentBadge(ref.number, Modifier.align(Alignment.TopStart))
    }
}

private const val FRAME = "#frame"

@Composable
private fun Tile(file: PostFile, loader: MessageImageLoader, frames: MessageImageLoader, busy: Boolean, refs: AttachmentRefState?, ref: AttachmentRef?, onOpen: () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Box(Modifier.size(TILE).clip(shape).background(if (file.file.isVideo) Color.Black else MaterialTheme.colorScheme.surfaceContainerHigh)
        .tileEdge(shape)
        .clickable(refs?.let { state -> ref?.let(state::presses) }, LocalIndication.current, onClickLabel = stringResource(R.string.chats_file_open, file.file.fileName), onClick = onOpen)
        .semantics { contentDescription = file.file.fileName }, contentAlignment = Alignment.Center) {
        val load by imageLoad(if (file.file.isImage) file.key else file.key + FRAME, 256, if (file.file.isImage) loader else frames)
        Referenced(refs, ref, load, onOpen)
        (load as? ImageLoad.Ready)?.let { Image(it.bitmap, null, Modifier.fillMaxSize().testTag(if (file.file.isVideo) "video-frame" else "image-thumb"), contentScale = ContentScale.Crop) }
        if (busy) NuphosSpinner(Modifier.size(20.dp))
        else if (file.file.isVideo) Box(Modifier.size(28.dp).background(Color.Black.copy(alpha = .6f), CircleShape), contentAlignment = Alignment.Center) {
            Icon(Icons.Outlined.PlayArrow, null, Modifier.size(16.dp), tint = Color.White)
        }
        if (ref != null && refs != null && ref in refs.referenced) AttachmentBadge(ref.number, Modifier.align(Alignment.TopStart))
    }
}

/** A tile has no border, but a hairline on dark, where its picture can melt into the page. */
@Composable
private fun Modifier.tileEdge(shape: Shape): Modifier =
    if (MaterialTheme.colorScheme.surface.luminance() < 0.5f) border(Dp.Hairline, MaterialTheme.colorScheme.surfaceContainerHigh, shape) else this

/** Hands a tile's picture and its viewer to the chip that points at it. */
@Composable
private fun Referenced(refs: AttachmentRefState?, ref: AttachmentRef?, load: ImageLoad, onOpen: () -> Unit) {
    if (refs == null || ref == null) return
    val open by rememberUpdatedState(onOpen)
    SideEffect {
        (load as? ImageLoad.Ready)?.let { refs.thumbnails[ref] = it.bitmap }
        refs.offer(ref) { open() }
    }
}

@Composable
private fun unreadReason(gone: Boolean) = stringResource(if (gone) R.string.composer_attachments_expired else R.string.entity_unavailable)

/** A file by name. [note] is a muted line under it, such as why it can't be read. */
@Composable
private fun Chip(name: String, busy: Boolean, enabled: Boolean, opens: Boolean = false, note: String? = null, onClick: () -> Unit) {
    Row(Modifier.clip(RoundedCornerShape(12.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh)
        .clickable(enabled = enabled, onClickLabel = stringResource(
            if (opens) R.string.chats_file_open else R.string.chats_file_save, name,
        ), onClick = onClick).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (busy) NuphosSpinner(Modifier.size(16.dp))
        else Icon(Icons.Outlined.InsertDriveFile, null, Modifier.size(18.dp))
        Column {
            Text(name, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            if (note != null) Text(note, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}
