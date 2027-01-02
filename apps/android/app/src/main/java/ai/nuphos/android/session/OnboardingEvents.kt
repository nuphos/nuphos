package ai.nuphos.android.session

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.NuphosApi
import ai.nuphos.android.data.RuntimeHttpFailure
import androidx.compose.runtime.Composable
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import kotlinx.serialization.SerializationException
import java.io.IOException

/**
 * How far an account gets between sign-in and its first Bot, as iOS `OnboardingEvents`. Sent through
 * [Analytics], so "Send usage data", debug builds and self-hosted servers apply here too. Steps and
 * reasons are fixed lists: no name, face, tool, team or error text is sent.
 */
class OnboardingEvents(seen: Collection<Step> = emptyList(), private val track: (String, Map<String, String>) -> Unit) {
    enum class Step(val value: String) {
        AiConsent("ai_consent"),
        Bots("bots"),
        Computer("computer"),
        Tools("tools"),
        Notifications("notifications"),
        Claim("claim"),
        /** Connecting an AI subscription, between the claim and the first Bot. */
        ConnectAi("connect_ai"),
        CreateBot("create_bot"),
    }

    enum class Reason(val value: String) {
        /** The free computer did not appear, reported an error, or cannot take an AI subscription yet. */
        NoComputer("no_computer"),
        Network("network"),
        /** Signed out, or a fresh sign-in or code is needed. [NuphosApi] reads also report most 403s this way. */
        Unauthorized("unauthorized"),
        /** The server refused the request (any other 4xx). */
        Rejected("rejected"),
        /** The server failed (5xx). */
        ServerError("server_error"),
        InvalidResponse("invalid_response"),
        Other("other");

        companion object {
            fun of(error: Throwable): Reason = when (error) {
                is IOException -> Network
                is SerializationException, NuphosApi.Failure.InvalidResponse -> InvalidResponse
                is NuphosApi.Failure.Http -> of(error.code)
                is NuphosApi.Failure -> Unauthorized
                is RuntimeHttpFailure -> of(error.status)
                is AgentChatApi.Conflict.Other -> of(error.status)
                // The named conflicts keep no status. The server sends them as a 4xx: it answered, and refused.
                is AgentChatApi.Conflict -> Rejected
                else -> Other
            }

            private fun of(status: Int): Reason = when {
                status == 401 -> Unauthorized
                status in 400..499 -> Rejected
                status >= 500 -> ServerError
                else -> Other
            }
        }
    }

    private val seen = seen.toMutableSet()

    /** Once per run: a tour page appears again when the person goes back to it. */
    fun viewed(step: Step) {
        if (seen.add(step)) send("onboarding_step_viewed", step)
    }

    fun completed(step: Step) = send("onboarding_step_completed", step)
    fun skipped(step: Step) = send("onboarding_step_skipped", step)
    fun failed(step: Step, reason: Reason) = send("onboarding_step_failed", step, mapOf("reason" to reason.value))

    /** The first Bot exists. */
    fun finished() = track("onboarding_completed", emptyMap())

    private fun send(event: String, step: Step, extra: Map<String, String> = emptyMap()) =
        track(event, extra + ("step" to step.value))

    companion object {
        /** Keeps what this run has viewed when the Activity is recreated. */
        fun saver(track: (String, Map<String, String>) -> Unit) = Saver<OnboardingEvents, ArrayList<String>>(
            save = { events -> events.seen.mapTo(ArrayList()) { it.name } },
            restore = { names -> OnboardingEvents(names.map(Step::valueOf), track) },
        )
    }
}

/** One run of the consent page or the tour; a new one starts when [account] changes. */
@Composable
internal fun rememberOnboardingEvents(account: String): OnboardingEvents {
    val analytics = (LocalContext.current.applicationContext as NuphosApplication).analytics
    return rememberSaveable(account, saver = OnboardingEvents.saver(analytics::track)) { OnboardingEvents(track = analytics::track) }
}
