package ai.nuphos.android.widget

import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test

/** The Bot widgets carry no red: no attention color or dot exists for a view to use. */
class BotWidgetNoRedTest {
    private val res = File("src/main/res")

    @Test fun noWidgetColorOrDotIsRed() {
        val offenders = res.walkTopDown().filter { it.isFile && (it.name.startsWith("widget_dot") || it.name == "colors_widget.xml") }
            .filter { Regex("attention|error|danger|\\bred\\b", RegexOption.IGNORE_CASE).containsMatchIn(it.name + it.readText()) }
            .map { it.name }.toList()
        assertTrue("Red in the Bot widgets: $offenders", offenders.isEmpty())
    }
}
