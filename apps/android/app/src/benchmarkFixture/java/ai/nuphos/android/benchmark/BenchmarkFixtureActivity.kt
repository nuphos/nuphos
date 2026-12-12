package ai.nuphos.android.benchmark

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.navigation.compose.rememberNavController

/**
 * The screen the macrobenchmarks drive: the real [ConversationScreen] over [BenchmarkFixture]'s synthetic
 * backend. The intent extra [EXTRA_SCENARIO] picks the transcript. A two-pixel marker carries the fixture's
 * phase as a content description, so UiAutomator can wait for it: `benchmark:loading`, `benchmark:streaming`,
 * then `benchmark:ready`. It sits in the middle of the screen: UiAutomator only matches nodes that are
 * visible to the user, and a node under the status bar is not.
 */
class BenchmarkFixtureActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val scenario = intent.getStringExtra(EXTRA_SCENARIO) ?: BenchmarkFixture.SCENARIO_SCROLL
        val fixture = BenchmarkFixture.install(application as NuphosApplication, scenario)
        setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides fixture.auth, LocalAgentStore provides fixture.store) {
                    Box(Modifier.fillMaxSize()) {
                        ConversationScreen(BenchmarkFixture.SESSION_ID, false, { finish() }, rememberNavController())
                        PhaseMarker(
                            fixture.store.session(BenchmarkFixture.SESSION_ID, BenchmarkFixture.TITLE),
                            scenario,
                            Modifier.align(Alignment.Center),
                        )
                    }
                }
            }
        }
    }

    companion object {
        const val EXTRA_SCENARIO = "scenario"
    }
}

@Composable
private fun PhaseMarker(session: ChatSession, scenario: String, modifier: Modifier) {
    var sent by remember { mutableStateOf(false) }
    // Send once the session accepts input, not merely once it shows a transcript: from the second
    // launch on, the session first restores the kept transcript from the device, and it refuses
    // submissions until the fixture backend's load replaces it. A send refused then would never be retried.
    LaunchedEffect(session.needsLoad, session.canSubmit) {
        if (!session.needsLoad && session.canSubmit && scenario == BenchmarkFixture.SCENARIO_STREAM && !sent) {
            sent = session.send(BenchmarkFixture.PROMPT)
        }
    }
    // Derived from session state only. `loading` lasts until the fixture backend's transcript is in,
    // including the frames that show the transcript kept on the device. In the stream scenario the
    // marker reads `ready` for the frames between the transcript loading and the turn starting,
    // `streaming` from the moment the session starts the turn (the request is issued, before the first
    // delta) until the stream finishes, then `ready` again. The streaming benchmark waits for
    // `streaming` in its setup and for `ready` in its measured block, so it never observes that first `ready`.
    val phase = when {
        session.needsLoad -> "benchmark:loading"
        session.isStreaming -> "benchmark:streaming"
        else -> "benchmark:ready"
    }
    Box(modifier.size(2.dp).semantics { contentDescription = phase })
}
