package ai.nuphos.android

import android.Manifest
import android.app.NotificationManager
import android.os.Build
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.security.MessageDigest

/** Opt-in on a disposable emulator: a later alert for the same computer keeps an agent's sign-out alert (#5529). */
@RunWith(AndroidJUnit4::class)
class ComputerAlertPushDeviceTest {
    @Test fun signOutAlertSurvivesPresenceForTheSameComputer() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("computerAlertPush") == "true")
        assertTrue("Requires a disposable emulator", Build.HARDWARE in setOf("ranchu", "goldfish"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val app = instrumentation.targetContext.applicationContext as NuphosApplication
        instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        val prefs = app.getSharedPreferences("push_binding", 0)
        val savedToken = app.tokenStore.read()
        val savedPrefs = prefs.all.toMap()
        // A fictional binding, as a registered push device has.
        val account = "fixture-account-5529"
        val token = "fixture-token-5529"
        val hash = MessageDigest.getInstance("SHA-256").digest(token.toByteArray()).joinToString("") { "%02x".format(it) }
        app.tokenStore.write(token)
        prefs.edit().putString("account", account).putString("login_hash", hash).putBoolean("consent_granted", true).commit()
        val manager = app.getSystemService(NotificationManager::class.java)
        fun shown() = manager.activeNotifications.filter { it.tag == "nuphos-computers" }
            .map { it.notification.extras.getString("android.title") }.toSet()
        // The data the backend sends for each alert.
        fun alert(collapseId: String, title: String) = mapOf("kind" to "computer", "accountId" to account,
            "computerId" to "mac-1", "collapseId" to collapseId, "title" to title, "body" to "")
        val signedOut = "Codex is signed out on Studio Mac"
        val online = "Studio Mac is back online"
        app.localNotifications.clearComputerAlerts()
        try {
            app.pushNotifications.receive(alert("computer:mac-1:signed_out:codex", signedOut))
            app.pushNotifications.receive(alert("computer:mac-1", online))
            val deadline = SystemClock.elapsedRealtime() + 3000
            while (shown().size < 2 && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(50)
            assertEquals(setOf(signedOut, online), shown())
        } finally {
            app.localNotifications.clearComputerAlerts()
            if (savedToken == null) app.tokenStore.clear() else app.tokenStore.write(savedToken)
            prefs.edit().clear().apply {
                savedPrefs.forEach { (k, v) ->
                    when (v) { is String -> putString(k, v); is Boolean -> putBoolean(k, v); is Int -> putInt(k, v); is Long -> putLong(k, v) }
                }
            }.commit()
        }
    }
}
