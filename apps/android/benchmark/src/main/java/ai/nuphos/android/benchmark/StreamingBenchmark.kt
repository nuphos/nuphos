package ai.nuphos.android.benchmark

import android.os.SystemClock
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.ExperimentalMetricApi
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.MacrobenchmarkScope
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
 * The fixture reports the end with a broadcast ([ReplyEnd]), so the block does not query the screen while
 * it streams, and it runs [SETTLE_MS] past that so the last frame is inside it.
 *
 * Macrobenchmark pools the frames of all iterations before it takes percentiles, and the first stream
 * after install is slower than the rest (classes, caches and fonts are touched for the first time), which
 * alone moved P99 by more than 100 %. The first iteration therefore streams one reply in its setup block,
 * outside the measurement, and every measured iteration is a second-or-later stream.
 */
@OptIn(ExperimentalMetricApi::class)
@RunWith(AndroidJUnit4::class)
class StreamingBenchmark {
    @get:Rule val benchmark = MacrobenchmarkRule()

    private var warmedUp = false
    private var replyEnd: ReplyEnd? = null

    @Test fun streamReply() = benchmark.measureRepeated(
        packageName = targetAppId,
        metrics = listOf(FrameTimingMetric(), MemoryUsageMetric(MemoryUsageMetric.Mode.Max)),
        compilationMode = CompilationMode.Full(),
        iterations = 5,
        setupBlock = {
            pressHome()
            startFixture(SCENARIO_STREAM)
            device.awaitPhase(PHASE_READY, 20_000)
            if (!warmedUp) {
                warmUp()
                warmedUp = true
            }
            replyEnd = ReplyEnd()
        },
    ) {
        val end = checkNotNull(replyEnd)
        try {
            sendPrompt(reportEnd = true)
            end.await(REPLY_TIMEOUT_MS)
            SystemClock.sleep(SETTLE_MS)
        } finally {
            end.close()
        }
    }

    /** Streams one reply that is not measured, then relaunches the fixture the way every iteration does. */
    private fun MacrobenchmarkScope.warmUp() {
        ReplyEnd().use { end ->
            sendPrompt(reportEnd = true)
            end.await(REPLY_TIMEOUT_MS)
        }
        pressHome()
        startFixture(SCENARIO_STREAM)
        device.awaitPhase(PHASE_READY, 20_000)
    }

    private companion object {
        const val REPLY_TIMEOUT_MS = 70_000L
        const val SETTLE_MS = 100L
    }
}
