package ai.nuphos.android.ui.components

import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mikepenz.markdown.compose.components.MarkdownComponentModel
import com.mikepenz.markdown.compose.elements.MarkdownTableBasicText
import org.intellij.markdown.ast.findChildOfType
import org.intellij.markdown.ast.getTextInNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes.HEADER
import org.intellij.markdown.flavours.gfm.GFMElementTypes.ROW
import org.intellij.markdown.flavours.gfm.GFMTokenTypes.CELL
import org.intellij.markdown.flavours.gfm.GFMTokenTypes.TABLE_SEPARATOR

/**
 * A table as one filled, rounded block with no rules: columns fit their content up to
 * [COLUMN_MAX], text wraps and is never cut, and a wider table scrolls sideways under a fade.
 */
@Composable
internal fun NuphosMarkdownTable(model: MarkdownComponentModel, fill: Color) {
    val header = model.node.findChildOfType(HEADER) ?: return
    val rows = listOf(header) + model.node.children.filter { it.type == ROW }
    val cells = rows.map { row -> row.children.filter { it.type == CELL } }
    val columns = cells.first().size
    if (columns == 0) return
    val alignments = remember(model.node, model.content) {
        tableAlignments(
            model.node.children.firstOrNull { it.type == TABLE_SEPARATOR }?.getTextInNode(model.content)?.toString().orEmpty(),
        )
    }
    val colors = NuphosTheme.colors
    val body = model.typography.table.copy(fontFeatureSettings = "tnum", color = colors.textPrimary, lineHeight = 22.sp)
    val heading = body.copy(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.Medium, color = colors.textSecondary)
    val scroll = rememberScrollState()
    // A translucent fill is flattened on the page, or the fade over it would not show.
    val surface = fill.compositeOver(MaterialTheme.colorScheme.background)

    Box(
        Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(fill)
            .testTag("markdown-table")
            .drawWithContent {
                drawContent()
                // The fill over the last columns says there is more to the right.
                if (scroll.canScrollForward) {
                    val width = FADE.toPx()
                    drawRect(
                        Brush.horizontalGradient(listOf(surface.copy(alpha = 0f), surface), size.width - width, size.width),
                        topLeft = Offset(size.width - width, 0f),
                        size = Size(width, size.height),
                    )
                }
            },
    ) {
        Layout(
            modifier = Modifier.horizontalScroll(scroll).padding(vertical = 2.dp),
            content = {
                cells.forEachIndexed { rowIndex, row ->
                    repeat(columns) { column ->
                        val style: TextStyle = (if (rowIndex == 0) heading else body)
                            .copy(textAlign = alignments.getOrNull(column) ?: TextAlign.Start)
                        Box(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), propagateMinConstraints = true) {
                            row.getOrNull(column)?.let { cell ->
                                MarkdownTableBasicText(model.content, cell, style, maxLines = Int.MAX_VALUE, overflow = TextOverflow.Clip)
                            }
                        }
                    }
                }
            },
        ) { measurables, _ ->
            val max = COLUMN_MAX.roundToPx()
            val widths = IntArray(columns) { column ->
                rows.indices.maxOf { measurables[it * columns + column].maxIntrinsicWidth(Constraints.Infinity) }.coerceAtMost(max)
            }
            val placeables = measurables.mapIndexed { index, measurable ->
                measurable.measure(Constraints(minWidth = widths[index % columns], maxWidth = widths[index % columns]))
            }
            val heights = IntArray(rows.size) { row ->
                maxOf(ROW_MIN.roundToPx(), (0 until columns).maxOf { placeables[row * columns + it].height })
            }
            layout(widths.sum(), heights.sum()) {
                var y = 0
                for (row in rows.indices) {
                    var x = 0
                    for (column in 0 until columns) {
                        val placeable = placeables[row * columns + column]
                        placeable.place(x, y + (heights[row] - placeable.height) / 2)
                        x += widths[column]
                    }
                    y += heights[row]
                }
            }
        }
    }
}

/** How each column of a GFM delimiter row, such as `| :-- | --: |`, asks its cells to line up. */
internal fun tableAlignments(delimiter: String): List<TextAlign> =
    delimiter.trim().removePrefix("|").removeSuffix("|").split('|').map { cell ->
        val mark = cell.trim()
        when {
            mark.startsWith(':') && mark.endsWith(':') -> TextAlign.Center
            mark.endsWith(':') -> TextAlign.End
            else -> TextAlign.Start
        }
    }

private val COLUMN_MAX = 240.dp
private val ROW_MIN = 38.dp
private val FADE = 32.dp
