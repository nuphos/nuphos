package ai.nuphos.android

import android.Manifest
import android.app.NotificationManager
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.security.MessageDigest

/** Opt-in on a disposable emulator: computer alerts delivered to the app's real receive() (#5529). */
@RunWith(AndroidJUnit4::class)
class ComputerAlertPushDeviceTest {
    private val account = "fixture-account-5529"
    private val signedOut = "Codex is signed out on Studio Mac"
    private val online = "Studio Mac is back online"
    private lateinit var app: NuphosApplication
    private lateinit var manager: NotificationManager
    private var savedToken: String? = null
    private lateinit var savedPrefs: Map<String, *>

    @Before fun bind() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("computerAlertPush") == "true")
        assertTrue("Requires a disposable emulator", Build.HARDWARE in setOf("ranchu", "goldfish"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        app = instrumentation.targetContext.applicationContext as NuphosApplication
        instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        manager = app.getSystemService(NotificationManager::class.java)
        val prefs = app.getSharedPreferences("push_binding", 0)
        savedToken = app.tokenStore.read()
        savedPrefs = prefs.all.toMap()
        // A fictional binding, as a registered push device has.
        val token = "fixture-token-5529"
        val hash = MessageDigest.getInstance("SHA-256").digest(token.toByteArray()).joinToString("") { "%02x".format(it) }
        app.tokenStore.write(token)
        prefs.edit().putString("account", account).putString("login_hash", hash).putBoolean("consent_granted", true).commit()
        app.localNotifications.clearComputerAlerts()
    }

    @After fun restore() {
        if (!::app.isInitialized) return
        app.localNotifications.clearComputerAlerts()
        savedToken.let { if (it == null) app.tokenStore.clear() else app.tokenStore.write(it) }
        app.getSharedPreferences("push_binding", 0).edit().clear().apply {
            savedPrefs.forEach { (k, v) ->
                when (v) { is String -> putString(k, v); is Boolean -> putBoolean(k, v); is Int -> putInt(k, v); is Long -> putLong(k, v) }
            }
        }.commit()
    }

    private fun rows() = manager.activeNotifications.filter { it.tag == "nuphos-computers" }
    private fun shown() = rows().map { it.notification.extras.getString("android.title") }.toSet()
    private fun await(condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 3000
        while (!condition() && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(50)
    }
    // The data the backend sends for each alert.
    private fun receive(collapseId: String, title: String, computerId: String = "mac-1") = app.pushNotifications.receive(mapOf(
        "kind" to "computer", "accountId" to account, "computerId" to computerId, "collapseId" to collapseId, "title" to title, "body" to ""))

    @Test fun signOutAlertSurvivesPresenceForTheSameComputer() {
        receive("computer:mac-1:signed_out:codex", signedOut)
        receive("computer:mac-1", online)
        await { shown().size >= 2 }
        assertEquals(setOf(signedOut, online), shown())
    }

    @Test fun presenceKeepsTheIdAnOlderBuildShowedItUnder() {
        receive("computer:mac-1", online)
        await { online in shown() }
        assertEquals("mac-1".hashCode(), rows().single().id)
    }

    @Test fun aLongComputerIdStillShowsItsSignOut() {
        val long = "m".repeat(190)
        receive("computer:$long:signed_out:codex", signedOut, long)
        await { signedOut in shown() }
        assertEquals(setOf(signedOut), shown())
    }
}
