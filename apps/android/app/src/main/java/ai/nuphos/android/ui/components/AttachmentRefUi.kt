package ai.nuphos.android.ui.components

import ai.nuphos.android.R
import ai.nuphos.android.model.AttachmentRef
import ai.nuphos.android.model.RefKind
import ai.nuphos.android.model.RefPiece
import ai.nuphos.android.model.numberAttachments
import ai.nuphos.android.model.splitAttachmentRefs
import ai.nuphos.android.ui.theme.IosText
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Image as ImageIcon
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * One message's attachment references, shared by the chips in its words and the tiles they point at:
 * a tile gives its thumbnail and how to open it, and a press lights up both.
 */
@Stable
internal class AttachmentRefState(val names: List<String?>, text: String) {
    /** Each name's reference, at its index. */
    val refs: List<AttachmentRef?> = numberAttachments(names)
    /** Those the words point at. */
    val referenced: List<AttachmentRef> = splitAttachmentRefs(text, refs.filterNotNull())
        .filterIsInstance<RefPiece.Token>().map { it.ref }.distinct()
    val thumbnails = mutableStateMapOf<AttachmentRef, ImageBitmap>()
    val openers = mutableStateMapOf<AttachmentRef, () -> Unit>()
    private val presses = mutableMapOf<AttachmentRef, MutableInteractionSource>()
    fun presses(ref: AttachmentRef) = presses.getOrPut(ref) { MutableInteractionSource() }
}

@Composable
internal fun rememberAttachmentRefs(names: List<String?>, text: String): AttachmentRefState =
    remember(names, text) { AttachmentRefState(names, text) }

/** The words with each referenced token as an inline chip; a copy still carries the token as typed. */
internal fun AttachmentRefState.annotate(text: String): AnnotatedString = buildAnnotatedString {
    splitAttachmentRefs(text, referenced).forEach {
        when (it) {
            is RefPiece.Words -> append(it.text)
            is RefPiece.Token -> appendInlineContent(it.ref.href, it.raw)
        }
    }
}

/** A chip for each referenced attachment, keyed by [AttachmentRef.href]. */
@Composable
internal fun attachmentChips(state: AttachmentRefState, fill: Color): Map<String, InlineTextContent> {
    if (state.referenced.isEmpty()) return emptyMap()
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return state.referenced.associate { ref ->
        val label = stringResource(if (ref.kind == RefKind.Image) R.string.attachment_ref_image else R.string.attachment_ref_video, ref.number)
        // 4 before the 14 thumbnail, 4 after it, 6 after the words.
        val width = with(density) { measurer.measure(label, IosText.footnote, maxLines = 1).size.width.toDp() } + 29.dp
        ref.href to InlineTextContent(
            with(density) { Placeholder(width.toSp(), 20.dp.toSp(), PlaceholderVerticalAlign.Center) },
        ) { AttachmentChip(state, ref, label, fill) }
    }
}

@Composable
private fun AttachmentChip(state: AttachmentRefState, ref: AttachmentRef, label: String, fill: Color) {
    Row(
        Modifier.fillMaxSize().clip(RoundedCornerShape(6.dp)).background(fill)
            .clickable(state.presses(ref), ripple(), onClickLabel = label) { state.openers[ref]?.invoke() }
            .padding(start = 4.dp, end = 6.dp).testTag("attachment-chip"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(14.dp).clip(RoundedCornerShape(3.dp)), contentAlignment = Alignment.Center) {
            val thumbnail = state.thumbnails[ref]
            if (thumbnail != null) Image(thumbnail, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            else if (ref.kind == RefKind.Image) Icon(Icons.Outlined.ImageIcon, null, Modifier.size(14.dp))
            if (ref.kind == RefKind.Video) Icon(Icons.Outlined.PlayArrow, null, Modifier.size(10.dp),
                tint = if (thumbnail != null) Color.White else MaterialTheme.colorScheme.onSurface)
        }
        Text(label, style = IosText.footnote, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Clip)
    }
}

/** The referenced tile carries its chip's number, top left. */
@Composable
internal fun AttachmentBadge(number: Int, modifier: Modifier = Modifier) {
    Box(modifier.padding(5.dp).size(18.dp).background(Color.White, CircleShape).testTag("attachment-badge"), contentAlignment = Alignment.Center) {
        Text("$number", color = Color.Black, fontSize = 11.sp, lineHeight = 13.sp, maxLines = 1)
    }
}
