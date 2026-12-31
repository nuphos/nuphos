package ai.nuphos.android.chats

import ai.nuphos.android.model.DecisionQuestion
import ai.nuphos.android.session.FormEntry
import org.junit.Assert.*
import org.junit.Test

class DecisionSheetTest {
    @Test fun recommendationsArePlainTextUntilPicked() {
        val options = listOf("South", "East (Recommended)", "West（建議）")
        for (multi in listOf(false, true)) {
            val question = DecisionQuestion("Regions?", options, multiSelect = multi)
            val entry = FormEntry.start(question)
            assertFalse(entry.answered)
            assertTrue(entry.picked.isEmpty())
            assertEquals(listOf(options[1]), entry.toggle(options[1], multi).picked)
        }
    }
}
