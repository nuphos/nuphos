package ai.nuphos.android

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.model.AgentConversation
import ai.nuphos.android.model.HistoryTime
import ai.nuphos.android.model.Words
import ai.nuphos.android.ui.chats.ChatRow
import ai.nuphos.android.ui.theme.NuphosTheme
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.format.TextStyle
import java.util.Locale
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Synthetic chats only: a Chats row dates its last activity with the iOS-style stamp, not an age. Never touches a live API. */
@RunWith(AndroidJUnit4::class)
class ChatRowStampDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val zone = ZoneId.systemDefault()
    private val locale = Locale.getDefault()

    @Before fun words() { Words.context = InstrumentationRegistry.getInstrumentation().targetContext }

    private fun chat(id: String, at: Instant) = AgentConversation(sessionId = id, title = id, kind = "channel", lastActiveAt = at)

    @Test fun rowsShowTheClockTimeYesterdayAndTheWeekday() {
        // Noon, so the same calendar day holds whichever hour the test runs.
        val today = LocalDate.now(zone).atTime(12, 0).atZone(zone)
        val yesterday = today.minusDays(1).toInstant()
        val threeDays = today.minusDays(3)
        val tenDays = today.minusDays(10)
        compose.setContent {
            NuphosTheme {
                Column {
                    for (c in listOf(chat("alpha", today.toInstant()), chat("beta", yesterday), chat("gamma", threeDays.toInstant()), chat("delta", tenDays.toInstant()))) {
                        ChatRow(c, typing = false, selected = false, opening = false, pinned = false, pinEnabled = false, onPin = {}, onOpen = {})
                    }
                }
            }
        }
        val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).withZone(zone).format(today)
        compose.onNodeWithText(time).assertIsDisplayed()
        compose.onNodeWithText(Words(R.string.convtext_yesterday)).assertIsDisplayed()
        compose.onNodeWithText(DayOfWeek.from(threeDays).getDisplayName(TextStyle.FULL, locale)).assertIsDisplayed()
        compose.onNodeWithText(HistoryTime.stamp(tenDays.toInstant(), today.toInstant(), zone, locale)).assertIsDisplayed()
        // The relative ages the row used to show are gone.
        for (age in listOf("now", "1 day", "3 days", "24 hrs", "1 hr")) compose.onNodeWithText(age).assertDoesNotExist()
    }
}
