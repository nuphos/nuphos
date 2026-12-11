package ai.nuphos.android

import ai.nuphos.android.ui.chat.formatChartTick
import ai.nuphos.android.ui.chat.niceChartScale
import ai.nuphos.android.ui.components.MarkdownSegment
import ai.nuphos.android.ui.components.splitMarkdownSegments
import ai.nuphos.android.ui.theme.ChartSeriesDark
import ai.nuphos.android.ui.theme.ChartSeriesLight
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Unit tests for Task Markdown image segmentation and Chart Y-axis scaling (#6603). */
class MarkdownChartParityTest {
    private val imgA = "https://example.com/a.png"
    private val imgB = "https://example.com/b.png"

    @Test fun splitsStandaloneAndMidLineMarkdownAndHtmlImages() {
        val text = "Before <img src='$imgA' alt='Diagram' width=\"260\"> middle [![Alt B]($imgB)](https://example.com) after."
        assertEquals(
            listOf(
                MarkdownSegment.Markdown("Before"),
                MarkdownSegment.Image(imgA, "Diagram"),
                MarkdownSegment.Markdown("middle"),
                MarkdownSegment.Image(imgB, "Alt B"),
                MarkdownSegment.Markdown("after."),
            ),
            splitMarkdownSegments(text),
        )
        assertEquals(
            listOf(MarkdownSegment.Image(imgA, "A [1]")),
            splitMarkdownSegments("<IMG alt=\"A [1]\" src='$imgA' />"),
        )
    }

    @Test fun extractsTableImagesAfterTableAndKeepsAltInCell() {
        val md = """
            | Design | Build |
            |---|---|
            | ![Mock]($imgA) | <img src="$imgB" alt="Screenshot" width="120"> |

            Done.
        """.trimIndent()
        assertEquals(
            listOf(
                MarkdownSegment.Markdown("| Design | Build |\n|---|---|\n| Mock | Screenshot |"),
                MarkdownSegment.Image(imgA, "Mock"),
                MarkdownSegment.Image(imgB, "Screenshot"),
                MarkdownSegment.Markdown("Done."),
            ),
            splitMarkdownSegments(md),
        )
    }

    @Test fun leavesCodeFencesIndentedCodeInlineCodeAndHttpUntouched() {
        val md = """
            Inline `<img src="$imgA">` and http <img src="http://example.com/x.png"> and <img width="10">

                <img src="$imgA">

            ```html
            <img src="$imgA">
            ```

            ~~~~
            ```
            <img src="$imgA">
            ~~~~
        """.trimIndent()
        assertEquals(listOf(MarkdownSegment.Markdown(md)), splitMarkdownSegments(md))
    }

    @Test fun extractsTagAfterClosedFenceAndDecodesAmpersandsAndParentheses() {
        val afterFence = "```\ncode\n```\n<img src=\"$imgA\">"
        assertEquals(
            listOf(MarkdownSegment.Markdown("```\ncode\n```"), MarkdownSegment.Image(imgA, "")),
            splitMarkdownSegments(afterFence),
        )
        val raw = "<img src=\"https://example.com/a(1).png?w=1&amp;h=2\" alt='Two &amp; more'>"
        assertEquals(
            listOf(MarkdownSegment.Image("https://example.com/a(1).png?w=1&h=2", "Two &amp; more")),
            splitMarkdownSegments(raw),
        )
    }

    @Test fun niceChartScaleMatchesIosTripBudgetTicks() {
        val scale = niceChartScale(0.0..240.0)
        assertEquals(0.0, scale.min, 1e-9)
        assertEquals(300.0, scale.max, 1e-9)
        assertEquals(listOf(0.0, 100.0, 200.0, 300.0), scale.ticks)
        assertEquals(listOf("0", "100", "200", "300"), scale.ticks.map(::formatChartTick))
    }

    @Test fun niceChartScaleHandlesLatencyMultiSeriesAndNegatives() {
        val latency = niceChartScale(0.0..140.0)
        assertEquals(listOf(0.0, 50.0, 100.0, 150.0), latency.ticks)

        val signed = niceChartScale(-80.0..120.0)
        assertTrue(signed.min <= -80.0)
        assertTrue(signed.max >= 120.0)
        assertTrue("Scale must include zero", signed.ticks.any { it == 0.0 })

        val zero = niceChartScale(0.0..0.0)
        assertTrue(zero.max > zero.min)
        assertTrue(zero.ticks.size >= 2)
    }

    @Test fun formatChartTickFormatsIntegersDecimalsAndLargeValues() {
        assertEquals("0", formatChartTick(-0.0))
        assertEquals("250", formatChartTick(250.0))
        assertEquals("2.5", formatChartTick(2.5))
        assertEquals("150K", formatChartTick(150_000.0))
        assertEquals("1.5M", formatChartTick(1_500_000.0))
    }

    @Test fun iosChartSeriesPaletteHasSixDistinctColorsInLightAndDark() {
        assertEquals(6, ChartSeriesLight.size)
        assertEquals(6, ChartSeriesDark.size)
        assertEquals(6, ChartSeriesLight.toSet().size)
        assertEquals(6, ChartSeriesDark.toSet().size)
    }
}
