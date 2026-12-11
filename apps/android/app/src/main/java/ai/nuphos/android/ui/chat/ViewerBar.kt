package ai.nuphos.android.ui.chat

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.outlined.KeyboardArrowRight
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ArrowDropDown
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material.icons.outlined.Share
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.dropShadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.NuphosTheme

/** The bar's corners, as on the desktop app. */
private val BAR_SHAPE = RoundedCornerShape(10.dp)
/** At most this wide, and [MARGIN] in from each side of a narrower screen. */
private val BAR_WIDTH = 600.dp
private val MARGIN = 12.dp
/** Between the bar's groups, where it is [ROOMY]. */
private val GAP = 8.dp
/**
 * A bar this wide holds every control: − and + beside the %, and Share beside Save. Narrower, as a
 * phone held upright is, − and + move to the top of the % menu, Share to the file menu, and the
 * groups close up, each button's own padding keeping them apart, so the file name has the room.
 */
private val ROOMY = 560.dp
/** Narrower than this, the count leaves the bar for the file menu, so the file name keeps its room. */
private val NAMED = 440.dp
/**
 * Narrower than this, as on a 320dp phone, the bar holds one button fewer, so the file name keeps some
 * room: a set keeps previous and next and leaves Save to the file menu, which always has it, and a
 * single image, with nowhere to go, gives up its greyed previous and next instead.
 */
private val COMPACT = 336.dp
/** Narrower still, as in a split screen, previous, next and the zoom leave the bar; swipes and pinches still do both. */
private val TIGHT = 264.dp

/** The page the bar is about: where it is in the set and, when known, its file name. */
@Immutable
internal data class ViewerPlace(val index: Int, val count: Int, val name: String?)

/**
 * Every control of the viewer in one bar under the image, so a thumb reaches them all in one place:
 * previous and next, the file's menu, the zoom, Save and Close. It is dark in either theme, as on the
 * desktop app. [zoom] and [export] are null for a video, which has neither.
 */
@Composable
internal fun ViewerBar(place: ViewerPlace, zoom: ViewerZoomState?, export: ImageExport?,
    onPrevious: () -> Unit, onNext: () -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier) {
    NuphosTheme(darkTheme = true) {
        BoxWithConstraints(modifier.fillMaxWidth().padding(bottom = 16.dp), contentAlignment = Alignment.Center) {
            val width = minOf(BAR_WIDTH, maxWidth - MARGIN * 2)
            val roomy = width >= ROOMY
            val tight = width < TIGHT
            // With one image there is nowhere to go, so previous and next stay, greyed, where there is room.
            val arrows = !tight && (place.count > 1 || width >= COMPACT)
            val saves = width >= COMPACT || !arrows
            val colors = MaterialTheme.colorScheme
            Surface(shape = BAR_SHAPE, color = colors.surfaceContainer, contentColor = colors.onSurface,
                border = BorderStroke(1.dp, colors.outlineVariant),
                modifier = Modifier.width(width)
                    .dropShadow(BAR_SHAPE, Shadow(radius = 50.dp, color = Color.Black.copy(alpha = .25f), spread = (-12).dp, offset = DpOffset(0.dp, 25.dp)))
                    .testTag("viewer-bar").semantics { isTraversalGroup = true }) {
                Row(Modifier.padding(4.dp), horizontalArrangement = Arrangement.spacedBy(if (roomy) GAP else 0.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (arrows) Row {
                        BarButton(Icons.AutoMirrored.Outlined.KeyboardArrowLeft, stringResource(R.string.chat_image_previous), enabled = place.count > 1, onClick = onPrevious)
                        BarButton(Icons.AutoMirrored.Outlined.KeyboardArrowRight, stringResource(R.string.chat_image_next), enabled = place.count > 1, onClick = onNext)
                    }
                    Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                        FileMenu(place, export, counted = width >= NAMED, roomy = roomy)
                    }
                    if (zoom != null && !tight) ZoomControls(zoom, roomy)
                    Row {
                        if (export != null) {
                            if (roomy) BarButton(Icons.Outlined.Share, stringResource(R.string.chat_image_share), enabled = !export.busy, onClick = export::share)
                            if (saves) BarButton(Icons.Outlined.FileDownload, stringResource(R.string.chat_image_save), enabled = !export.busy, onClick = export::save)
                        }
                        BarButton(Icons.Outlined.Close, stringResource(R.string.chat_image_close), onClick = onClose)
                    }
                }
            }
        }
    }
}

@Composable
private fun BarButton(icon: ImageVector, label: String, enabled: Boolean = true, onClick: () -> Unit) {
    IconButton(onClick = onClick, enabled = enabled,
        colors = IconButtonDefaults.iconButtonColors(contentColor = MaterialTheme.colorScheme.onSurface,
            disabledContentColor = MaterialTheme.colorScheme.onSurface.copy(alpha = .38f))) {
        Icon(icon, label)
    }
}

/**
 * The file's name and place in the set, opening what can be done with the file. Where the bar is too
 * narrow for both ([counted] false) the name keeps the room, and the count moves to the menu and to
 * what the button reads out; a file with no name always shows its count. Where the bar is not [roomy]
 * the menu also holds Share, which then has no button of its own.
 */
@Composable
private fun FileMenu(place: ViewerPlace, export: ImageExport?, counted: Boolean, roomy: Boolean) {
    var open by remember { mutableStateOf(false) }
    val count = "${place.index + 1} / ${place.count}"
    val name = place.name?.takeIf { it.isNotBlank() }
    val inBar = counted || name == null
    val label = stringResource(R.string.chat_image_file_options)
    val variant = MaterialTheme.colorScheme.onSurfaceVariant
    val text: @Composable RowScope.() -> Unit = {
        // The middle gives way first, so the start of the name and its extension both stay.
        if (name != null) Text(name, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
        if (name != null && inBar) Spacer(Modifier.width(6.dp))
        if (inBar) Text(count, maxLines = 1, color = if (name != null) variant else LocalContentColor.current)
    }
    if (export == null && name == null) {
        Row(Modifier.padding(horizontal = 12.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, content = text)
        return
    }
    Box {
        TextButton(onClick = { open = true },
            contentPadding = if (roomy) PaddingValues(start = 12.dp, end = 4.dp) else PaddingValues(start = 8.dp, end = 0.dp),
            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
            modifier = Modifier.semantics {
                liveRegion = LiveRegionMode.Polite
                if (!inBar) stateDescription = count
                onClick(label) { open = true; true }
            }) {
            text()
            Icon(Icons.Outlined.ArrowDropDown, null)
        }
        DropdownMenu(open, { open = false }) {
            if (name != null) {
                Column(Modifier.widthIn(max = 280.dp).padding(horizontal = 12.dp, vertical = 8.dp)) {
                    Text(name, color = variant, style = MaterialTheme.typography.labelMedium)
                    if (!inBar) Text(count, color = variant, style = MaterialTheme.typography.labelSmall)
                }
                HorizontalDivider()
            }
            if (export != null) {
                if (!roomy) MenuItem(Icons.Outlined.Share, stringResource(R.string.chat_image_share), enabled = !export.busy) { open = false; export.share() }
                MenuItem(Icons.Outlined.FileDownload, stringResource(R.string.chat_image_save), enabled = !export.busy) { open = false; export.save() }
            }
            if (name != null) {
                val context = LocalContext.current
                MenuItem(Icons.Outlined.ContentCopy, stringResource(R.string.chat_image_copy_name)) {
                    open = false
                    // The system confirms a copy itself.
                    (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText(name, name))
                }
            }
        }
    }
}

/** − and + go half again closer or further; the % menu also fits the image again or picks a preset. */
@Composable
private fun ZoomControls(zoom: ViewerZoomState, roomy: Boolean) {
    val level = zoom.level
    val fit = zoom.fit
    val zoomOut = stringResource(R.string.chat_image_zoom_out)
    val zoomIn = stringResource(R.string.chat_image_zoom_in)
    val description = stringResource(R.string.chat_image_zoom_level)
    val locale = LocalConfiguration.current.locales[0]
    val percent = ViewerZoom.percent(level, fit, locale)
    var open by remember { mutableStateOf(false) }
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (roomy) {
            BarButton(Icons.Outlined.Remove, zoomOut, enabled = ViewerZoom.zoomed(level)) { zoom.zoomOut() }
            BarButton(Icons.Outlined.Add, zoomIn, enabled = ViewerZoom.canZoomIn(level, fit)) { zoom.zoomIn() }
        }
        Box {
            TextButton(onClick = { open = true }, contentPadding = PaddingValues(start = if (roomy) 8.dp else 4.dp, end = 0.dp),
                colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
                // As wide as the % and its arrow, not a text button's usual 58dp, so the file name keeps the room.
                modifier = Modifier.widthIn(min = 48.dp).semantics { contentDescription = description; stateDescription = percent }) {
                Text(percent, maxLines = 1)
                Icon(Icons.Outlined.ArrowDropDown, null)
            }
            DropdownMenu(open, { open = false }) {
                if (!roomy) {
                    MenuItem(Icons.Outlined.Remove, zoomOut, enabled = ViewerZoom.zoomed(level)) { zoom.zoomOut() }
                    MenuItem(Icons.Outlined.Add, zoomIn, enabled = ViewerZoom.canZoomIn(level, fit)) { zoom.zoomIn() }
                    HorizontalDivider()
                }
                MenuItem(null, stringResource(R.string.chat_image_zoom_fit), checked = !ViewerZoom.zoomed(level)) { open = false; zoom.toFit() }
                ViewerZoom.presets(fit).forEach { preset ->
                    MenuItem(null, ViewerZoom.percent(preset, fit, locale), checked = ViewerZoom.at(level, preset)) { open = false; zoom.zoomTo(preset) }
                }
            }
        }
    }
}

@Composable
private fun MenuItem(icon: ImageVector?, label: String, enabled: Boolean = true, checked: Boolean = false, onClick: () -> Unit) {
    DropdownMenuItem(text = { Text(label) }, onClick = onClick, enabled = enabled,
        leadingIcon = icon?.let { { Icon(it, null) } },
        trailingIcon = if (checked) { { Icon(Icons.Outlined.Check, null) } } else null,
        modifier = Modifier.semantics { if (checked) selected = true })
}
