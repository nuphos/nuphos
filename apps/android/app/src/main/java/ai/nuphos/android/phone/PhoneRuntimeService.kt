package ai.nuphos.android.phone

import ai.nuphos.android.R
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
        if (intent?.action == ACTION_STOP) controller?.stop()
        // Nothing to keep alive: the runtime stopped or the process was recreated without it.
        if (controller == null || intent?.action == ACTION_STOP) stopSelf()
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
                Intent(this, PhoneRuntimeService::class.java).setAction(ACTION_STOP),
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
        private const val ACTION_STOP = "ai.nuphos.android.phone.STOP_RUNTIME"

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

        /** Shows the notification while the runtime runs; safe to call repeatedly. */
        fun start(context: Context) {
            val app = context.applicationContext
            // Android refuses to start it from some background states; the next state change retries.
            runCatching { app.startForegroundService(Intent(app, PhoneRuntimeService::class.java)) }
        }

        fun stop(context: Context) {
            val app = context.applicationContext
            app.stopService(Intent(app, PhoneRuntimeService::class.java))
        }
    }
}
