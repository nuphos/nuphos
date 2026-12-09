package ai.nuphos.android.ui.chat

import ai.nuphos.android.R

/**
 * What the composer's trailing button does right now, as iOS `ComposerAction`
 * (ComposerAction.swift): the turn's state and what is typed decide between them.
 * The glyphs are the Lucide icons iOS draws for the same action.
 */
internal enum class ComposerAction(val icon: Int, val label: Int) {
    /** No turn is running, or the turn takes the message as it is: `arrow-up`. */
    Send(R.drawable.composer_lucide_arrow_up, R.string.send),
    /** A turn is running and nothing is typed: `square`. */
    Stop(R.drawable.composer_lucide_square, R.string.stop),
    /** A turn is running and it takes messages mid-flight: `corner-down-right`. */
    Steer(R.drawable.composer_lucide_corner_down_right, R.string.composer_send_to_current_reply),
    /** A turn is running that cannot take the message, so it waits its turn: `text-cursor-input`. */
    Queue(R.drawable.composer_lucide_text_cursor_input, R.string.composer_queue_message);

    companion object {
        /** iOS `ComposerAction.current(isStreaming:hasPayload:canSteer:sendsDuringTurn:canStop:)`. */
        fun current(isStreaming: Boolean, hasPayload: Boolean, canSteer: Boolean, sendsDuringTurn: Boolean, canStop: Boolean): ComposerAction {
            if (!isStreaming) return Send
            if (!hasPayload) return if (canStop) Stop else Send
            if (canSteer) return Steer
            if (sendsDuringTurn) return Send
            return Queue
        }
    }
}

/**
 * The composer's placeholder, as iOS `ChatComposerBar.prompt` (ChatComposerBar.swift:56-60):
 * a running turn asks for a message it takes now or one that waits; otherwise the composer
 * names who the message goes to. [hint] is what the field shows, [label] what it is called.
 */
internal enum class ComposerPrompt(val hint: Int, val label: Int) {
    Ask(R.string.ask_nuphos, R.string.composer_ask_nuphos),
    SendDuringTurn(R.string.composer_send_a_message_hint, R.string.composer_send_a_message),
    Queue(R.string.queue_message, R.string.composer_queue_a_message);

    companion object {
        fun current(isStreaming: Boolean, sendsDuringTurn: Boolean): ComposerPrompt = when {
            !isStreaming -> Ask
            sendsDuringTurn -> SendDuringTurn
            else -> Queue
        }
    }
}
