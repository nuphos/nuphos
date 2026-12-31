package ai.nuphos.android.ui.chat

import ai.nuphos.android.ui.components.NuphosTextButton
import androidx.compose.foundation.LocalIndication
import ai.nuphos.android.ui.components.AttachmentBadge
import ai.nuphos.android.ui.components.AttachmentRefState
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64InputStream
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionOnScreen
import androidx.compose.ui.semantics.*
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.toSize
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.InputStream
import java.io.IOException
import java.io.File
import java.util.Collections
import java.util.WeakHashMap
import ai.nuphos.android.R
import androidx.compose.ui.res.stringResource

internal typealias MessageImageLoader = suspend (String, Int) -> ImageBitmap?
/** Where a video plays from: a copy on the phone or, while that is fetched, the file itself, read as it plays. */
internal fun interface MessageVideo { fun into(player: android.media.MediaPlayer) }

/**
 * Where the viewer plays a video from, or null when it can't be read. With `again`, a copy kept
 * from before is dropped and read anew: it may be the file that failed.
 */
internal typealias MessageVideoLoader = suspend (key: String, again: Boolean) -> MessageVideo?
internal val inlineImageLoader: MessageImageLoader = { source, edge -> MessageImageDecoder.decode(source, edge) }

/** No URL fetching: conversation File parts currently contain inline data images.
 * Decode one page at a time off the main thread; thumbnails use a smaller budget.
 */
internal object MessageImageDecoder {
    private const val MAX_ENCODED = 16 * 1024 * 1024
    /** Each decoded image's size before it was sampled down, so the viewer can say how close it is. */
    private val sources = Collections.synchronizedMap(WeakHashMap<ImageBitmap, IntSize>())

    /** The size [bitmap] was decoded from, when this decoder made it. */
    fun sourceSize(bitmap: ImageBitmap): IntSize? = sources[bitmap]

    private fun Bitmap.from(bounds: BitmapFactory.Options): ImageBitmap =
        asImageBitmap().also { sources[it] = IntSize(bounds.outWidth, bounds.outHeight) }
    private val supportedMimeTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif")
    private val header = Regex("data:image/(png|jpeg|jpg|webp|gif);base64", RegexOption.IGNORE_CASE)

    fun decodeFile(file: File, edge: Int): ImageBitmap? = try {
        if (edge !in 1..2048) null else {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, bounds)
            if (bounds.outWidth !in 1..100_000 || bounds.outHeight !in 1..100_000 ||
                bounds.outWidth.toLong() * bounds.outHeight > 50_000_000L || bounds.outMimeType !in supportedMimeTypes) null
            else {
                var sample = 1
                while ((bounds.outWidth.toLong() + sample - 1) / sample > edge ||
                    (bounds.outHeight.toLong() + sample - 1) / sample > edge) sample *= 2
                BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })?.from(bounds)
            }
        }
    } catch (_: OutOfMemoryError) { null }

    fun decode(source: String, edge: Int): ImageBitmap? {
        if (source.length > MAX_ENCODED || edge !in 1..2048) return null
        val comma = source.indexOf(',')
        if (comma !in 1..80 || !header.matches(source.substring(0, comma))) return null
        return try {
            // Read only the base64 range without copying the multi-megabyte String.
            val input = object : InputStream() {
                var position = comma + 1
                override fun read(): Int = if (position >= source.length) -1 else {
                    val char = source[position++]
                    if (char.code > 127) throw IOException("Invalid base64 character")
                    char.code
                }
                override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
                    if (length == 0) return 0
                    if (position >= source.length) return -1
                    val count = minOf(length, source.length - position)
                    repeat(count) { buffer[offset + it] = read().toByte() }
                    return count
                }
            }
            val bytes = ByteArray(((source.length - comma - 1).toLong() * 3 / 4 + 3).toInt())
            var count = 0
            Base64InputStream(input, Base64.DEFAULT).use { decoded ->
                while (count < bytes.size) {
                    val read = decoded.read(bytes, count, bytes.size - count)
                    if (read < 0) break
                    count += read
                }
            }
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, count, bounds)
            if (bounds.outWidth !in 1..100_000 || bounds.outHeight !in 1..100_000) return null
            if (bounds.outWidth.toLong() * bounds.outHeight > 50_000_000L ||
                bounds.outMimeType !in supportedMimeTypes) return null
            var sample = 1
            while ((bounds.outWidth.toLong() + sample - 1) / sample > edge ||
                (bounds.outHeight.toLong() + sample - 1) / sample > edge) sample *= 2
            BitmapFactory.decodeByteArray(bytes, 0, count,
                BitmapFactory.Options().apply { inSampleSize = sample })?.from(bounds)
        } catch (_: IllegalArgumentException) { null }
        catch (_: IOException) { null }
        catch (_: OutOfMemoryError) { null }
    }
}

private val imageDecodeDispatcher = Dispatchers.Default.limitedParallelism(1)

internal sealed interface ImageLoad {
    data object Loading : ImageLoad
    data object Unavailable : ImageLoad
    data class Ready(val bitmap: ImageBitmap) : ImageLoad
}

@Composable
internal fun imageLoad(source: String, edge: Int, loader: MessageImageLoader): State<ImageLoad> = produceState<ImageLoad>(ImageLoad.Loading, source, edge, loader) {
    value = ImageLoad.Loading
    value = withContext(imageDecodeDispatcher) {
        loader(source, edge)?.let(ImageLoad::Ready) ?: ImageLoad.Unavailable
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MessageImages(images: List<String>, messageId: String, loader: MessageImageLoader = inlineImageLoader, originalWriter: ImageOriginalWriter = ImageExports::writeInline, alignEnd: Boolean = false,
    /** Each image's file name where it is known, at the same index, for the viewer's bar. */
    names: List<String?> = emptyList(),
    /** The message's references; these images are the first of [AttachmentRefState.names]. */
    refs: AttachmentRefState? = null) {
    // Save only the selected index, never duplicate base64 in saved instance state.
    var selected by rememberSaveable(messageId) { mutableIntStateOf(-1) }
    // Where each thumbnail is and what it shows, for the viewer to grow out of and shrink back into.
    val openers = remember(messageId) { ViewerOpeners() }
    // A chip opens its image even where the image has no thumbnail of its own (past the fourth).
    if (refs != null) SideEffect {
        refs.refs.take(images.size).forEachIndexed { index, ref ->
            if (ref != null) refs.offer(ref) { selected = index }
        }
    }
    // A row while they fit, then the next line: more than fit must never push the message off screen.
    if (images.isNotEmpty()) FlowRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp, if (alignEnd) Alignment.End else Alignment.Start),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        images.take(4).forEachIndexed { index, source ->
            val load by imageLoad(source, 256, loader)
            SideEffect { openers.show(index, (load as? ImageLoad.Ready)?.bitmap) }
            DisposableEffect(openers, index) { onDispose { openers.forget(index) } }
            val ref = refs?.refs?.getOrNull(index)
            if (ref != null) SideEffect {
                (load as? ImageLoad.Ready)?.let { refs.thumbnails[ref] = it.bitmap }
            }
            Box(Modifier.size(84.dp)
                .onGloballyPositioned { openers.place(index, Rect(it.positionOnScreen(), it.size.toSize())) }
                .clip(RoundedCornerShape(10.dp))
                .background(MaterialTheme.colorScheme.surfaceContainer)
                .clickable(ref?.let(refs::presses), LocalIndication.current, onClickLabel = stringResource(R.string.chat_image_open_position, index + 1, images.size)) { selected = index },
                contentAlignment = Alignment.Center) {
                when (val result = load) {
                    is ImageLoad.Ready -> Image(result.bitmap, stringResource(R.string.chat_image_position, index + 1, images.size),
                        Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                    ImageLoad.Loading -> Text(stringResource(R.string.chat_image_loading), style = MaterialTheme.typography.labelSmall)
                    ImageLoad.Unavailable -> Text(stringResource(R.string.chat_image_unavailable), style = MaterialTheme.typography.labelSmall)
                }
                if (ref != null && ref in refs.referenced) AttachmentBadge(ref.number, Modifier.align(Alignment.TopStart))
                if (index == 3 && images.size > 4) Text("+${images.size - 4}", color = Color.White,
                    modifier = Modifier.align(Alignment.BottomEnd).background(Color.Black.copy(alpha = .7f)).padding(6.dp))
            }
        }
    }
    if (selected >= 0 && images.isNotEmpty()) {
        MessageImagePager(images, selected.coerceAtMost(images.lastIndex), { selected = it }, loader, originalWriter = originalWriter, names = names,
            openers = openers, onDismiss = { selected = -1 })
    }
}

private sealed interface VideoLoad {
    data object Loading : VideoLoad
    data object Failed : VideoLoad
    /** [attempt]: which try found it, so a source from an earlier try (perhaps since deleted) is never played. */
    data class Ready(val video: MessageVideo, val attempt: Int) : VideoLoad
}

/**
 * A video in the viewer, as on iOS: read as it plays when its page shows, waiting with its controls rather
 * than playing on its own, and stopped when the page goes. One that can't load says so and retries.
 */
@Composable
internal fun VideoPage(source: String, index: Int, count: Int, loader: MessageVideoLoader, onSave: (() -> Unit)?) {
    var attempt by remember(source) { mutableIntStateOf(0) }
    var broken by remember(source, attempt) { mutableStateOf(false) }
    var prepared by remember(source, attempt) { mutableStateOf(false) }
    val load by produceState<VideoLoad>(VideoLoad.Loading, source, attempt) {
        value = VideoLoad.Loading
        // Trying again fetches anew, so a file that wouldn't play isn't the one played again.
        value = loader(source, attempt > 0)?.let { VideoLoad.Ready(it, attempt) } ?: VideoLoad.Failed
    }
    val position = stringResource(R.string.chat_video_position, index + 1, count)
    val readyToPlay = stringResource(R.string.chat_video_ready)
    val failed = load == VideoLoad.Failed || broken
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth().semantics {
            contentDescription = position
            if (prepared && !broken) stateDescription = readyToPlay
        }, contentAlignment = Alignment.Center) {
            val ready = (load as? VideoLoad.Ready)?.takeIf { it.attempt == attempt }
            when {
                load == VideoLoad.Loading || (load is VideoLoad.Ready && ready == null) -> ViewerNote {
                    Text(stringResource(R.string.chat_video_loading), Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
                }
                failed -> ViewerNote {
                    NuphosTextButton(onClick = { attempt++ }, modifier = androidx.compose.ui.Modifier.semantics { this.testTag = "video-retry" },
                        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface)) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(androidx.compose.material.icons.Icons.Outlined.Refresh, null)
                            Text(stringResource(R.string.chat_video_load_failed))
                        }
                    }
                }
                ready != null -> key(ready) { androidx.compose.ui.viewinterop.AndroidView(
                    factory = { context -> VideoSurface(context, ready.video, onPrepared = { prepared = true }, onError = { broken = true }) },
                    onRelease = { it.release() },
                    modifier = Modifier.fillMaxSize().semantics { this.testTag = "video-player" },
                ) }
            }
        }
        if (onSave != null && !failed) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            ViewerNote { NuphosTextButton(onClick = onSave) { Text(stringResource(R.string.chat_video_save)) } }
        }
    }
}
