package ai.nuphos.android.baselineprofile

import android.content.Intent
import ai.nuphos.android.benchmark.BenchmarkContract
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The journeys a Baseline Profile should cover: a cold start to the first screen, and the conversation
 * screen loading, scrolling and streaming a reply. The conversation runs over the app's synthetic
 * benchmark fixture, so no account or network is involved.
 *
 * `:app:generateBaselineProfile` runs these on a connected device (the emulator must be an AOSP image
 * without Google APIs, or a rooted device) and writes the profiles under app/src/release/generated.
 */
@RunWith(AndroidJUnit4::class)
class BaselineProfileGenerator {
    @get:Rule val rule = BaselineProfileRule()

    private val targetAppId: String
        get() = InstrumentationRegistry.getArguments().getString("targetAppId")
            ?: error("The baselineprofile module passes targetAppId; run it through Gradle")

    @Test fun startup() = rule.collect(packageName = targetAppId, includeInStartupProfile = true) {
        pressHome()
        startActivityAndWait()
    }

    @Test fun conversation() = rule.collect(packageName = targetAppId) {
        pressHome()
        startFixture("scroll")
        awaitPhase("benchmark:ready")
        val list = device.findObjects(By.scrollable(true)).maxBy { it.visibleBounds.width() * it.visibleBounds.height() }
        list.setGestureMargin(device.displayWidth / 5)
        repeat(3) { list.fling(Direction.UP) }
        repeat(3) { list.fling(Direction.DOWN) }
        device.waitForIdle()

        startFixture("stream")
        awaitPhase("benchmark:ready")
        // The fixture streams only when asked, so the journey covers the whole reply.
        InstrumentationRegistry.getInstrumentation().context
            .sendBroadcast(Intent(BenchmarkContract.ACTION_SEND).setPackage(packageName))
        awaitPhase("benchmark:streaming")
        awaitPhase("benchmark:ready", timeoutMs = 60_000)
    }

    private fun MacrobenchmarkScope.startFixture(scenario: String) {
        val intent = Intent().setClassName(packageName, "ai.nuphos.android.benchmark.BenchmarkFixtureActivity")
            .putExtra("scenario", scenario)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        startActivityAndWait(intent)
    }

    private fun MacrobenchmarkScope.awaitPhase(phase: String, timeoutMs: Long = 20_000) {
        check(device.wait(Until.hasObject(By.desc(phase)), timeoutMs)) { "The fixture never reached $phase within ${timeoutMs}ms" }
    }
}
