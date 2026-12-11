package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.Words
import ai.nuphos.android.session.ConversationNesting
import ai.nuphos.android.session.HistoryStatus
import ai.nuphos.android.ui.agent.ConversationRow
import android.content.Context
import android.content.res.Configuration
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Locale
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** A Task's status reads the same outside English: the spinner and a folded family's order. Local data only. */
@RunWith(AndroidJUnit4::class)
class HistoryStatusLocaleDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext
    private val saved = Words.context
    private val zh: Context = app.createConfigurationContext(Configuration(app.resources.configuration).apply { setLocale(Locale.forLanguageTag("zh-TW")) })

    @After fun restore() { Words.context = saved }

    private fun row(id: String, phase: String? = null, parent: String? = null) = AgentConversation(id, "team", "Synthetic $id",
        isOwner = true, parentSessionId = parent,
        runtimeState = phase?.let { JsonValue.parse("""{"schemaVersion":2,"state":"active","phase":"$it","epoch":"e","revision":1}""") })

    private fun label(row: AgentConversation): String? {
        val now = 100.0
        return HistoryStatus.observe(row, now).label(now)
    }

    @Test fun foldedFamilyShowsRunningOverPausedInChinese() {
        Words.context = zh
        val rows = listOf(row("root"), row("paused", "resume_disconnected", "root"), row("running", "working", "root"))
        val folded = ConversationNesting.nest(rows, folded = setOf("root")).rows.single()
        val status = ConversationNesting.status(folded, ::label)
        assertNotEquals("Running", zh.getString(R.string.convtext_status_running))
        assertEquals(zh.getString(R.string.convtext_status_running), status)
    }

    @Test fun runningRowShowsSpinnerInChinese() {
        Words.context = zh
        val running = row("running", "working")
        compose.setContent {
            CompositionLocalProvider(LocalContext provides zh, LocalConfiguration provides zh.resources.configuration) {
                MaterialTheme { ConversationRow(running, label(running), onClick = {}) }
            }
        }
        compose.onNode(hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate), useUnmergedTree = true).assertExists()
    }
}
