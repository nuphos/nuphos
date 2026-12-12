package ai.nuphos.android.benchmark

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.session.ChatSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.theme.NuphosTheme
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import androidx.navigation.compose.rememberNavController
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The screen the macrobenchmarks drive: the real [ConversationScreen] over [BenchmarkFixture]'s synthetic
 * backend. The intent extra [EXTRA_SCENARIO] picks the transcript. A two-pixel marker carries the fixture's
 * phase as a content description, so UiAutomator can wait for it: `benchmark:loading`, `benchmark:streaming`,
 * then `benchmark:ready`. It sits in the middle of the screen: UiAutomator only matches nodes that are
 * visible to the user, and a node under the status bar is not.
 *
 * The stream scenario does not start on its own: the benchmark sends the [ACTION_SEND] broadcast from
 * inside its measured block, and the activity then submits [BenchmarkFixture.PROMPT] to the session. That
 * way the measured block starts right before the request, not some seconds into the reply.
 */
class BenchmarkFixtureActivity : ComponentActivity() {
    private val sendReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            sendPrompt()
        }
    }
    private lateinit var session: ChatSession

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val scenario = intent.getStringExtra(EXTRA_SCENARIO) ?: BenchmarkFixture.SCENARIO_SCROLL
        val fixture = BenchmarkFixture.install(application as NuphosApplication, scenario)
        session = fixture.store.session(BenchmarkFixture.SESSION_ID, BenchmarkFixture.TITLE)
        // Exported on purpose: the benchmark test process sends the broadcast. This activity only exists
        // in the benchmark builds, and the receiver does nothing beyond submitting the fixture prompt.
        registerReceiver(sendReceiver, IntentFilter(ACTION_SEND), Context.RECEIVER_EXPORTED)
        setContent {
            NuphosTheme {
                CompositionLocalProvider(LocalAuthSession provides fixture.auth, LocalAgentStore provides fixture.store) {
                    Box(Modifier.fillMaxSize()) {
                        ConversationScreen(BenchmarkFixture.SESSION_ID, false, { finish() }, rememberNavController())
                        PhaseMarker(session, Modifier.align(Alignment.Center))
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        unregisterReceiver(sendReceiver)
        super.onDestroy()
    }

    /**
     * Submits the prompt as soon as the session accepts input. The benchmark only asks once the marker
     * reads `ready`, so the first attempt normally succeeds; the retries cover a submission the session
     * refuses while it still shows the transcript kept on the device from a previous launch.
     */
    private fun sendPrompt() {
        lifecycleScope.launch {
            repeat(SEND_ATTEMPTS) {
                if (!session.needsLoad && session.canSubmit && session.send(BenchmarkFixture.PROMPT)) return@launch
                delay(SEND_RETRY_MS)
            }
            Log.w(TAG, "The fixture session refused the benchmark prompt $SEND_ATTEMPTS times")
        }
    }

    companion object {
        const val EXTRA_SCENARIO = "scenario"

        /** Broadcast action the benchmark sends to start the streamed reply; package-restricted by the sender. */
        const val ACTION_SEND = "ai.nuphos.android.benchmark.SEND"
        private const val TAG = "BenchmarkFixture"
        private const val SEND_ATTEMPTS = 40
        private const val SEND_RETRY_MS = 50L
    }
}

@Composable
private fun PhaseMarker(session: ChatSession, modifier: Modifier) {
    // Derived from session state only. `loading` lasts until the fixture backend's transcript is in,
    // including the frames that show the transcript kept on the device. `streaming` runs from the moment
    // the session starts the turn (the request is issued, before the first delta) until the stream
    // finishes; `ready` is everything else, so in the stream scenario the marker reads `ready` before the
    // benchmark triggers the send and again once the reply is complete.
    val phase = when {
        session.needsLoad -> "benchmark:loading"
        session.isStreaming -> "benchmark:streaming"
        else -> "benchmark:ready"
    }
    Box(modifier.size(2.dp).semantics { contentDescription = phase })
}
