package ai.nuphos.android.ui.agent

import org.junit.Assert.assertEquals
import org.junit.Test

class RuntimeResourceMeterTest {
    /** #6581: the Runtimes page and the runtime picker share one meter, and both keep it to 0-100. */
    @Test fun meterClampsToItsBar() {
        assertEquals(100.0, resourceMeterPercent(120.0), 0.0)
        assertEquals(0.0, resourceMeterPercent(-3.0), 0.0)
        assertEquals(42.5, resourceMeterPercent(42.5), 0.0)
    }
}
