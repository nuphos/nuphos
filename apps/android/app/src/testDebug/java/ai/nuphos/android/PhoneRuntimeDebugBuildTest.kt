package ai.nuphos.android

import ai.nuphos.android.phone.PhoneRuntimeFeature
import org.junit.Assert.assertEquals
import org.junit.Test

class PhoneRuntimeDebugBuildTest {
    @Test
    fun followsTheRuntimeExecutablesProperty() {
        // Set from -PnuphosRuntimeExecutables in app/build.gradle.kts; run with and without it.
        val packaged = checkNotNull(System.getProperty("nuphos.runtimeExecutables")).toBooleanStrict()
        assertEquals(packaged, BuildConfig.PHONE_RUNTIME)
        assertEquals(packaged, PhoneRuntimeFeature.ENABLED)
    }
}
