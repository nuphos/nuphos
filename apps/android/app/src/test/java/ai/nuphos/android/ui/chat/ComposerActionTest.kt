package ai.nuphos.android.ui.chat

import ai.nuphos.android.R
import org.junit.Assert.assertEquals
import org.junit.Test

/** The table iOS `ComposerAction.current` and `ChatComposerBar.prompt` decide by. */
class ComposerActionTest {
    private fun action(streaming: Boolean = true, payload: Boolean = true, steer: Boolean = false, sends: Boolean = false, stop: Boolean = false) =
        ComposerAction.current(isStreaming = streaming, hasPayload = payload, canSteer = steer, sendsDuringTurn = sends, canStop = stop)

    @Test fun withoutATurnTheButtonSends() {
        assertEquals(ComposerAction.Send, action(streaming = false))
        assertEquals(ComposerAction.Send, action(streaming = false, payload = false, steer = true, sends = true, stop = true))
    }

    @Test fun aRunningTurnWithNothingTypedStopsWhenItCan() {
        assertEquals(ComposerAction.Stop, action(payload = false, stop = true))
        assertEquals(ComposerAction.Send, action(payload = false))
    }

    @Test fun aDraftGoesIntoTheTurnThatTakesIt() {
        assertEquals(ComposerAction.Steer, action(steer = true, sends = true, stop = true))
        assertEquals(ComposerAction.Send, action(sends = true, stop = true))
    }

    @Test fun aDraftTheTurnCannotTakeQueues() {
        assertEquals(ComposerAction.Queue, action())
        assertEquals(ComposerAction.Queue, action(stop = true))
    }

    @Test fun eachActionDrawsItsIosGlyphAndLabel() {
        assertEquals(R.drawable.composer_lucide_arrow_up to R.string.send, ComposerAction.Send.icon to ComposerAction.Send.label)
        assertEquals(R.drawable.composer_lucide_square to R.string.stop, ComposerAction.Stop.icon to ComposerAction.Stop.label)
        assertEquals(R.drawable.composer_lucide_corner_down_right to R.string.composer_send_to_current_reply,
            ComposerAction.Steer.icon to ComposerAction.Steer.label)
        assertEquals(R.drawable.composer_lucide_text_cursor_input to R.string.composer_queue_message,
            ComposerAction.Queue.icon to ComposerAction.Queue.label)
    }

    @Test fun thePromptFollowsTheTurn() {
        assertEquals(ComposerPrompt.Ask, ComposerPrompt.current(isStreaming = false, sendsDuringTurn = false))
        // A native runtime that isn't running a turn still asks, whatever it would do during one.
        assertEquals(ComposerPrompt.Ask, ComposerPrompt.current(isStreaming = false, sendsDuringTurn = true))
        assertEquals(ComposerPrompt.SendDuringTurn, ComposerPrompt.current(isStreaming = true, sendsDuringTurn = true))
        assertEquals(ComposerPrompt.Queue, ComposerPrompt.current(isStreaming = true, sendsDuringTurn = false))
    }

    @Test fun thePromptShowsAndNamesTheSameWords() {
        assertEquals(R.string.composer_send_a_message_hint to R.string.composer_send_a_message,
            ComposerPrompt.SendDuringTurn.hint to ComposerPrompt.SendDuringTurn.label)
        assertEquals(R.string.queue_message to R.string.composer_queue_a_message, ComposerPrompt.Queue.hint to ComposerPrompt.Queue.label)
        assertEquals(R.string.ask_nuphos to R.string.composer_ask_nuphos, ComposerPrompt.Ask.hint to ComposerPrompt.Ask.label)
    }
}
