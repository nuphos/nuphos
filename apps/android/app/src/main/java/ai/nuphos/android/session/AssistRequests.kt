package ai.nuphos.android.session

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * The system's "assist" gesture (long-press power, corner swipe), waiting for the signed-in app to answer it.
 * A request is taken once, and only while it is fresh: a gesture made on a lock screen or a login screen
 * must not open the microphone minutes later.
 */
class AssistRequests(
    private val now: () -> Long = System::currentTimeMillis,
    private val ttlMillis: Long = 30_000,
) {
    data class Request(val id: Long, val expiresAt: Long)

    private val state = MutableStateFlow<Request?>(null)
    val pending: StateFlow<Request?> = state.asStateFlow()
    private var last = 0L

    /** A new gesture replaces one nobody has answered yet, so repeated gestures start voice input once. */
    @Synchronized fun request(): Request = Request(++last, now() + ttlMillis).also { state.value = it }

    /** True when [id] is the current request and it is still fresh. Either way the request is gone afterwards. */
    @Synchronized fun take(id: Long): Boolean {
        val current = state.value ?: return false
        if (current.id != id) return false
        state.value = null
        return now() < current.expiresAt
    }

    @Synchronized fun clear() { state.value = null }
}
