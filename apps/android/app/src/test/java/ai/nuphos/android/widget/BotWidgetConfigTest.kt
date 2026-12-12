package ai.nuphos.android.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BotWidgetConfigTest {
    private val own = "ai.nuphos.android"

    @Test fun onlyOurTwoWidgetsTakePicks() {
        assertEquals(1, pickLimit(own, own, BotWidgetReceiver::class.java.name))
        assertEquals(3, pickLimit(own, own, BotsWidgetReceiver::class.java.name))
        // Any app can start the exported picker, with any widget id.
        assertNull(pickLimit(own, null, null))
        assertNull(pickLimit(own, "com.example.other", BotWidgetReceiver::class.java.name))
        assertNull(pickLimit(own, own, "ai.nuphos.android.OtherReceiver"))
    }
}
