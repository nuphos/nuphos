package ai.nuphos.android.ui.chat

import ai.nuphos.android.data.SessionConfigState
import ai.nuphos.android.model.RuntimeIdentity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskComposerParityTest {
    private fun config(fastValue: String? = null, status: String = "ready"): SessionConfigState {
        val options = buildList {
            add(
                SessionConfigState.Option(
                    id = "model",
                    name = "Model",
                    kind = "model",
                    currentValue = "claude-sonnet-4-6",
                    options = listOf(SessionConfigState.Choice("claude-sonnet-4-6", "Sonnet 4.6")),
                ),
            )
            if (fastValue != null) {
                add(
                    SessionConfigState.Option(
                        id = "fast",
                        name = "Fast",
                        kind = "fast",
                        currentValue = fastValue,
                        options = listOf(
                            SessionConfigState.Choice("off", "Off"),
                            SessionConfigState.Choice("on", "On"),
                        ),
                    ),
                )
            }
        }
        return SessionConfigState(status = status, options = options)
    }

    @Test fun sessionConfigIsFastMatchesIosRule() {
        assertFalse(config(fastValue = null).isFast)
        assertFalse(config(fastValue = "").isFast)
        assertFalse(config(fastValue = "off").isFast)
        assertTrue(config(fastValue = "on").isFast)
        assertTrue(config(fastValue = "enabled").isFast)
    }

    @Test fun runtimeIdentityDetailFormatsChipTitles() {
        assertEquals("Claude Code · MacBook Pro", RuntimeIdentity.detail("claude-code", "MacBook Pro"))
        assertEquals("Codex", RuntimeIdentity.detail("codex", "Codex"))
        assertEquals("Codex", RuntimeIdentity.detail("codex", null))
        assertEquals("claude", RuntimeIdentity.logo("claude-code"))
        assertEquals("openai", RuntimeIdentity.logo("codex"))
    }

    @Test fun composerPromptAndActionStayAlignedWithIos() {
        assertEquals(ComposerPrompt.Ask, ComposerPrompt.current(isStreaming = false, sendsDuringTurn = false))
        assertEquals(ComposerPrompt.SendDuringTurn, ComposerPrompt.current(isStreaming = true, sendsDuringTurn = true))
        assertEquals(ComposerPrompt.Queue, ComposerPrompt.current(isStreaming = true, sendsDuringTurn = false))

        assertEquals(ComposerAction.Stop, ComposerAction.current(isStreaming = true, hasPayload = false, canSteer = false, sendsDuringTurn = false, canStop = true))
        assertEquals(ComposerAction.Queue, ComposerAction.current(isStreaming = true, hasPayload = true, canSteer = false, sendsDuringTurn = false, canStop = true))
        assertEquals(ComposerAction.Steer, ComposerAction.current(isStreaming = true, hasPayload = true, canSteer = true, sendsDuringTurn = false, canStop = true))
        assertEquals(ComposerAction.Send, ComposerAction.current(isStreaming = true, hasPayload = true, canSteer = false, sendsDuringTurn = true, canStop = true))
    }
}
