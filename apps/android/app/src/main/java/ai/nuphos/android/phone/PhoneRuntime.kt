package ai.nuphos.android.phone

import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.data.BackendOrigin
import ai.nuphos.android.data.Http
import android.app.Activity
import android.app.Application
import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Bundle
import androidx.compose.runtime.snapshotFlow
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * Running a local runtime on this phone (#6328) is on only in debug builds made with
 * -PnuphosRuntimeExecutables=true, which also package the runtime (#6349). Release builds are always off,
 * at compile time, so nothing here runs in them.
 */
object PhoneRuntimeFeature {
    const val ENABLED = ai.nuphos.android.BuildConfig.PHONE_RUNTIME
}

class PreferencesPhoneRuntimeStore(context: Context) : PhoneRuntimeStore {
    private val preferences = context.getSharedPreferences("nuphos.phone-runtime", Context.MODE_PRIVATE)

    override var enabledFor: String?
        get() = preferences.getString(ENABLED_FOR, null)
        set(value) {
            preferences.edit { if (value == null) remove(ENABLED_FOR) else putString(ENABLED_FOR, value) }
        }

    private companion object {
        const val ENABLED_FOR = "enabledFor"
    }
}

/** Connects [PhoneRuntimeController] to the app: the signed-in account, app visibility and network changes. */
object PhoneRuntime {
    var controller: PhoneRuntimeController? = null
        private set

    fun install(app: NuphosApplication, host: PhoneRuntimeHost = bundledHost(app)) {
        if (!PhoneRuntimeFeature.ENABLED || controller != null) return
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        val runtime = PhoneRuntimeController(
            scope = scope,
            io = Dispatchers.IO,
            host = host,
            store = PreferencesPhoneRuntimeStore(app),
            label = "Nuphos · " + Build.MODEL.take(64),
            client = Http.clientHeader(),
            keepsRunningInBackground = true,
            delivery = runtimeDelivery(app),
        ) {
            val token = app.authSession.token
            val user = app.authSession.user?.id
            if (token == null || user == null) null else PhoneAccount(BackendOrigin.forToken(token), user, token)
        }
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            private var started = 0
            override fun onActivityStarted(activity: Activity) {
                if (started++ == 0) runtime.foregroundChanged(true)
            }
            override fun onActivityStopped(activity: Activity) {
                started = maxOf(0, started - 1)
                if (started == 0) runtime.foregroundChanged(false)
            }
            override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
        app.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(
            object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    scope.launch { runtime.networkAvailable() }
                }
            },
        )
        // The account loads after the process starts, and changes when the user signs in or out.
        scope.launch { snapshotFlow { app.authSession.state }.collect { runtime.accountChanged() } }
        // The ongoing notification keeps the process alive in the background for as long as the runtime runs.
        // A runtime must never run without it, so a refused start stops the runtime.
        scope.launch {
            runtime.state.collect { state ->
                val running = state !is PhoneRuntimeState.Stopped
                if (!PhoneRuntimeService.runtimeStateChanged(app, running)) runtime.foregroundServiceRefused()
            }
        }
        controller = runtime
    }

    private fun bundledHost(app: NuphosApplication): PhoneRuntimeHost {
        val bundle = PhoneRuntimeBundle(app)
        return ProcessPhoneRuntimeHost({ bundle.available }, bundle::command)
    }

    /**
     * The device id this phone registers with Nuphos for the signed-in account, once the runtime has started for it.
     * Reads a file, so call it off the main thread.
     */
    fun deviceId(context: Context): String? {
        val key = controller?.accountKey ?: return null
        return PhoneRuntimeBundle.deviceIdFile(context, key).takeIf { it.isFile }
            ?.readText()?.trim()?.takeIf { it.isNotEmpty() && it.length <= 200 }
    }

    /** Nuphos is signing out, switching accounts or losing AI access. */
    fun identityReset() {
        controller?.identityReset()
    }
}
