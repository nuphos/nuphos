package ai.nuphos.android

import ai.nuphos.android.ui.chats.EditBotSheet
import ai.nuphos.android.ui.theme.NuphosTheme
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class EditBotSheetDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    /** The Bot changed elsewhere while the sheet was open: renaming it must send the name alone (#8438). */
    @Test fun renamingKeepsInstructionsChangedElsewhere() {
        var instructions by mutableStateOf("Old text.")
        var saved: List<Any?>? = null
        compose.setContent {
            NuphosTheme {
                EditBotSheet(
                    botId = "bot", title = "Pip", avatar = "07-ada", background = null,
                    instructions = instructions, pickable = null,
                    onUploadPhoto = { "" },
                    onSave = { title, face, text -> saved = listOf(title, face, text) }, onDismiss = {},
                )
            }
        }
        compose.onNodeWithTag("edit-bot-name").assertExists()
        compose.runOnIdle { instructions = "Newer text written elsewhere." }
        compose.onNodeWithTag("edit-bot-name").performTextReplacement("Pip v2")
        compose.onNodeWithTag("edit-bot-save").performClick()
        compose.waitForIdle()
        assertEquals(listOf("Pip v2", null, null), saved)
    }
}
