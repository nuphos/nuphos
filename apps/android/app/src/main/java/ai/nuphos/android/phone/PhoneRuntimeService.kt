package ai.nuphos.android.phone

import ai.nuphos.android.R
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps the app process, and so this phone's runtime, alive while Nuphos is in the background (#6328).
 * It only shows the ongoing notification; [PhoneRuntimeController] owns the runtime itself. The service
 * is declared only in debug builds until the feature ships.
 */
@SuppressLint("ForegroundServiceType")
class PhoneRuntimeService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ServiceCompat.startForeground(
            this,
            NOTIFICATION_ID,
            notification(),
            if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0,
        )
        val controller = PhoneRuntime.controller
        val active = controller != null && controller.state.value !is PhoneRuntimeState.Stopped
        when (PhoneRuntimeServiceCommands.command(intent?.action, active)) {
            PhoneRuntimeServiceCommand.KEEP_RUNNING -> Unit
            PhoneRuntimeServiceCommand.STOP_RUNTIME -> controller?.stop()
            // Only the latest start command stops it, so a start queued behind this stop still wins.
            PhoneRuntimeServiceCommand.STOP_SERVICE -> if (stopSelfResult(startId)) {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            }
        }
        return START_NOT_STICKY
    }

    private fun notification() = NotificationCompat.Builder(this, channel(this))
        .setSmallIcon(R.drawable.ic_notification)
        .setContentTitle(getString(R.string.phone_runtime_notification_title))
        .setContentText(getString(R.string.phone_runtime_notification_text))
        .setContentIntent(
            packageManager.getLaunchIntentForPackage(packageName)?.let {
                PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            },
        )
        .addAction(
            0,
            getString(R.string.stop),
            PendingIntent.getService(
                this,
                1,
                Intent(this, PhoneRuntimeService::class.java).setAction(PhoneRuntimeServiceCommands.ACTION_STOP_RUNTIME),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            ),
        )
        .setOngoing(true)
        .setSilent(true)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .build()

    companion object {
        private const val CHANNEL = "phone-runtime"
        private const val NOTIFICATION_ID = 6328

        private fun channel(context: Context): String {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(
                NotificationChannel(
                    CHANNEL,
                    context.getString(R.string.phone_runtime_channel),
                    NotificationManager.IMPORTANCE_LOW,
                ),
            )
            return CHANNEL
        }

        private var commands: PhoneRuntimeServiceCommands? = null

        /**
         * Shows the notification while the runtime runs and removes it once it stops; safe to call repeatedly.
         * False when the runtime runs but Android refused to start the service, so it has no notification.
         */
        fun runtimeStateChanged(context: Context, running: Boolean): Boolean {
            val app = context.applicationContext
            val current = commands ?: PhoneRuntimeServiceCommands(
                object : PhoneRuntimeServiceLauncher {
                    override fun startForeground(stop: Boolean): Boolean {
                        val intent = Intent(app, PhoneRuntimeService::class.java)
                        if (stop) intent.setAction(PhoneRuntimeServiceCommands.ACTION_STOP_SERVICE)
                        // Android refuses it from background states; the caller stops a runtime left without it.
                        return runCatching { app.startForegroundService(intent) }.isSuccess
                    }

                    override fun stopService() {
                        app.stopService(Intent(app, PhoneRuntimeService::class.java))
                    }
                },
            ).also { commands = it }
            return current.runtimeStateChanged(running)
        }
    }
}
