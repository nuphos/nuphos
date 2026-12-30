package ai.nuphos.android.session

import android.content.SharedPreferences
import ai.nuphos.android.model.PermissionMode

/** The permission mode [accountId] picked last, which its new conversations start in. */
internal class PermissionPick(private val prefs: SharedPreferences, accountId: String) {
    private val key = "$DEVICE_KEY.$accountId"

    /** The stored value, or null when this account never picked. */
    fun read(): String? {
        prefs.getString(key, null)?.let { return it }
        // Earlier versions kept one pick for the whole device. The first account to open the app takes it over.
        val device = prefs.getString(DEVICE_KEY, null) ?: return null
        prefs.edit().putString(key, device).remove(DEVICE_KEY).apply()
        return device
    }

    fun write(mode: PermissionMode) = prefs.edit().putString(key, mode.raw).apply()

    companion object {
        const val DEVICE_KEY = "nuphos.agentPermissionMode"
    }
}
