package ai.nuphos.android.vault

import ai.nuphos.android.R
import ai.nuphos.android.data.TeamKeyState
import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.content.SharedPreferences
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.StringRes
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/**
 * The team keys this phone has opened, in memory only (nuphos/nuphos#7149). A request that needs one waits
 * here while [host], the signed-in screen, opens it with the vault, which may ask for the phone's unlock.
 * They are dropped at sign-out, when the phone locks, and once the app has been in the background a minute.
 */
object TeamKeys {
    /** Why this phone has no key: what a message reads as, and what a refused send says. */
    enum class Missing(@StringRes val read: Int, @StringRes val send: Int) {
        NoAccess(R.string.team_text_no_key, R.string.team_text_send_no_key),
        Locked(R.string.team_text_locked, R.string.team_text_send_locked),
        Failed(R.string.team_text_failed, R.string.team_text_send_failed),
    }

    /** Every version by number, or why there are none. */
    class Held(val keys: Map<Int, ByteArray>, val missing: Missing? = null) {
        internal var at = 0L
    }

    private const val KEEP_MS = 60_000L

    /** Opens a team's key; set while a signed-in screen is showing, as only that can ask for the unlock. */
    @Volatile var host: (suspend (teamId: String) -> Held)? = null

    /** Whether a request is waiting on the person's unlock, which is not a silent connection. */
    @Volatile var asking = false
        private set

    internal var now: () -> Long = SystemClock::elapsedRealtime
    private val encrypted = ConcurrentHashMap.newKeySet<String>()
    private var kept: SharedPreferences? = null
    private val held = ConcurrentHashMap<String, Held>()
    private val loading = Mutex()
    @Volatile private var generation = 0

    /** Whether the team is known to encrypt: turning it on is one way, so a yes is kept across launches and accounts. */
    fun encrypts(teamId: String) = teamId in encrypted

    fun markEncrypted(teamId: String) {
        if (encrypted.add(teamId)) kept?.edit()?.putBoolean(teamId, true)?.apply()
    }

    /** Reads the teams known to encrypt from [preferences], and adds the next ones there. */
    internal fun remember(preferences: SharedPreferences) {
        encrypted.addAll(preferences.all.keys)
        kept = preferences
    }

    /** Tests start from a phone that knows of no encrypted team. */
    internal fun forgetEncrypted() {
        encrypted.clear()
        kept?.edit()?.clear()?.apply()
    }

    /**
     * The team's keys, waiting on the calling network thread while they are opened. A version not held is
     * looked for once a minute. A declined unlock is asked for again only to send, or after the app was left.
     */
    fun keys(teamId: String, versions: Set<Int>, sending: Boolean = false): Held = runBlocking {
        loading.withLock {
            held[teamId]?.takeIf { serves(it, versions, sending) }?.let { return@withLock it }
            val open = host ?: throw IOException("The team key opens only while Nuphos is on screen.")
            val before = generation
            asking = true
            val loaded = try { open(teamId) } finally { asking = false }
            loaded.at = now()
            // Keys that no longer open must not replace ones still held.
            val kept = held[teamId]?.takeIf { loaded.missing != null && it.missing == null }?.also { it.at = loaded.at } ?: loaded
            if (before == generation) held[teamId] = kept
            kept
        }
    }

    private fun serves(it: Held, versions: Set<Int>, sending: Boolean) = when {
        it.missing == null && it.keys.keys.containsAll(versions) -> true
        sending -> false
        it.missing == Missing.Locked -> true
        else -> now() - it.at < KEEP_MS
    }

    /** Drops every key. Not wiped: a request may still be sealing with one. */
    fun lock() {
        generation++
        held.clear()
    }

    /** Remembers the teams that encrypt, and drops the keys when the app is left. */
    fun install(app: Application) {
        remember(app.getSharedPreferences("nuphos.encrypted-teams", Application.MODE_PRIVATE))
        val handler = Handler(Looper.getMainLooper())
        val drop = Runnable { lock() }
        var showing = 0
        var left = 0L
        app.registerActivityLifecycleCallbacks(object : Application.ActivityLifecycleCallbacks {
            override fun onActivityStarted(activity: Activity) {
                handler.removeCallbacks(drop)
                // The timer does not run while the phone sleeps.
                if (showing++ == 0 && left != 0L && now() - left >= KEEP_MS) lock()
                held.values.removeIf { it.missing != null }
            }

            override fun onActivityStopped(activity: Activity) {
                if (--showing > 0) return
                left = now()
                if (app.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked == true) lock()
                else handler.postDelayed(drop, KEEP_MS)
            }

            override fun onActivityCreated(activity: Activity, state: Bundle?) {}
            override fun onActivityResumed(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
    }
}

/** Opens this state's keys with the phone's vault key and checks them with [memory]; [unlock] gives that key, or null when the person declines. */
suspend fun TeamKeyState.hold(teamId: String, deviceId: String?, memory: TeamKeyMemory, unlock: suspend () -> ByteArray?): TeamKeys.Held {
    val mine = recipients.any { it.deviceId == deviceId && it.approved }
    if (deviceId == null || !mine || versions.isEmpty()) return TeamKeys.Held(emptyMap(), TeamKeys.Missing.NoAccess)
    val privateKey = unlock() ?: return TeamKeys.Held(emptyMap(), TeamKeys.Missing.Locked)
    return try { TeamKeys.Held(open(teamId, deviceId, privateKey, memory)) }
    catch (_: TeamKeyUnproven) { TeamKeys.Held(emptyMap(), TeamKeys.Missing.NoAccess) }
    catch (_: TeamKeyUnusable) { TeamKeys.Held(emptyMap(), TeamKeys.Missing.Failed) }
    finally { privateKey.fill(0) }
}
