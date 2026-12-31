package ai.nuphos.android.ui.chat

import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.heading
import android.annotation.SuppressLint
import android.content.Intent
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ai.nuphos.android.R
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.ToolCard
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.components.Visualize
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.LocalMuted
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.roundToLong

/**
 * An artifact or chart in the chat. Opening one fills the screen, the phone's side panel. Radius 12,
 * raised surface, outline border, title in body medium, description/kind in footnote, as iOS (`ToolCard.swift:5-59`).
 */
@Composable
fun ToolCardView(card: ToolCard, onLink: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(12.dp)
    Surface(
        onClick = { open = true },
        shape = shape,
        color = IosColor.raised,
        border = BorderStroke(1.dp, IosColor.outline),
        modifier = Modifier
            .widthIn(max = 520.dp)
            .fillMaxWidth()
            .testTag(if (card is ToolCard.Chart) "chart-card" else "artifact-card"),
    ) {
        when (card) {
            is ToolCard.Artifact -> Row(
                Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        card.title,
                        style = IosText.body,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(kindLabel(card.kind), style = IosText.footnote, color = LocalMuted.current)
                }
                OpenBadge()
            }
            is ToolCard.Chart -> Column(
                Modifier.padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            card.title,
                            style = IosText.body,
                            fontWeight = FontWeight.Medium,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                        card.description?.let {
                            Text(
                                it,
                                style = IosText.footnote,
                                color = LocalMuted.current,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    OpenBadge()
                }
                ChartBody(card, Modifier.fillMaxWidth().height(180.dp))
            }
        }
    }
    if (open) ToolCardPanel(card, onLink) { open = false }
}

@Composable
private fun OpenBadge() {
    // 28 high, radius 6, caption in the muted color with Lucide panel-right (12dp), as iOS (`ToolCard.swift:50-59`).
    Surface(
        shape = RoundedCornerShape(6.dp),
        border = BorderStroke(1.dp, IosColor.outline),
        color = Color.Transparent,
    ) {
        Row(
            Modifier.height(28.dp).padding(horizontal = 8.dp).testTag("tool-card-open"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(stringResource(R.string.tool_card_open), style = IosText.caption, color = LocalMuted.current)
            Icon(painterResource(R.drawable.tool_card_panel_right), null, Modifier.size(12.dp), tint = LocalMuted.current)
        }
    }
}

@Composable
private fun kindLabel(kind: String) = when (kind) {
    "html" -> "HTML"
    "svg" -> "SVG"
    "markdown" -> stringResource(R.string.tool_card_document)
    else -> stringResource(R.string.tool_card_code)
}

/** The card opened over the chat. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ToolCardPanel(card: ToolCard, onLink: (String) -> Unit, onClose: () -> Unit) {
    val canvas = LocalChatCanvas.current
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize().testTag("tool-card-panel"), color = canvas) {
            Column(Modifier.fillMaxSize().systemBarsPadding()) {
                // The Column already sits below the status bar.
                ai.nuphos.android.ui.components.NuphosTopBar(
                    background = canvas,
                    windowInsets = WindowInsets(0),
                    navigation = {
                        ai.nuphos.android.ui.components.NuphosCloseButton(onClick = onClose, contentDescription = stringResource(R.string.shell_close),
                            modifier = Modifier.testTag("tool-card-close"))
                    },
                ) {
                    Text(
                        if (card is ToolCard.Artifact) card.title else (card as ToolCard.Chart).title,
                        style = IosText.headline,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() },
                    )
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    when (card) {
                        is ToolCard.Artifact -> when (card.kind) {
                            "html" -> ArtifactPage(card.content, onError = onClose)
                            "svg" -> ArtifactPage("<body style=\"margin:0\">${card.content}</body>", onError = onClose)
                            "markdown" -> Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                                MarkdownText(card.content, selectable = true, onLink = onLink)
                            }
                            else -> SelectionContainer {
                                Text(
                                    card.content,
                                    Modifier.verticalScroll(rememberScrollState()).horizontalScroll(rememberScrollState()).padding(16.dp),
                                    fontFamily = FontFamily.Monospace,
                                    style = IosText.footnote,
                                )
                            }
                        }
                        is ToolCard.Chart -> Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            card.description?.let { Text(it, style = IosText.subheadline, color = LocalMuted.current) }
                            ChartBody(card, Modifier.fillMaxWidth().weight(1f))
                        }
                    }
                }
            }
        }
    }
}

/**
 * An artifact's page: its scripts run so it draws, with no file access and no bridge to the
 * app. A link leaves for the browser instead of replacing the page, unless its page is only on a computer.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun ArtifactPage(html: String, onError: () -> Unit) {
    val latestError by rememberUpdatedState(onError)
    AndroidView(modifier = Modifier.fillMaxSize().testTag("artifact-page"), factory = { context ->
        WebView(context).apply {
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.domStorageEnabled = false
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            webViewClient = object : WebViewClient() {
                // Only a tap on a link leaves for the browser; a script or redirect cannot move the page.
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val url = request.url
                    if (request.hasGesture() && !request.isRedirect && url.scheme?.lowercase() in setOf("http", "https", "mailto")) {
                        if (ai.nuphos.android.session.ComputerPage.matches(url.toString())) showOpenOnComputer(view.context)
                        else runCatching { view.context.startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    }
                    return true
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    latestError()
                    return true
                }
            }
            loadDataWithBaseURL(null, Visualize.artifactDocument(html), "text/html", "utf-8", null)
        }
    }, onRelease = { it.destroy() })
}

/** Nice rounded Y-axis bounds and ticks covering [bounds], including zero. */
internal data class ChartScale(val min: Double, val max: Double, val ticks: List<Double>)

internal fun niceChartScale(bounds: ClosedFloatingPointRange<Double>, targetIntervals: Int = 3): ChartScale {
    val rawMin = minOf(0.0, bounds.start)
    val rawMax = maxOf(0.0, bounds.endInclusive)
    val span = (rawMax - rawMin).takeIf { it > 0.0 } ?: 1.0
    val roughStep = span / targetIntervals.coerceAtLeast(1)
    val magnitude = 10.0.pow(floor(log10(roughStep)))
    val normalized = roughStep / magnitude
    val niceStep = when {
        normalized <= 1.0 -> 1.0
        normalized <= 2.0 -> 2.0
        normalized <= 2.5 -> 2.5
        normalized <= 5.0 -> 5.0
        else -> 10.0
    } * magnitude
    val minTick = floor(rawMin / niceStep) * niceStep
    val maxTick = ceil(rawMax / niceStep) * niceStep
    val count = ((maxTick - minTick) / niceStep).roundToLong().toInt().coerceIn(1, 8)
    val ticks = (0..count).map { i ->
        val v = minTick + niceStep * i
        if (abs(v) < niceStep * 1e-9) 0.0 else v
    }
    return ChartScale(min = ticks.first(), max = ticks.last(), ticks = ticks)
}

internal fun formatChartTick(value: Double): String {
    if (abs(value) < 1e-9) return "0"
    val absValue = abs(value)
    return when {
        absValue >= 1_000_000.0 -> formatCompact(value / 1_000_000.0, "M")
        absValue >= 100_000.0 -> formatCompact(value / 1_000.0, "K")
        abs(value - value.roundToLong()) < 1e-6 -> value.roundToLong().toString()
        else -> "%.2f".format(java.util.Locale.US, value).trimEnd('0').trimEnd('.')
    }
}

private fun formatCompact(scaled: Double, suffix: String): String {
    val body = if (abs(scaled - scaled.roundToLong()) < 1e-6) scaled.roundToLong().toString()
    else "%.1f".format(java.util.Locale.US, scaled).trimEnd('0').trimEnd('.')
    return "$body$suffix"
}

/**
 * Bars side by side per series, or a line or area per series, styled to match iOS Swift Charts:
 * iOS categorical palette, trailing tabular-numeral Y-axis ticks, solid horizontal and dashed vertical
 * gridlines, rounded bar tips, and a wrapping legend when more than one series is plotted.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChartBody(chart: ToolCard.Chart, modifier: Modifier) {
    val measurer = rememberTextMeasurer()
    val palette = IosColor.chartSeries
    val muted = LocalMuted.current
    val labelStyle = IosText.caption2.copy(color = muted, fontFeatureSettings = "tnum")
    val gridColor = IosColor.separator
    val values = remember(chart) { chart.rows.map { row -> chart.series.map { (key, _) -> row[key]?.numberValue } } }
    val scale = remember(chart) { niceChartScale(chart.bounds) }
    val tickLabels = remember(scale) { scale.ticks.map(::formatChartTick) }
    val measuredTicks = remember(tickLabels, labelStyle, measurer) {
        tickLabels.map { measurer.measure(it, labelStyle, maxLines = 1) }
    }
    val xLabels = remember(chart) { chart.rows.map { row -> row[chart.xKey]?.let(::axisText).orEmpty() } }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Canvas(Modifier.fillMaxWidth().weight(1f).testTag("chart-canvas")) {
            val maxTickWidth = measuredTicks.maxOfOrNull { it.size.width } ?: 0
            val maxTickHeight = measuredTicks.maxOfOrNull { it.size.height } ?: 0
            val yLabelGap = 6.dp.toPx()
            val yAxisWidth = maxTickWidth + yLabelGap + 2.dp.toPx()
            val topPad = (maxTickHeight / 2f).coerceAtLeast(2.dp.toPx())
            val xAxisHeight = 20.dp.toPx()
            val plotWidth = (size.width - yAxisWidth).coerceAtLeast(1f)
            val plotHeight = (size.height - topPad - xAxisHeight).coerceAtLeast(1f)
            val range = (scale.max - scale.min).coerceAtLeast(1e-9)

            fun yOf(v: Double): Float = topPad + plotHeight * ((scale.max - v) / range).toFloat()

            val gridStroke = 1.dp.toPx()
            val dashEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 3.dp.toPx()), 0f)

            // Vertical dashed category separators (matching Swift Charts default plot border + column grid).
            val slot = plotWidth / chart.rows.size.coerceAtLeast(1)
            val verticalBottom = topPad + plotHeight + xAxisHeight * 0.72f
            for (i in 0..chart.rows.size) {
                val x = (slot * i).coerceIn(0f, plotWidth)
                drawLine(gridColor, Offset(x, topPad), Offset(x, verticalBottom), strokeWidth = gridStroke, pathEffect = dashEffect)
            }

            // Horizontal solid gridlines + trailing Y-axis tick labels.
            scale.ticks.forEachIndexed { index, tick ->
                val y = yOf(tick)
                val isZero = abs(tick) < 1e-9
                drawLine(
                    color = if (isZero) gridColor else gridColor.copy(alpha = 0.75f),
                    start = Offset(0f, y),
                    end = Offset(plotWidth, y),
                    strokeWidth = gridStroke,
                )
                val layout = measuredTicks[index]
                drawText(
                    layout,
                    topLeft = Offset(
                        x = plotWidth + yLabelGap,
                        y = (y - layout.size.height / 2f).coerceIn(0f, (size.height - layout.size.height).coerceAtLeast(0f)),
                    ),
                )
            }

            val zero = yOf(0.0)
            if (chart.type == "line" || chart.type == "area") {
                chart.series.indices.forEach { s ->
                    val points = values.mapIndexedNotNull { i, row -> row[s]?.let { Offset(slot * (i + 0.5f), yOf(it)) } }
                    if (points.isEmpty()) return@forEach
                    val color = palette[s % palette.size]
                    val line = Path().apply { points.forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) } }
                    if (chart.type == "area" && points.size >= 2) {
                        val area = Path().apply {
                            addPath(line)
                            lineTo(points.last().x, zero)
                            lineTo(points.first().x, zero)
                            close()
                        }
                        drawPath(
                            path = area,
                            brush = Brush.verticalGradient(
                                colors = listOf(color.copy(alpha = 0.28f), color.copy(alpha = 0.04f)),
                                startY = topPad,
                                endY = topPad + plotHeight,
                            ),
                        )
                    }
                    if (points.size == 1) {
                        drawCircle(color, radius = 3.dp.toPx(), center = points.first())
                    } else {
                        drawPath(line, color, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                    }
                }
            } else {
                val seriesCount = chart.series.size.coerceAtLeast(1)
                val groupGap = if (seriesCount > 1) 2.dp.toPx() else 0f
                val maxSingleBar = 56.dp.toPx()
                val groupWidth = if (seriesCount == 1) minOf(slot * 0.50f, maxSingleBar) else slot * 0.72f
                val barWidth = ((groupWidth - groupGap * (seriesCount - 1)) / seriesCount).coerceAtLeast(2f)
                val corner = CornerRadius(3.dp.toPx(), 3.dp.toPx())
                values.forEachIndexed { i, row ->
                    val groupLeft = slot * i + (slot - groupWidth) / 2f
                    row.forEachIndexed { s, v ->
                        if (v == null) return@forEachIndexed
                        val left = groupLeft + (barWidth + groupGap) * s
                        val yVal = yOf(v)
                        val top = minOf(yVal, zero)
                        val bottom = maxOf(yVal, zero)
                        if (bottom - top < 0.5f) return@forEachIndexed
                        val positive = v >= 0.0
                        val barPath = Path().apply {
                            addRoundRect(
                                RoundRect(
                                    left = left,
                                    top = top,
                                    right = left + barWidth,
                                    bottom = bottom,
                                    topLeftCornerRadius = if (positive) corner else CornerRadius.Zero,
                                    topRightCornerRadius = if (positive) corner else CornerRadius.Zero,
                                    bottomLeftCornerRadius = if (positive) CornerRadius.Zero else corner,
                                    bottomRightCornerRadius = if (positive) CornerRadius.Zero else corner,
                                ),
                            )
                        }
                        drawPath(barPath, palette[s % palette.size])
                    }
                }
            }

            // X-axis category labels centered in each slot.
            val maxLabelWidth = (slot - 4.dp.toPx()).toInt().coerceAtLeast(1)
            xLabels.forEachIndexed { i, label ->
                if (label.isEmpty()) return@forEachIndexed
                val text = measurer.measure(
                    text = label,
                    style = labelStyle,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    constraints = Constraints(maxWidth = maxLabelWidth),
                )
                drawText(
                    text,
                    topLeft = Offset(
                        x = (slot * (i + 0.5f) - text.size.width / 2f).coerceIn(0f, (plotWidth - text.size.width).coerceAtLeast(0f)),
                        y = topPad + plotHeight + 4.dp.toPx(),
                    ),
                )
            }
        }
        if (chart.series.size > 1) {
            FlowRow(
                modifier = Modifier.testTag("chart-legend"),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                chart.series.forEachIndexed { s, (_, label) ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Canvas(Modifier.size(8.dp)) { drawCircle(palette[s % palette.size]) }
                        Text(label, style = IosText.caption, color = LocalMuted.current)
                    }
                }
            }
        }
    }
}

private fun axisText(value: JsonValue): String = when (value) {
    is JsonValue.Str -> value.value
    is JsonValue.Number -> if (value.value % 1.0 == 0.0) value.value.toLong().toString() else value.value.toString()
    is JsonValue.Bool -> value.value.toString()
    else -> ""
}
