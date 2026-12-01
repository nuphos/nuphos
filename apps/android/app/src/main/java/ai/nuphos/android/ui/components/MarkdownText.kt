package ai.nuphos.android.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.LocalContentColor
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.text.TextStyle
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.compose.elements.MarkdownCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownCodeBackground
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.times
import androidx.compose.ui.unit.sp
import com.mikepenz.markdown.coil3.Coil3ImageTransformerImpl
import com.mikepenz.markdown.compose.LocalMarkdownDimens
import com.mikepenz.markdown.compose.components.MarkdownComponentModel
import com.mikepenz.markdown.compose.components.MarkdownComponents
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownTable
import com.mikepenz.markdown.compose.elements.MarkdownTableHeader
import com.mikepenz.markdown.compose.elements.MarkdownTableRow
import com.mikepenz.markdown.m3.elements.MarkdownCheckBox
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.MarkdownAnimations
import com.mikepenz.markdown.model.MarkdownAnnotator
import com.mikepenz.markdown.model.MarkdownColors
import com.mikepenz.markdown.model.MarkdownPadding
import com.mikepenz.markdown.model.MarkdownTypography
import com.mikepenz.markdown.model.markdownAnimations
import com.mikepenz.markdown.model.markdownAnnotator
import com.mikepenz.markdown.model.markdownAnnotatorConfig
import com.mikepenz.markdown.model.markdownPadding
import com.mikepenz.markdown.model.rememberMarkdownState
import com.mikepenz.markdown.model.rememberStreamingMarkdownState
import com.mikepenz.markdown.utils.getUnescapedTextInNode
import java.net.URI
import androidx.compose.ui.res.stringResource
import ai.nuphos.android.R
import org.intellij.markdown.MarkdownElementTypes
import org.intellij.markdown.ast.findChildOfType
import org.intellij.markdown.flavours.gfm.GFMElementTypes.HEADER
import org.intellij.markdown.flavours.gfm.GFMTokenTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes.CELL

@Composable
fun MarkdownText(
    text: String,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
    onLink: ((String) -> Unit)? = null,
    /** A chat bubble: a short gap between paragraphs, tight lists, and each typed line kept as a line. */
    compact: Boolean = false,
    /** The body text in place of the chat's; with no colour set, it takes the surrounding content colour, as a Text does. */
    bodyStyle: TextStyle? = null,
) {
    val fallbackHandler = LocalUriHandler.current
    val uriHandler = remember(onLink, fallbackHandler) {
        object : UriHandler {
            override fun openUri(uri: String) {
                if (onLink != null) onLink(uri) else fallbackHandler.openUri(uri)
            }
        }
    }
    val streamLatch = remember { mutableStateOf(streaming) }
    SideEffect {
        if (streaming) streamLatch.value = true
    }

    CompositionLocalProvider(LocalUriHandler provides uriHandler) {
        val documentModifier = modifier.fillMaxWidth()
        if (streamLatch.value) {
            StreamingMarkdownDocument(text, documentModifier, compact, bodyStyle)
        } else {
            StaticMarkdownDocument(text, documentModifier, compact, bodyStyle)
        }
    }
}

@Composable
private fun StreamingMarkdownDocument(text: String, modifier: Modifier, compact: Boolean, bodyStyle: TextStyle?) {
    var generation by remember { mutableIntStateOf(0) }
    val latestText by rememberUpdatedState(text)
    key(generation) {
        val state = rememberStreamingMarkdownState()
        LaunchedEffect(state) {
            var applied = ""
            snapshotFlow { latestText }.collect { latest ->
                when (val update = markdownStreamUpdate(applied, latest)) {
                    MarkdownStreamUpdate.None -> Unit
                    is MarkdownStreamUpdate.Append -> {
                        state.append(update.chunk)
                        applied = latest
                    }
                    MarkdownStreamUpdate.Restart -> generation++
                }
            }
        }
        NuphosMarkdown(compact, bodyStyle) {
            Markdown(
                streamingMarkdownState = state,
                modifier = modifier,
                colors = it.colors,
                typography = it.typography,
                padding = it.padding,
                imageTransformer = Coil3ImageTransformerImpl,
                animations = it.animations,
                components = it.components,
                annotator = it.annotator,
            )
        }
    }
}

@Composable
private fun StaticMarkdownDocument(text: String, modifier: Modifier, compact: Boolean, bodyStyle: TextStyle?) {
    val markdownState = rememberMarkdownState(text, retainState = true)
    NuphosMarkdown(compact, bodyStyle) {
        Markdown(
            markdownState = markdownState,
            modifier = modifier,
            colors = it.colors,
            typography = it.typography,
            padding = it.padding,
            imageTransformer = Coil3ImageTransformerImpl,
            animations = it.animations,
            components = it.components,
            annotator = it.annotator,
            loading = {},
        )
    }
}

private class MarkdownChrome(
    val colors: MarkdownColors,
    val typography: MarkdownTypography,
    val animations: MarkdownAnimations,
    val components: MarkdownComponents,
    val padding: MarkdownPadding,
    val annotator: MarkdownAnnotator,
)

@Composable
private fun NuphosMarkdown(compact: Boolean, bodyStyle: TextStyle?, content: @Composable (MarkdownChrome) -> Unit) {
    val body = bodyStyle ?: MaterialTheme.typography.bodyMedium.copy(fontSize = 15.sp, lineHeight = 22.sp)
    val textColor = if (bodyStyle == null) MaterialTheme.colorScheme.onSurface else bodyStyle.color.takeOrElse { LocalContentColor.current }
    val colors = markdownColor(text = textColor)
    val linkStyles = TextLinkStyles(
        style = body.copy(
            color = MaterialTheme.colorScheme.primary,
            textDecoration = TextDecoration.Underline,
        ).toSpanStyle(),
    )
    val typography = markdownTypography(
        h1 = body.copy(fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.Bold),
        h2 = body.copy(fontSize = 16.sp, lineHeight = 22.sp, fontWeight = FontWeight.SemiBold),
        h3 = body.copy(fontWeight = FontWeight.SemiBold),
        h4 = body.copy(fontWeight = FontWeight.Medium),
        h5 = body.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
        h6 = body.copy(fontSize = 13.sp, fontWeight = FontWeight.Medium),
        text = body,
        paragraph = body,
        ordered = body,
        bullet = body,
        list = body,
        quote = body.copy(fontStyle = FontStyle.Italic),
        code = body.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 18.sp),
        inlineCode = body.copy(fontFamily = FontFamily.Monospace, fontSize = 13.5.sp),
        table = body,
        alertTitle = body.copy(fontWeight = FontWeight.Bold),
        textLink = linkStyles,
    )
    val animations = markdownAnimations(animateTextSize = { this })
    val components = markdownComponents(
        codeFence = { model -> MarkdownCodeFence(model.content, model.node, model.typography.code) { code, language, style ->
            NuphosCodeBlock(code, language, style)
        } },
        codeBlock = { model -> MarkdownCodeBlock(model.content, model.node, model.typography.code) { code, language, style ->
            NuphosCodeBlock(code, language, style)
        } },
        checkbox = { MarkdownCheckBox(it.content, it.node, it.typography.text) },
        table = { NuphosMarkdownTable(it) },
    )
    // Bubbles, like iOS: about 8 dp between paragraphs and 4 dp between list items. The renderer puts
    // three block spacers between two paragraphs, so 3 dp reads as the 8 dp gap on screen.
    val padding = if (compact) markdownPadding(block = 3.dp, list = 0.dp, listItemTop = 2.dp, listItemBottom = 2.dp)
        else markdownPadding()
    // Markdown joins a single newline into a space; a chat post keeps the line the person typed.
    // A bare URL ends where bareUrlEnd says, not at the next ASCII space.
    val annotator = remember(compact, linkStyles) {
        markdownAnnotator(config = markdownAnnotatorConfig(eolAsNewLine = compact)) { content, child ->
            if (child.type != GFMTokenTypes.GFM_AUTOLINK || child.parent?.type == MarkdownElementTypes.LINK_TEXT) {
                return@markdownAnnotator false
            }
            val literal = child.getUnescapedTextInNode(content)
            val url = literal.take(bareUrlEnd(literal))
            if (url == literal) return@markdownAnnotator false
            withLink(LinkAnnotation.Url(url, linkStyles)) { append(url) }
            append(literal.drop(url.length))
            true
        }
    }
    content(MarkdownChrome(colors, typography, animations, components, padding, annotator))
}

@Composable
private fun NuphosCodeBlock(code: String, language: String?, style: TextStyle) {
    MarkdownCodeBackground(
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp),
        shape = RoundedCornerShape(8.dp),
        showHeader = true, language = language, code = code,
    ) {
        SelectionContainer {
            Text(code, style = style, modifier = Modifier
                .horizontalScroll(rememberScrollState()).padding(12.dp))
        }
    }
}

@Composable
private fun NuphosMarkdownTable(model: MarkdownComponentModel) {
    val dimens = LocalMarkdownDimens.current
    val columns = model.node.findChildOfType(HEADER)?.children?.count { it.type == CELL } ?: 0
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val availableWidth = maxWidth
        Column {
            if (columns * dimens.tableCellWidth > availableWidth) {
                Text(
                    stringResource(R.string.shell_table_swipe_hint),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 4.dp),
                )
            }
            MarkdownTable(
                content = model.content,
                node = model.node,
                style = model.typography.table,
                headerBlock = { content, node, width, style ->
                    MarkdownTableHeader(content, node, width, style, maxLines = Int.MAX_VALUE, overflow = TextOverflow.Clip)
                },
                rowBlock = { content, node, width, style ->
                    MarkdownTableRow(content, node, width, style, maxLines = Int.MAX_VALUE, overflow = TextOverflow.Clip)
                },
            )
        }
    }
}

private val TABLE_DELIMITER = Regex("""^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$""")

/**
 * Whether [markdown] has a GFM table: a row with a pipe followed by a delimiter row such as `| --- | :-: |`.
 * The table renderer is built on a subcomposed layout, so a container that sizes itself with intrinsic
 * measurements must not hold one.
 */
internal fun containsMarkdownTable(markdown: String): Boolean {
    val lines = markdown.lines()
    return lines.indices.drop(1).any { '|' in lines[it] && TABLE_DELIMITER.matches(lines[it]) && '|' in lines[it - 1] }
}

/**
 * GFM ends a bare URL only at ASCII whitespace, so the full-width punctuation right after it in CJK
 * prose — `…/pull/2595（Fixes #2594）` — and the word after that become part of the link. A bare URL
 * ends at its first non-ASCII punctuation or space instead; CJK letters in a path still belong to it.
 */
internal fun bareUrlEnd(literal: String): Int =
    literal.indexOfFirst { it.code > 0x7F && it.category.code[0] in "PZ" }.takeIf { it >= 0 } ?: literal.length

internal sealed class MarkdownStreamUpdate {
    data object None : MarkdownStreamUpdate()
    data class Append(val chunk: String) : MarkdownStreamUpdate()
    data object Restart : MarkdownStreamUpdate()
}

internal fun markdownStreamUpdate(applied: String, latest: String): MarkdownStreamUpdate = when {
    latest == applied -> MarkdownStreamUpdate.None
    latest.startsWith(applied) -> MarkdownStreamUpdate.Append(latest.substring(applied.length))
    else -> MarkdownStreamUpdate.Restart
}

fun looksLikeUri(value: String): Boolean = runCatching { URI(value).scheme != null }.getOrDefault(false)
