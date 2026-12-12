package ai.nuphos.android

import ai.nuphos.android.phone.PhoneCodexState
import ai.nuphos.android.phone.PhoneRuntimeState
import ai.nuphos.android.phone.StopReason
import ai.nuphos.android.session.RuntimeGroup
import ai.nuphos.android.ui.agent.isThisPhone
import ai.nuphos.android.ui.agent.phoneStatusWords
import ai.nuphos.android.ui.agent.withThisPhone
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ThisPhoneTest {
    private val cloud = RuntimeGroup("cloud", "Cloud", null, emptyList())
    private val laptop = RuntimeGroup("device:laptop", "Laptop", null, emptyList())
    private val phone = RuntimeGroup("device:android-1", "Pixel 8", null, emptyList())

    @Test
    fun anUnregisteredPhoneGetsItsOwnGroupAfterTheCloud() {
        val groups = withThisPhone(listOf(cloud, laptop), deviceId = null, title = "Pixel 8")
        assertEquals(listOf("cloud", "this-phone", "device:laptop"), groups.map { it.key })
        assertTrue(isThisPhone(groups[1], null))
    }

    @Test
    fun aRegisteredPhoneUsesItsDeviceGroupInsteadOfASecondOne() {
        val groups = withThisPhone(listOf(cloud, laptop, phone), deviceId = "android-1", title = "Pixel 8")
        assertEquals(listOf("cloud", "device:laptop", "device:android-1"), groups.map { it.key })
        assertTrue(isThisPhone(phone, "android-1"))
        assertFalse(isThisPhone(laptop, "android-1"))
    }

    @Test
    fun aPhoneWhoseDeviceIsNotListedYetStillShowsItsControls() {
        val groups = withThisPhone(listOf(laptop), deviceId = "android-1", title = "Pixel 8")
        assertEquals(listOf("this-phone", "device:laptop"), groups.map { it.key })
    }

    @Test
    fun statusWordsFollowTheRuntimeState() {
        assertEquals(R.string.phone_runtime_off, phoneStatusWords(PhoneRuntimeState.Stopped(StopReason.Off)))
        assertEquals(R.string.phone_runtime_off, phoneStatusWords(PhoneRuntimeState.Stopped(StopReason.User)))
        assertEquals(R.string.phone_runtime_paused, phoneStatusWords(PhoneRuntimeState.Stopped(StopReason.Background)))
        assertEquals(R.string.phone_runtime_unavailable, phoneStatusWords(PhoneRuntimeState.Stopped(StopReason.Unavailable)))
        assertEquals(R.string.phone_runtime_failed, phoneStatusWords(PhoneRuntimeState.Stopped(StopReason.Failed)))
        assertEquals(R.string.phone_runtime_starting, phoneStatusWords(PhoneRuntimeState.Starting))
        assertEquals(R.string.phone_runtime_connecting, phoneStatusWords(PhoneRuntimeState.Reconnecting))
        assertEquals(R.string.phone_runtime_online, phoneStatusWords(PhoneRuntimeState.Ready))
    }

    @Test
    fun anOnlinePhoneAsksForCodexSignInBelowUntilCodexIsSignedIn() {
        val known = PhoneCodexState(known = true)
        assertEquals(R.string.phone_runtime_online, phoneStatusWords(PhoneRuntimeState.Ready, PhoneCodexState()))
        assertEquals(R.string.phone_runtime_online_sign_in, phoneStatusWords(PhoneRuntimeState.Ready, known))
        assertEquals(R.string.phone_runtime_online, phoneStatusWords(PhoneRuntimeState.Ready, known.copy(signedIn = true)))
        assertEquals(R.string.phone_runtime_connecting, phoneStatusWords(PhoneRuntimeState.Reconnecting, known))
    }
}
