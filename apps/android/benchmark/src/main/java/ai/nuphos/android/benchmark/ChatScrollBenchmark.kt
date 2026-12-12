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
 * Frame times while flinging through a long transcript (160 messages of Markdown, reasoning and tool
 * parts) on the real conversation screen, plus the process's peak memory while doing so.
 */
@OptIn(ExperimentalMetricApi::class)
@RunWith(AndroidJUnit4::class)
class ChatScrollBenchmark {
    @get:Rule val benchmark = MacrobenchmarkRule()

    @Test fun flingLongTranscript() = benchmark.measureRepeated(
        packageName = targetAppId,
        metrics = listOf(FrameTimingMetric(), MemoryUsageMetric(MemoryUsageMetric.Mode.Max)),
        compilationMode = CompilationMode.Full(),
        iterations = 8,
        setupBlock = {
            pressHome()
            startFixture(SCENARIO_SCROLL)
            device.awaitPhase(PHASE_READY, 20_000)
        },
    ) {
        device.flingThrough(device.transcript(), flings = 4)
    }
}
