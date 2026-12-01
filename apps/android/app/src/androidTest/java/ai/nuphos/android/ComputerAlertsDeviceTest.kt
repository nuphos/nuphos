package ai.nuphos.android

import android.Manifest
import android.app.NotificationManager
import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.notifications.ComputerAlert
import ai.nuphos.android.notifications.LocalNotifications
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * #5529: computer alerts from fictional FCM data, posted by the same parser and builder a delivered
 * push uses. Each agent's sign-out stays until that agent's next alert; the computer's presence is
 * one alert. With `computerAlertsFixture=true` the alerts stay up so the host can screenshot them.
 */
@RunWith(AndroidJUnit4::class)
class ComputerAlertsDeviceTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext.applicationContext
    private val local = LocalNotifications(context, { "fixture-account" }, { true })
    private val manager = context.getSystemService(NotificationManager::class.java)

    private fun shown() = manager.activeNotifications.filter { it.tag == LocalNotifications.COMPUTER_TAG }
        .map { it.notification.extras.getString("android.title") }.toSet()

    private fun push(collapseId: String, title: String, body: String, computerId: String = "studio-mac") {
        local.postComputerAlert(requireNotNull(ComputerAlert.from(mapOf("kind" to "computer", "computerId" to computerId,
            "collapseId" to collapseId, "title" to title, "body" to body))))
        val deadline = SystemClock.elapsedRealtime() + 3_000
        while (title !in shown() && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(50)
    }

    @Before fun allowNotifications() {
        instrumentation.uiAutomation.grantRuntimePermission(context.packageName, Manifest.permission.POST_NOTIFICATIONS)
    }

    @Test fun eachAgentsSignOutStaysBesideThePresenceAlert() {
        local.clearComputerAlerts()
        try {
            push("computer:studio-mac", "Studio Mac is offline", "Agents can't run on it until it reconnects to Nuphos.")
            push("computer:studio-mac:signed_out:codex", "Codex is signed out on Studio Mac",
                "2 conversations on it can't run until you sign it in again on that computer.")
            push("computer:studio-mac:signed_out:claude-code", "Claude Code is signed out on Studio Mac",
                "1 conversation on it can't run until you sign it in again on that computer.")
            push("computer:studio-mac", "Studio Mac is back online", "Agents can run on it again.")
            SystemClock.sleep(500)
            assertEquals(setOf("Codex is signed out on Studio Mac", "Claude Code is signed out on Studio Mac",
                "Studio Mac is back online"), shown())

            push("computer:studio-mac:signed_out:codex", "Codex is signed out on Studio Mac",
                "3 conversations on it can't run until you sign it in again on that computer.")
            SystemClock.sleep(500)
            assertEquals(3, manager.activeNotifications.count { it.tag == LocalNotifications.COMPUTER_TAG })
        } finally {
            if (InstrumentationRegistry.getArguments().getString("computerAlertsFixture") != "true") local.clearComputerAlerts()
        }
    }

    /** The length cap is on the computer ID: a sign-out's longer collapse ID must not drop it. */
    @Test fun aLongComputerIdStillShowsItsSignOut() {
        val computerId = "m".repeat(190)
        local.clearComputerAlerts()
        try {
            push("computer:$computerId:signed_out:codex", "Codex is signed out on Studio Mac",
                "2 conversations on it can't run until you sign it in again on that computer.", computerId)
            assertEquals(setOf("Codex is signed out on Studio Mac"), shown())
        } finally {
            local.clearComputerAlerts()
        }
    }
}
