package ai.nuphos.android.benchmark

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.SystemClock
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The application id of the build under test, passed by the Gradle module as `targetAppId`. */
internal val targetAppId: String
    get() = InstrumentationRegistry.getArguments().getString("targetAppId")
        ?: error("The benchmark module passes targetAppId; run it through Gradle")

internal const val FIXTURE_ACTIVITY = "ai.nuphos.android.benchmark.BenchmarkFixtureActivity"
internal const val SCENARIO_SCROLL = "scroll"
internal const val SCENARIO_STREAM = "stream"
internal const val PHASE_READY = "benchmark:ready"
private const val PHASE_POLL_MS = 1_000L

/** Launches the fixture conversation; a new task each time, so the previous activity is gone. */
internal fun MacrobenchmarkScope.startFixture(scenario: String) {
    val intent = Intent().setClassName(packageName, FIXTURE_ACTIVITY)
        .putExtra("scenario", scenario)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
    startActivityAndWait(intent)
}

/**
 * Asks the fixture activity to submit its prompt, so the streamed reply starts now and not at launch.
 * With [reportEnd] the fixture also tells this process when the reply has ended; see [ReplyEnd].
 */
internal fun MacrobenchmarkScope.sendPrompt(reportEnd: Boolean = false) {
    val context = InstrumentationRegistry.getInstrumentation().context
    val intent = Intent(BenchmarkContract.ACTION_SEND).setPackage(packageName)
    if (reportEnd) intent.putExtra(BenchmarkContract.EXTRA_REPORT_TO, context.packageName)
    context.sendBroadcast(intent)
}

/**
 * Receives the fixture's [BenchmarkContract.ACTION_DONE] broadcast, which it sends once the session
 * stops streaming. Waiting on it replaces polling the screen for the end of the reply: a poll queries
 * the accessibility tree of the app being measured every few hundred milliseconds for the whole stream,
 * and the broadcast costs it one send. Create it before [sendPrompt], close it when the block is done.
 */
internal class ReplyEnd : AutoCloseable {
    private val context: Context = InstrumentationRegistry.getInstrumentation().context
    private val ended = CountDownLatch(1)
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = ended.countDown()
    }

    init {
        context.registerReceiver(receiver, IntentFilter(BenchmarkContract.ACTION_DONE), Context.RECEIVER_EXPORTED)
    }

    /** Fails the iteration if the reply has not ended after [timeoutMs], instead of measuring a broken screen. */
    fun await(timeoutMs: Long) {
        check(ended.await(timeoutMs, TimeUnit.MILLISECONDS)) { "The reply did not end within ${timeoutMs}ms" }
    }

    override fun close() = context.unregisterReceiver(receiver)
}

/** Waits for the fixture to report [phase]; fails the iteration instead of measuring a broken screen. */
internal fun UiDevice.awaitPhase(phase: String, timeoutMs: Long) {
    val deadline = SystemClock.uptimeMillis() + timeoutMs
    val marker = By.desc(phase)
    while (!hasObject(marker)) {
        check(SystemClock.uptimeMillis() < deadline) { "The fixture never reached $phase within ${timeoutMs}ms" }
        SystemClock.sleep(PHASE_POLL_MS)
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
