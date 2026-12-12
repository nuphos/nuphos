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
 * Frame times while an agent reply streams in: the fixture sends one message and its backend answers with
 * about 3,000 characters of Markdown as paced `text-delta` events over roughly twelve seconds, so every
 * frame re-renders a growing message. The setup block waits until the session has started the turn
 * (the request is issued, before the first delta), so the measured block covers the reply streaming in
 * until the session stops streaming after `atlas-stream-done`.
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
            device.awaitPhase(PHASE_STREAMING, 20_000)
        },
    ) {
        device.awaitPhase(PHASE_READY, 60_000)
    }
}
