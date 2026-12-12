package ai.nuphos.android.ui.chat

import android.content.Context
import android.content.Intent
import android.content.res.Resources
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import ai.nuphos.android.R

/** Share and Save for the viewer's current image, and what the last of them said. */
@Stable
internal class ImageExport(
    private val context: Context,
    private val resources: Resources,
    private val scope: CoroutineScope,
    private val source: String,
    private val writer: State<ImageOriginalWriter>,
) {
    var busy by mutableStateOf(false)
        private set
    /** Read out as it changes: preparing, saved or failed. */
    var status by mutableStateOf<String?>(null)
        private set

    fun share() = export(share = true)
    fun save() = export(share = false)

    private fun export(share: Boolean) {
        busy = true
        status = resources.getString(R.string.chat_image_preparing)
        scope.launch {
            var prepared: ExportedImage? = null
            var handedOff = false
            try {
                val image = ImageExports.prepare(context, source, writer.value)
                prepared = image
                ensureActive()
                if (share) {
                    val title = resources.getString(R.string.chat_image_share)
                    context.startActivity(Intent.createChooser(ImageExports.shareIntent(context, image), title))
                    handedOff = true
                    status = null
                } else {
                    ImageExports.save(context, image)
                    status = resources.getString(R.string.chat_image_saved)
                }
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { status = resources.getString(R.string.chat_image_export_failed) }
            finally {
                // A receiver may read after the chooser closes; retain shared copies for bounded cleanup.
                if (!handedOff) prepared?.file?.delete()
                busy = false
            }
        }
    }
}

@Composable
internal fun rememberImageExport(source: String, writer: ImageOriginalWriter): ImageExport {
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val latest = rememberUpdatedState(writer)
    return remember(source, context, resources) { ImageExport(context, resources, scope, source, latest) }
}
