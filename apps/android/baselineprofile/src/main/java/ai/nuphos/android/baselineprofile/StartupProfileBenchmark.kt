package ai.nuphos.android.baselineprofile

import androidx.benchmark.macro.BaselineProfileMode
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What the Baseline Profile buys at cold start: the same launch with no compilation and with the profile
 * from the APK. Run after `:app:generateBaselineProfile`; the profile variant fails when the APK has none.
 */
@RunWith(AndroidJUnit4::class)
class StartupProfileBenchmark {
    @get:Rule val benchmark = MacrobenchmarkRule()

    private val targetAppId: String
        get() = InstrumentationRegistry.getArguments().getString("targetAppId")
            ?: error("The baselineprofile module passes targetAppId; run it through Gradle")

    @Test fun coldStartNoCompilation() = coldStart(CompilationMode.None())

    @Test fun coldStartWithBaselineProfile() = coldStart(CompilationMode.Partial(BaselineProfileMode.Require))

    private fun coldStart(compilationMode: CompilationMode) = benchmark.measureRepeated(
        packageName = targetAppId,
        metrics = listOf(StartupTimingMetric()),
        compilationMode = compilationMode,
        startupMode = StartupMode.COLD,
        iterations = 10,
    ) {
        pressHome()
        startActivityAndWait()
    }
}
