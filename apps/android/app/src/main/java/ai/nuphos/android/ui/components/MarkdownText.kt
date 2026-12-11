package ai.nuphos.android.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.ui.Alignment
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.text.style.LineHeightStyle
import ai.nuphos.android.ui.theme.IosText
import com.mikepenz.markdown.compose.components.CurrentComponentsBridge
import com.mikepenz.markdown.compose.components.MarkdownComponent
import com.mikepenz.markdown.compose.elements.MarkdownListItems
import com.mikepenz.markdown.compose.elements.listDepth
import org.intellij.markdown.MarkdownTokenTypes
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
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

    val markdown = remember(text) { htmlImagesAsMarkdown(text) }

    CompositionLocalProvider(LocalUriHandler provides uriHandler, LocalMarkdownStreaming provides streaming) {
        val documentModifier = modifier.fillMaxWidth()
        if (streamLatch.value) {
            StreamingMarkdownDocument(markdown, documentModifier, compact, bodyStyle)
        } else {
            StaticMarkdownDocument(markdown, documentModifier, compact, bodyStyle)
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
    // iOS AssistantMarkdown: body 17 with 4 pt between lines, every heading the body size in semibold.
    // The whole line height counts on the first and last line too, as iOS lays lines out, so an item or
    // paragraph is as tall as its lines.
    val body = bodyStyle ?: IosText.body.copy(
        lineHeight = (IosText.body.lineHeight.value + MARKDOWN_LINE_SPACING.value).sp,
        lineHeightStyle = LineHeightStyle(LineHeightStyle.Alignment.Proportional, LineHeightStyle.Trim.None),
    )
    val textColor = if (bodyStyle == null) MaterialTheme.colorScheme.onSurface else bodyStyle.color.takeOrElse { LocalContentColor.current }
    // iOS shades code with 5% black in light appearance and 10% white in dark, over whatever it sits on.
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val codeShade = if (dark) Color.White.copy(alpha = 0.1f) else Color.Black.copy(alpha = 0.05f)
    val colors = markdownColor(text = textColor, codeBackground = codeShade, inlineCodeBackground = codeShade)
    // Links take the accent colour without an underline, as on iOS.
    val linkStyles = TextLinkStyles(style = SpanStyle(color = MaterialTheme.colorScheme.primary))
    val heading = body.copy(fontWeight = FontWeight.SemiBold, lineHeight = if (bodyStyle == null) IosText.body.lineHeight else body.lineHeight)
    val typography = markdownTypography(
        h1 = heading,
        h2 = heading,
        h3 = heading,
        h4 = heading,
        h5 = heading,
        h6 = heading,
        text = body,
        paragraph = body,
        ordered = body,
        bullet = body,
        list = body,
        quote = body.copy(fontStyle = FontStyle.Italic),
        code = body.copy(fontFamily = FontFamily.Monospace, fontSize = 13.sp, lineHeight = 18.sp),
        inlineCode = body.copy(fontFamily = FontFamily.Monospace, fontSize = (body.fontSize.value * INLINE_CODE_SCALE).sp),
        table = body,
        alertTitle = body.copy(fontWeight = FontWeight.Bold),
        textLink = linkStyles,
    )
    val animations = markdownAnimations(animateTextSize = { this })
    val spacing = if (compact) MarkdownSpacing.Bubble else MarkdownSpacing.Chat
    val gapped: (MarkdownComponent) -> MarkdownComponent = { inner ->
        { model -> Box(Modifier.padding(top = markdownGapBefore(model.node, model.content, spacing).dp)) { inner(model) } }
    }
    // How far above the baseline the middle of a capital sits, where list markers center.
    val capCenter = with(LocalDensity.current) { (body.fontSize.value * CAP_HEIGHT / 2).sp.toDp() }
    val components = markdownComponents(
        codeFence = gapped { model -> MarkdownCodeFence(model.content, model.node, model.typography.code) { code, language, style ->
            NuphosCodeBlock(code, language, style)
        } },
        codeBlock = gapped { model -> MarkdownCodeBlock(model.content, model.node, model.typography.code) { code, language, style ->
            NuphosCodeBlock(code, language, style)
        } },
        heading1 = gapped(CurrentComponentsBridge.heading1),
        heading2 = gapped(CurrentComponentsBridge.heading2),
        heading3 = gapped(CurrentComponentsBridge.heading3),
        heading4 = gapped(CurrentComponentsBridge.heading4),
        heading5 = gapped(CurrentComponentsBridge.heading5),
        heading6 = gapped(CurrentComponentsBridge.heading6),
        setextHeading1 = gapped(CurrentComponentsBridge.setextHeading1),
        setextHeading2 = gapped(CurrentComponentsBridge.setextHeading2),
        blockQuote = gapped(CurrentComponentsBridge.blockQuote),
        paragraph = gapped(CurrentComponentsBridge.paragraph),
        orderedList = gapped { model -> NuphosList(model, ordered = true, spacing, capCenter, textColor) },
        unorderedList = gapped { model -> NuphosList(model, ordered = false, spacing, capCenter, textColor) },
        horizontalRule = gapped(CurrentComponentsBridge.horizontalRule),
        checkbox = { MarkdownCheckBox(it.content, it.node, it.typography.text) },
        table = gapped { NuphosMarkdownTable(it) },
    )
    // Each block sets its own gap above it (markdownGapBefore), so the renderer adds none of its own.
    val padding = markdownPadding(block = 0.dp, list = 0.dp, listItemTop = 0.dp, listItemBottom = spacing.list.dp, listIndent = 0.dp)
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

/** iOS `Theme.Text` gives Markdown lines 4 pt of spacing on top of the text style's own line height. */
private val MARKDOWN_LINE_SPACING = 4.sp

/** iOS sets inline code in monospaced `.subheadline` (15) beside `.body` (17) text. */
private const val INLINE_CODE_SCALE = 15f / 17f

/**
 * The gaps iOS AssistantMarkdown sets between blocks, in dp: [paragraph] after a block, at least
 * [headingBefore] above a heading, and [list] between the items of a list.
 */
internal data class MarkdownSpacing(val paragraph: Int, val headingBefore: Int, val list: Int) {
    companion object {
        /** `AssistantMarkdown.theme`, an answer in a transcript. */
        val Chat = MarkdownSpacing(paragraph = 22, headingBefore = 24, list = 12)
        /** `AssistantMarkdown.bubbleTheme`, a message in a bubble. */
        val Bubble = MarkdownSpacing(paragraph = 8, headingBefore = 4, list = 4)
    }
}

private val HEADINGS = setOf(
    MarkdownElementTypes.ATX_1, MarkdownElementTypes.ATX_2, MarkdownElementTypes.ATX_3,
    MarkdownElementTypes.ATX_4, MarkdownElementTypes.ATX_5, MarkdownElementTypes.ATX_6,
    MarkdownElementTypes.SETEXT_1, MarkdownElementTypes.SETEXT_2,
)
private val LISTS = setOf(MarkdownElementTypes.ORDERED_LIST, MarkdownElementTypes.UNORDERED_LIST)
private val BLOCKS = HEADINGS + LISTS + setOf(
    MarkdownElementTypes.PARAGRAPH, MarkdownElementTypes.CODE_FENCE, MarkdownElementTypes.CODE_BLOCK,
    MarkdownElementTypes.BLOCK_QUOTE, MarkdownTokenTypes.HORIZONTAL_RULE, GFMElementTypes.TABLE,
)

/**
 * The gap above [node], in dp. None above the first block of the text or of a list item or quote;
 * a list nested in an item sits [MarkdownSpacing.list] below its text, and any other block
 * [MarkdownSpacing.paragraph] below the one before it, or [MarkdownSpacing.headingBefore] when it is a
 * heading and that is larger. [content] is the whole text, which tells whether a top-level block is the
 * first: a streamed block has no parent to ask.
 */
internal fun markdownGapBefore(node: ASTNode, content: String, spacing: MarkdownSpacing): Int {
    val parent = node.parent
    if (parent != null && parent.type in setOf(MarkdownElementTypes.LIST_ITEM, MarkdownElementTypes.BLOCK_QUOTE)) {
        if (parent.children.takeWhile { it !== node }.none { it.type in BLOCKS }) return 0
        if (node.type in LISTS) return spacing.list
    } else if (content.take(node.startOffset).isBlank()) {
        return 0
    }
    return if (node.type in HEADINGS) maxOf(spacing.paragraph, spacing.headingBefore) else spacing.paragraph
}

/**
 * A list laid out as iOS MarkdownView lays it out: each level indents 24, the marker drawn in a 16 wide
 * column 8 before the text, centered on the first line. Bullets are a 6 dot (a ring one level down, a
 * square below that) and numbers up to 50 a filled circle with the number cut out of it; past that the
 * number is written. Items are [MarkdownSpacing.list] apart, with no gap after the last.
 */
@Composable
private fun NuphosList(model: MarkdownComponentModel, ordered: Boolean, spacing: MarkdownSpacing, capCenter: Dp, color: Color) {
    val depth = model.listDepth
    Box(Modifier.trimBottom(spacing.list.dp)) {
        MarkdownListItems(
            model.content, model.node, depth,
            // The marker's center sits half a cap height above the first line's baseline, as on iOS.
            markerModifier = { Modifier.width(LIST_INDENT).alignBy(FirstBaseline) },
            listModifier = { Modifier.alignBy(FirstBaseline) },
        ) { index, listNumber, _ ->
            Box(Modifier.size(LIST_MARKER).baselineBelowCenter(capCenter), contentAlignment = Alignment.Center) {
                if (ordered) NumberMarker(listNumber + index, color) else BulletMarker(depth, color)
            }
        }
    }
}

/** Gives the content a first baseline [offset] below its center. */
private fun Modifier.baselineBelowCenter(offset: Dp) = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    layout(placeable.width, placeable.height, mapOf(FirstBaseline to placeable.height / 2 + offset.roundToPx())) { placeable.place(0, 0) }
}

/** Roboto's cap height, as a share of the font size. */
private const val CAP_HEIGHT = 0.71f

private val LIST_INDENT = 24.dp
private val LIST_MARKER = 16.dp

/** The highest number drawn as a circle; iOS has an SF Symbol for each number up to it. */
internal const val LAST_CIRCLED_NUMBER = 50

@Composable
private fun NumberMarker(number: Int, color: Color) {
    if (number !in 0..LAST_CIRCLED_NUMBER) {
        Text("$number.", style = IosText.footnote.copy(fontFeatureSettings = "tnum"), color = color,
            maxLines = 1, softWrap = false, modifier = Modifier.wrapContentWidth(Alignment.End, unbounded = true))
        return
    }
    val measurer = rememberTextMeasurer()
    val digits = with(LocalDensity.current) { NUMBER_DIGITS.toSp() }
    Canvas(Modifier.size(LIST_MARKER).graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .semantics { contentDescription = "$number." }) {
        drawCircle(color)
        val label = measurer.measure("$number", TextStyle(fontSize = digits, fontWeight = FontWeight.Bold, fontFeatureSettings = "tnum"))
        drawText(label, topLeft = Offset((size.width - label.size.width) / 2, (size.height - label.size.height) / 2), blendMode = BlendMode.Clear)
    }
}

/** The number inside a 16 circle, sized like the SF Symbol's. */
private val NUMBER_DIGITS = 10.dp

@Composable
private fun BulletMarker(depth: Int, color: Color) {
    Canvas(Modifier.size(6.dp)) {
        when (depth) {
            0 -> drawCircle(color)
            1 -> drawCircle(color, radius = size.minDimension / 2 - 0.5.dp.toPx(), style = Stroke(1.dp.toPx()))
            else -> drawRect(color)
        }
    }
}

/** Lays the content out as measured but reports it [amount] shorter, dropping the last item's gap. */
private fun Modifier.trimBottom(amount: Dp) = layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    layout(placeable.width, (placeable.height - amount.roundToPx()).coerceAtLeast(0)) { placeable.place(0, 0) }
}

@Composable
private fun NuphosCodeBlock(code: String, language: String?, style: TextStyle) {
    if (Visualize.runs(language, code) && !LocalMarkdownStreaming.current) {
        VisualizeBlock(code) { CodeBlockBody(code, language, style) }
    } else {
        CodeBlockBody(code, language, style)
    }
}

@Composable
private fun CodeBlockBody(code: String, language: String?, style: TextStyle) {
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

private val IMG_TAG = Regex("""<img\b[^>\n]*>""", RegexOption.IGNORE_CASE)
private val IMG_SOURCE = Regex("""\bsrc\s*=\s*["'](https://[^"'\s]+)["']""", RegexOption.IGNORE_CASE)
private val IMG_ALT = Regex("""\balt\s*=\s*"([^"\n]*)"""", RegexOption.IGNORE_CASE)
private val CODE_SPAN = Regex("""(`+).+?\1""")
private val FENCE_RUN = Regex("""^(`{3,}|~{3,})""")

/**
 * The renderer drops HTML, so an `<img src="https://…">` tag, on its own line or in a table cell, would show
 * nothing. Each one becomes `![alt](https://…)`, as iOS shows it (#6426). An http source, and a tag in a code
 * block or inline code, stay as written; width and height are not kept.
 */
internal fun htmlImagesAsMarkdown(text: String): String {
    if (!text.contains("<img", ignoreCase = true)) return text
    var fence: String? = null
    return text.split("\n").joinToString("\n") { line ->
        val trimmed = line.trimStart(' ')
        val shallow = line.length - trimmed.length < 4
        val run = if (shallow) FENCE_RUN.find(trimmed)?.value else null
        val open = fence
        when {
            open != null -> {
                if (run != null && run[0] == open[0] && run.length >= open.length && trimmed.trimEnd() == run) fence = null
                line
            }
            run != null -> { fence = run; line }
            !shallow -> line
            else -> {
                val code = CODE_SPAN.findAll(line).map { it.range }.toList()
                IMG_TAG.replace(line) { tag ->
                    val source = IMG_SOURCE.find(tag.value)?.groupValues?.get(1)
                    if (source == null || code.any { it.first <= tag.range.last && tag.range.first <= it.last }) return@replace tag.value
                    val alt = IMG_ALT.find(tag.value)?.groupValues?.get(1).orEmpty().replace(Regex("""[\\\[\]]"""), """\\$0""")
                    "![$alt](${source.replace("&amp;", "&").replace("(", "%28").replace(")", "%29")})"
                }
            }
        }
    }
}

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
