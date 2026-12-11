package ai.nuphos.android

import ai.nuphos.android.ui.components.htmlImagesAsMarkdown
import org.junit.Assert.assertEquals
import org.junit.Test

/** `<img>` tags become Markdown images, as iOS shows them (#6426). */
class HtmlImagesTest {
    private val a = "https://example.com/a.png"

    @Test fun aTagOnItsOwnLineBecomesAnImage() {
        assertEquals("Tag:\n\n![]($a)\n\nEnd.", htmlImagesAsMarkdown("Tag:\n\n<img src=\"$a\" width=\"260\">\n\nEnd."))
        assertEquals("![A \\[1\\]]($a)", htmlImagesAsMarkdown("<IMG alt=\"A [1]\" src='$a' />"))
    }

    @Test fun aTagInATableCellBecomesAnImage() {
        assertEquals("| A | B |\n|---|---|\n| ![]($a) | ![]($a) |",
            htmlImagesAsMarkdown("| A | B |\n|---|---|\n| ![]($a) | <img src=\"$a\" width=\"120\"> |"))
    }

    @Test fun anHttpSourceAndCodeStayAsWritten() {
        for (text in listOf(
            "<img src=\"http://example.com/a.png\">",
            "<img width=\"10\">",
            "Use `<img src=\"$a\">` to embed.",
            "```html\n<img src=\"$a\">\n```",
            "~~~~\n```\n<img src=\"$a\">\n~~~~",
            "    <img src=\"$a\">",
            "![x]($a)",
        )) assertEquals(text, htmlImagesAsMarkdown(text))
    }

    @Test fun aTagAfterAClosedFenceBecomesAnImage() {
        assertEquals("```\ncode\n```\n![]($a)", htmlImagesAsMarkdown("```\ncode\n```\n<img src=\"$a\">"))
    }

    @Test fun aSourceKeepsItsQueryAndParentheses() {
        assertEquals("![](https://example.com/a%281%29.png?w=1&h=2)",
            htmlImagesAsMarkdown("<img src=\"https://example.com/a(1).png?w=1&amp;h=2\">"))
    }
}
