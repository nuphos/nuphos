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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import androidx.navigation.compose.rememberNavController
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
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
 * way the measured block starts right before the request, not some seconds into the reply. When the
 * broadcast names a package in [BenchmarkContract.EXTRA_REPORT_TO], the activity answers with
 * [BenchmarkContract.ACTION_DONE] once the reply has ended, so the benchmark need not poll the screen.
 */
class BenchmarkFixtureActivity : ComponentActivity() {
    private val sendReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            sendPrompt(intent.getStringExtra(BenchmarkContract.EXTRA_REPORT_TO))
        }
    }
    private lateinit var session: ChatSession

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val scenario = intent.getStringExtra(EXTRA_SCENARIO) ?: BenchmarkFixture.SCENARIO_SCROLL
        val fixture = BenchmarkFixture.install(application as NuphosApplication, scenario)
        session = fixture.store.session(BenchmarkFixture.SESSION_ID, BenchmarkFixture.TITLE)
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

    override fun onStart() {
        super.onStart()
        // Exported on purpose: the benchmark test process sends the broadcast. This activity only exists
        // in the benchmark builds, and the receiver does nothing beyond submitting the fixture prompt.
        // Registered while the activity is visible, so a previous iteration's activity never answers.
        registerReceiver(sendReceiver, IntentFilter(BenchmarkContract.ACTION_SEND), Context.RECEIVER_EXPORTED)
    }

    override fun onStop() {
        unregisterReceiver(sendReceiver)
        super.onStop()
    }

    /**
     * Submits the prompt as soon as the session accepts input. The benchmark only asks once the marker
     * reads `ready`, so the first attempt normally succeeds; the retries cover a submission the session
     * refuses while it still shows the transcript kept on the device from a previous launch.
     */
    private fun sendPrompt(reportTo: String?) {
        lifecycleScope.launch {
            repeat(SEND_ATTEMPTS) {
                if (!session.needsLoad && session.canSubmit && session.send(BenchmarkFixture.PROMPT)) {
                    if (reportTo != null) reportEndOfReply(reportTo)
                    return@launch
                }
                delay(SEND_RETRY_MS)
            }
            Log.w(TAG, "The fixture session refused the benchmark prompt $SEND_ATTEMPTS times")
        }
    }

    /** Tells [reportTo] when the session that just accepted the prompt has streamed its reply and stopped. */
    private suspend fun reportEndOfReply(reportTo: String) {
        snapshotFlow { session.isStreaming }.first { it }
        snapshotFlow { session.isStreaming }.first { !it }
        sendBroadcast(Intent(BenchmarkContract.ACTION_DONE).setPackage(reportTo))
    }

    companion object {
        const val EXTRA_SCENARIO = "scenario"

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
