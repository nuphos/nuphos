package ai.nuphos.android.session

import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.RuntimeHttpFailure
import ai.nuphos.android.session.OnboardingEvents.Reason
import ai.nuphos.android.session.OnboardingEvents.Step
import androidx.compose.runtime.saveable.SaverScope
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.IOException
import java.net.SocketTimeoutException

/** The names here are shared with iOS `OnboardingEvents`: a funnel reads both. */
class OnboardingEventsTest {
    private val sent = mutableListOf<Pair<String, Map<String, String>>>()
    private val track: (String, Map<String, String>) -> Unit = { event, properties -> sent += event to properties }
    private val events = OnboardingEvents(track = track)

    @Test fun stepsAndReasonsAreTheFixedLists() {
        assertEquals(listOf("ai_consent", "bots", "computer", "tools", "notifications", "claim", "connect_ai", "create_bot"),
            Step.entries.map { it.value })
        assertEquals(listOf("no_computer", "network", "unauthorized", "rejected", "server_error", "invalid_response", "other"),
            Reason.entries.map { it.value })
    }

    @Test fun eachEventCarriesItsStepAndOnlyAFailureAReason() {
        Step.entries.forEach { step ->
            sent.clear()
            events.viewed(step); events.completed(step); events.skipped(step)
            Reason.entries.forEach { events.failed(step, it) }
            val named = mapOf("step" to step.value)
            assertEquals(listOf("onboarding_step_viewed" to named, "onboarding_step_completed" to named, "onboarding_step_skipped" to named) +
                Reason.entries.map { "onboarding_step_failed" to named + ("reason" to it.value) }, sent)
        }
        sent.clear()
        events.finished()
        assertEquals(listOf("onboarding_completed" to emptyMap<String, String>()), sent)
    }

    @Test fun aStepIsViewedOncePerRunAndActsEveryTime() {
        repeat(3) { events.viewed(Step.Tools) }
        events.viewed(Step.Bots)
        repeat(2) { events.completed(Step.Tools); events.skipped(Step.Tools); events.failed(Step.Claim, Reason.Network) }
        assertEquals(listOf("tools", "bots"), sent.filter { it.first == "onboarding_step_viewed" }.map { it.second["step"] })
        assertEquals(6, sent.count { it.first != "onboarding_step_viewed" })
        // Another run, such as another account's, counts again.
        OnboardingEvents(track = track).viewed(Step.Tools)
        assertEquals(3, sent.count { it.first == "onboarding_step_viewed" })
    }

    @Test fun aRecreatedActivityIsTheSameRun() {
        events.viewed(Step.Bots); events.viewed(Step.Computer)
        val saver = OnboardingEvents.saver(track)
        val scope = object : SaverScope { override fun canBeSaved(value: Any) = true }
        val saved = with(saver) { scope.save(events) }!!
        val restored = saver.restore(saved)!!
        sent.clear()
        restored.viewed(Step.Bots); restored.viewed(Step.Computer); restored.viewed(Step.Tools)
        assertEquals(listOf("onboarding_step_viewed" to mapOf("step" to "tools")), sent)
    }

    @Test fun aFailureIsNamedByItsKindOnly() {
        val secret = "Ada's Bot at ada@example.com"
        val expected = listOf(
            IOException(secret) to "network",
            SocketTimeoutException(secret) to "network",
            SerializationException(secret) to "invalid_response",
            NuphosApi.Failure.InvalidResponse to "invalid_response",
            NuphosApi.Failure.Unauthorized to "unauthorized",
            NuphosApi.Failure.Http(401, secret) to "unauthorized",
            NuphosApi.Failure.Http(400, secret) to "rejected",
            NuphosApi.Failure.Http(422, secret) to "rejected",
            NuphosApi.Failure.Http(499, secret) to "rejected",
            NuphosApi.Failure.Http(500, secret) to "server_error",
            NuphosApi.Failure.Http(503, secret) to "server_error",
            NuphosApi.Failure.Http(302, secret) to "other",
            RuntimeHttpFailure(401, null, secret) to "unauthorized",
            RuntimeHttpFailure(409, "conflict", secret) to "rejected",
            RuntimeHttpFailure(502, null, secret) to "server_error",
            AgentChatApi.Conflict.Other("code", secret, 409) to "rejected",
            AgentChatApi.Conflict.Other("code", secret, 500) to "server_error",
            IllegalStateException(secret) to "other",
        )
        expected.forEach { (error, reason) -> assertEquals("$error", reason, Reason.of(error).value) }
    }
}
