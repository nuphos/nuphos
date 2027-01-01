package ai.nuphos.android.livevoice

import android.Manifest
import android.media.AudioManager
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * A call's audio mode as Android itself reports it. `AudioManager.mode` is not enough: after a call it reads normal
 * while the system is still in call mode. No voice service is involved; the engine runs on its own.
 */
@RunWith(AndroidJUnit4::class)
class LiveVoiceAudioDeviceTest {
    // Android gives a microphone only to an app on screen.
    @get:Rule val rule = ActivityScenarioRule(ComponentActivity::class.java)

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext.applicationContext
    private val manager = context.getSystemService(AudioManager::class.java)
    private val engine = LiveVoiceAudioEngine(context)
    private val modes = LinkedBlockingQueue<Int>()
    private val listener = AudioManager.OnModeChangedListener { modes.put(it) }
    private val callVolume = manager.getStreamVolume(AudioManager.STREAM_VOICE_CALL)

    @Before fun listen() {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.RECORD_AUDIO)
        manager.addOnModeChangedListener(Runnable::run, listener)
    }

    @After fun restore() {
        engine.stop()
        manager.removeOnModeChangedListener(listener)
        manager.setStreamVolume(AudioManager.STREAM_VOICE_CALL, callVolume, 0)
    }

    @Test fun volumeKeysChangeTheCallVolumeDuringACall() {
        val loudest = manager.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL)
        manager.setStreamVolume(AudioManager.STREAM_VOICE_CALL, loudest, 0)
        val media = manager.getStreamVolume(AudioManager.STREAM_MUSIC)
        startCall()

        val keys = instrumentation.uiAutomation.executeShellCommand("input keyevent ${KeyEvent.KEYCODE_VOLUME_DOWN}")
        ParcelFileDescriptor.AutoCloseInputStream(keys).use { it.readBytes() }
        val deadline = SystemClock.elapsedRealtime() + 5_000
        while (manager.getStreamVolume(AudioManager.STREAM_VOICE_CALL) == loudest && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(50)

        assertTrue("The call is not quieter", manager.getStreamVolume(AudioManager.STREAM_VOICE_CALL) < loudest)
        assertEquals("The media volume changed", media, manager.getStreamVolume(AudioManager.STREAM_MUSIC))
    }

    /** Android takes an app out of call mode by itself after about six seconds, so the wait here is shorter. */
    @Test fun hangingUpLeavesCallModeAtOnce() {
        startCall()

        engine.stop()

        assertEquals("The phone is still in call mode", AudioManager.MODE_NORMAL, modes.poll(3, TimeUnit.SECONDS))
    }

    private fun startCall() {
        engine.start({}, {}, {})
        assertEquals("The phone did not enter call mode", AudioManager.MODE_IN_COMMUNICATION, modes.poll(5, TimeUnit.SECONDS))
    }
}
