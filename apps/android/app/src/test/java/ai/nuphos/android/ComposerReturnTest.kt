package ai.nuphos.android

import ai.nuphos.android.ui.chat.composerReturnSends
import androidx.compose.ui.input.key.Key
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A hardware Return sends, as iOS ComposerReturn does; everything else keeps editing. */
class ComposerReturnTest {
    @Test fun hardwareReturnAndKeypadEnterSend() {
        assertTrue(composerReturnSends(Key.Enter, shift = false, hardware = true, composing = false))
        assertTrue(composerReturnSends(Key.NumPadEnter, shift = false, hardware = true, composing = false))
    }

    @Test fun shiftReturnBreaksTheLine() {
        assertFalse(composerReturnSends(Key.Enter, shift = true, hardware = true, composing = false))
    }

    @Test fun onScreenKeyboardReturnIsLeftToTheField() {
        assertFalse(composerReturnSends(Key.Enter, shift = false, hardware = false, composing = false))
    }

    @Test fun returnThatCommitsAnImeCompositionDoesNotSend() {
        assertFalse(composerReturnSends(Key.Enter, shift = false, hardware = true, composing = true))
    }

    @Test fun otherKeysNeverSend() {
        assertFalse(composerReturnSends(Key.A, shift = false, hardware = true, composing = false))
        assertFalse(composerReturnSends(Key.Tab, shift = false, hardware = true, composing = false))
    }
}
