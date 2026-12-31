package ai.nuphos.android

import ai.nuphos.android.session.AssistRequests
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The system assist gesture is answered once, and only while fresh. */
class AssistRequestsTest {
    private var clock = 1_000L
    private val requests = AssistRequests(now = { clock }, ttlMillis = 30_000)

    @Test fun aFreshRequestIsTakenOnce() {
        val request = requests.request()
        assertEquals(request, requests.pending.value)
        assertTrue(requests.take(request.id))
        assertNull(requests.pending.value)
        assertFalse(requests.take(request.id))
    }

    @Test fun anExpiredRequestIsDroppedNotAnswered() {
        val request = requests.request()
        clock += 30_000
        assertFalse(requests.take(request.id))
        assertNull(requests.pending.value)
    }

    @Test fun repeatedGesturesLeaveOneRequestToAnswer() {
        val first = requests.request()
        val second = requests.request()
        assertFalse(requests.take(first.id))
        assertEquals(second, requests.pending.value)
        assertTrue(requests.take(second.id))
        assertNull(requests.pending.value)
    }

    @Test fun nothingPendingMeansNothingToTake() {
        assertFalse(requests.take(1))
        requests.request()
        requests.clear()
        assertNull(requests.pending.value)
    }
}
