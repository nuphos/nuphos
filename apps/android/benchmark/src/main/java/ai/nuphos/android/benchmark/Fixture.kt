package ai.nuphos.android.benchmark

import android.content.Intent
import android.os.SystemClock
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2

/** The application id of the build under test, passed by the Gradle module as `targetAppId`. */
internal val targetAppId: String
    get() = InstrumentationRegistry.getArguments().getString("targetAppId")
        ?: error("The benchmark module passes targetAppId; run it through Gradle")

internal const val FIXTURE_ACTIVITY = "ai.nuphos.android.benchmark.BenchmarkFixtureActivity"
internal const val ACTION_SEND = "ai.nuphos.android.benchmark.SEND"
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

/** Asks the fixture activity to submit its prompt, so the streamed reply starts now and not at launch. */
internal fun MacrobenchmarkScope.sendPrompt() {
    InstrumentationRegistry.getInstrumentation().context.sendBroadcast(Intent(ACTION_SEND).setPackage(packageName))
}

/**
 * Waits for the fixture to report [phase]; fails the iteration instead of measuring a broken screen.
 * [pollMs] is how often the screen is queried; the default matches UiAutomator's own wait. A tighter poll
 * bounds how late a measured block ends after the phase changes, at the cost of one accessibility query
 * of the fixture screen per poll.
 */
internal fun UiDevice.awaitPhase(phase: String, timeoutMs: Long, pollMs: Long = 1_000) {
    val deadline = SystemClock.uptimeMillis() + timeoutMs
    val marker = By.desc(phase)
    while (!hasObject(marker)) {
        check(SystemClock.uptimeMillis() < deadline) { "The fixture never reached $phase within ${timeoutMs}ms" }
        SystemClock.sleep(pollMs)
    }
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
