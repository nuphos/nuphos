package ai.nuphos.android.chats

import ai.nuphos.android.model.ChatRow
import ai.nuphos.android.session.RuntimeObservation
import ai.nuphos.android.ui.chats.workSeconds
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

/** The working line's time: when a run started, as Desktop reads it, and how long that has been. */
class WorkingLineTest {
    @Test fun aRunStartReadsAsDesktopReadsIt() {
        assertEquals(Instant.parse("2026-12-11T09:40:00Z"), RuntimeObservation.runStart("2026-12-11T09:40:00Z"))
        assertEquals(Instant.parse("2026-12-11T09:40:00.250Z"), RuntimeObservation.runStart(" 2026-12-11T09:40:00.250Z "))
        assertEquals(Instant.ofEpochMilli(1_796_982_000_000), RuntimeObservation.runStart("1796982000000"))
    }

    @Test fun aRunThatDoesNotSayWhenItStartedHasNoTime() {
        assertNull(RuntimeObservation.runStart(null))
        assertNull(RuntimeObservation.runStart(""))
        assertNull(RuntimeObservation.runStart("soon"))
        assertNull(RuntimeObservation.runStart("0"))
    }

    @Test fun theLineCountsWholeSecondsAndNeverBelowNone() {
        val start = Instant.parse("2026-12-11T09:40:00Z")
        assertEquals(72, workSeconds(start, start.plusMillis(72_900)))
        assertEquals("1m 12s", ChatRow.formatWorkDuration(workSeconds(start, start.plusSeconds(72))))
        assertEquals("1h 5m", ChatRow.formatWorkDuration(workSeconds(start, start.plusSeconds(3_900))))
        // A server clock ahead of this device's says the run has only just begun.
        assertEquals(0, workSeconds(start, start.minusSeconds(30)))
    }
}
