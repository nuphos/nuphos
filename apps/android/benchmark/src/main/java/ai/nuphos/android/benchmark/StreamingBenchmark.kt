package ai.nuphos.android.benchmark

import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.ExperimentalMetricApi
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.MemoryUsageMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Frame times while an agent reply streams in: the fixture's backend answers one message with about
 * 2,000 characters of Markdown as paced `text-delta` events over roughly twelve seconds, so every frame
 * re-renders a growing message. The setup block waits for the conversation to be loaded and idle; the
 * measured block then sends the prompt itself and waits for the session to stop streaming, so it covers
 * the request, the whole reply from the first delta, and the end of the stream (`atlas-stream-done`).
 * The end is detected by polling the fixture's phase marker every [END_POLL_MS], which bounds how far
 * past the last event the block runs.
 */
@OptIn(ExperimentalMetricApi::class)
@RunWith(AndroidJUnit4::class)
class StreamingBenchmark {
    @get:Rule val benchmark = MacrobenchmarkRule()

    @Test fun streamReply() = benchmark.measureRepeated(
        packageName = targetAppId,
        metrics = listOf(FrameTimingMetric(), MemoryUsageMetric(MemoryUsageMetric.Mode.Max)),
        compilationMode = CompilationMode.Full(),
        iterations = 5,
        setupBlock = {
            pressHome()
            startFixture(SCENARIO_STREAM)
            device.awaitPhase(PHASE_READY, 20_000)
        },
    ) {
        sendPrompt()
        device.awaitPhase(PHASE_STREAMING, 10_000, pollMs = END_POLL_MS)
        device.awaitPhase(PHASE_READY, 60_000, pollMs = END_POLL_MS)
    }

    private companion object {
        const val END_POLL_MS = 150L
    }
}
