package ai.nuphos.android.phone

import ai.nuphos.android.NuphosApplication
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Starts this phone's runtime again after a reboot, when the user left it enabled (#6328). Declared only in debug
 * builds until the feature ships.
 */
class PhoneRuntimeBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        (context.applicationContext as? NuphosApplication)?.let(PhoneRuntime::restoreAfterBoot)
    }
}
