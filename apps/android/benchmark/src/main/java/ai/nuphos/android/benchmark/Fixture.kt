package ai.nuphos.android.benchmark

import android.content.Intent
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until

/** The application id of the build under test, passed by the Gradle module as `targetAppId`. */
internal val targetAppId: String
    get() = InstrumentationRegistry.getArguments().getString("targetAppId")
        ?: error("The benchmark module passes targetAppId; run it through Gradle")

internal const val FIXTURE_ACTIVITY = "ai.nuphos.android.benchmark.BenchmarkFixtureActivity"
internal const val SCENARIO_SCROLL = "scroll"
internal const val SCENARIO_STREAM = "stream"
internal const val PHASE_LOADING = "benchmark:loading"
internal const val PHASE_STREAMING = "benchmark:streaming"
internal const val PHASE_READY = "benchmark:ready"

/** Launches the fixture conversation; a new task each time, so the previous activity is gone. */
internal fun MacrobenchmarkScope.startFixture(scenario: String) {
    val intent = Intent().setClassName(packageName, FIXTURE_ACTIVITY)
        .putExtra("scenario", scenario)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    startActivityAndWait(intent)
}

/** Waits for the fixture to report [phase]; fails the iteration instead of measuring a broken screen. */
internal fun UiDevice.awaitPhase(phase: String, timeoutMs: Long) {
    check(wait(Until.hasObject(By.desc(phase)), timeoutMs)) { "The fixture never reached $phase within ${timeoutMs}ms" }
}

/** The transcript list: the largest scrollable on screen. */
internal fun UiDevice.transcript(): UiObject2 {
    val lists = findObjects(By.scrollable(true))
    check(lists.isNotEmpty()) { "No scrollable transcript on screen" }
    return lists.maxBy { it.visibleBounds.width() * it.visibleBounds.height() }
        .also { it.setGestureMargin(displayWidth / 5) }
}

/** Flings the transcript to the top and back to the bottom, the way a reader catches up on a long chat. */
internal fun UiDevice.flingThrough(list: UiObject2, flings: Int) {
    repeat(flings) { list.fling(Direction.UP) }
    repeat(flings) { list.fling(Direction.DOWN) }
    waitForIdle()
}
