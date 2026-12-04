package ai.nuphos.android.notifications

import android.app.Activity
import android.app.Application
import android.os.Bundle
import ai.nuphos.android.NuphosApplication
import ai.nuphos.android.data.AgentChatApi
import ai.nuphos.android.data.Http
import ai.nuphos.android.session.AiAccess
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.security.MessageDigest
import java.util.UUID

/** Binding survives process death, but is usable only with the same saved login credential. */
class PushNotifications(private val app: NuphosApplication) : Application.ActivityLifecycleCallbacks {
    private val prefs = app.getSharedPreferences("push_binding", Application.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val bindingLock = Any()
    @Volatile private var login: Pair<String, String>? = null
    @Volatile private var registration: Pair<String, String>? = null
    @Volatile private var started = 0
    @Volatile private var reading: LocalNotificationTarget? = null
    @Volatile private var unregistering: Job? = null

    init {
        // One answer for every entry point: a process a notification reply starts has the same
        // consent the app had, without waiting for a screen to restore the session.
        app.tokenStore.read()?.takeIf { ai.nuphos.android.data.BackendOrigin.supportsCloudPush() }?.let { token ->
            if (PushBindingPolicy.restoresConsent(prefs.getBoolean("consent_granted", false),
                    prefs.getString("login_hash", null), fingerprint(token))) AiAccess.restore(token)
        }
    }

    fun reading(target: LocalNotificationTarget) {
        reading = target
        app.localNotifications.dismiss(target)
    }

    fun hidden(target: LocalNotificationTarget) {
        if (reading == target) reading = null
    }
    private fun fingerprint(token: String) = MessageDigest.getInstance("SHA-256")
        .digest(token.toByteArray()).joinToString("") { "%02x".format(it) }

    fun reset(clearPending: Boolean = true) {
        val oldLogin = login
        val oldRegistration = registration
        synchronized(bindingLock) {
            login = null
            reading = null
            registration = null
            prefs.edit().remove("account").remove("login_hash").remove("consent_granted").commit()
        }
        app.localNotifications.clear(clearPending)
        app.localNotifications.clearComputerAlerts()
        if (FirebaseApp.getApps(app).isNotEmpty()) FirebaseMessaging.getInstance().isAutoInitEnabled = false
        if (oldLogin != null && oldRegistration != null) unregistering = scope.launch {
            mutex.withLock {
                if (registration != oldRegistration) runCatching { unregister(oldLogin.second, oldRegistration.second) }
            }
        }
    }

    /** Waits for the last reset's unregistration, which still needs the old sign-in. */
    suspend fun awaitUnregistered() {
        unregistering?.join()
    }

    fun sync(account: String?, token: String?, allowed: Boolean) {
        if (account == null || token == null || !allowed || !ai.nuphos.android.data.BackendOrigin.supportsCloudPush(ai.nuphos.android.data.BackendOrigin.forToken(token))) { reset(clearPending = account == null); return }
        val next = account to token
        if (login == next) return
        reset(clearPending = app.localNotifications.pending.value.value?.accountId != account)
        synchronized(bindingLock) {
            if (!ai.nuphos.android.session.AiAccess.allows(token)) return
            login = next
        }
        if (FirebaseApp.getApps(app).isEmpty()) return
        FirebaseMessaging.getInstance().isAutoInitEnabled = true
        requestToken()
    }

    private fun requestToken() {
        if (FirebaseApp.getApps(app).isNotEmpty() && login != null)
            FirebaseMessaging.getInstance().token.addOnSuccessListener { refreshed(it) }
    }

    fun refreshed(fcmToken: String) {
        val expected = login ?: return
        if (FirebaseApp.getApps(app).isEmpty()) return
        if (registration == (expected.first to fcmToken)) return
        val project = FirebaseApp.getInstance().options.projectId ?: return
        scope.launch {
            mutex.withLock {
                repeat(3) { attempt ->
                    if (login != expected) return@withLock
                    val ok = runCatching {
                        val device = prefs.getString("device_id", null) ?: UUID.randomUUID().toString().also {
                            prefs.edit().putString("device_id", it).commit()
                        }
                        val json = buildJsonObject {
                            put("platform", "android"); put("environment", "production")
                            put("bundleId", "ai.nuphos.android"); put("projectId", project)
                            put("deviceId", device); put("token", fcmToken)
                        }
                        val request = Http.authorizedGet("${ai.nuphos.android.BuildConfig.PUSH_BASE_URL}/push/devices", expected.second)
                            .newBuilder().put(json.toString().toRequestBody(Http.jsonMedia)).build()
                        Http.client.newCall(request).execute().use { it.isSuccessful }
                    }.getOrDefault(false)
                    if (ok) {
                        val accepted = synchronized(bindingLock) {
                            if (login != expected || !ai.nuphos.android.session.AiAccess.allows(expected.second)) false
                            else {
                                registration = expected.first to fcmToken
                                prefs.edit().putString("account", expected.first)
                                    .putString("login_hash", fingerprint(expected.second)).putBoolean("consent_granted", true).commit()
                                true
                            }
                        }
                        if (!accepted) runCatching { unregister(expected.second, fcmToken) }
                        return@withLock
                    }
                    delay(1000L shl attempt)
                }
            }
        }
    }

    private fun unregister(auth: String, token: String) {
        val url = "${ai.nuphos.android.BuildConfig.PUSH_BASE_URL}/push/devices".toHttpUrl().newBuilder()
            .addPathSegment(token).addQueryParameter("platform", "android").build()
        val request = Request.Builder().url(url).delete().header("Authorization", "Bearer $auth")
            .header("x-atlas-client", Http.clientHeader()).build()
        Http.client.newCall(request).execute().close()
    }

    /** Runs on the FCM worker thread, so the blocking face render stays off the main thread. */
    fun receive(data: Map<String, String>) {
        // Rendered before the lock, so registration and binding never wait on an SVG decode.
        val sender = if (data["kind"] == "badge") null else NotificationSender.from(data)
        val face = sender?.let { NotificationAvatars.bitmap(app, it) }
        synchronized(bindingLock) {
            if (!prefs.getBoolean("consent_granted", false)) return
            val savedToken = app.tokenStore.read() ?: return
            val account = prefs.getString("account", null) ?: return
            if (!PushBindingPolicy.accepts(account, prefs.getString("login_hash", null),
                    fingerprint(savedToken), data["accountId"], false)) return
            val badge = data["badge"]?.toIntOrNull()?.takeIf { it >= 0 }
            if (data["kind"] == "badge") {
                if (badge != null) app.localNotifications.updateBadge(badge)
                return
            }
            if (data["kind"] == "computer") {
                ComputerAlert.from(data)?.let(app.localNotifications::postComputerAlert)
                return
            }
            val target = LocalNotificationTarget.from(account, data["teamId"], data["sessionId"]) ?: return
            // A post from a Bot on the widgets turns it unread with that post (#5803), unless the
            // app is started and publishes them itself.
            if (PushBindingPolicy.patchesWidgets(started > 0))
                data["body"]?.takeIf { it.isNotBlank() }?.let { ai.nuphos.android.widget.BotWidgets.received(app, target.teamId, target.sessionId, it) }
            if (PushBindingPolicy.isReading(started > 0, reading, target)) {
                if (badge != null) app.localNotifications.updateBadge(badge)
                return
            }
            // Tap routing re-checks current account, team and consent as well.
            LocalNotifications(app, { account }, { prefs.getBoolean("consent_granted", false) }).post(
                target, "Nuphos", data["body"]?.take(200) ?: app.getString(ai.nuphos.android.R.string.shell_notification_open_update), badge,
                sender?.let { s -> face?.let { NotificationFace(s.name, it) } })
        }
    }

    /** A reply typed on a notification. Sent only while that account is still the one bound here. */
    fun reply(target: LocalNotificationTarget, text: String, done: () -> Unit) {
        val token = synchronized(bindingLock) {
            app.tokenStore.read()?.takeIf {
                prefs.getBoolean("consent_granted", false) && PushBindingPolicy.accepts(
                    prefs.getString("account", null), prefs.getString("login_hash", null),
                    fingerprint(it), target.accountId, false)
            }
        }
        scope.launch {
            try {
                val sent = token != null &&
                    runCatching { AgentChatApi.reply(token, target.teamId, target.sessionId, text) }.getOrDefault(false)
                // Never lost silently, whatever failed: replacing the notification also stops the
                // reply spinner, the text comes back, and a tap opens the conversation.
                if (sent) app.localNotifications.dismiss(target)
                else LocalNotifications(app, { target.accountId }, { true }).post(target, app.getString(ai.nuphos.android.R.string.shell_notification_reply_not_sent), text)
            } finally {
                done()
            }
        }
    }

    override fun onActivityStarted(activity: Activity) { started++ }
    override fun onActivityStopped(activity: Activity) { started-- }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) {
        val auth = app.authSession
        if (auth.state !is ai.nuphos.android.session.AuthSession.State.Restoring)
            sync(auth.user?.id, auth.token, auth.aiAllowed)
        requestToken()
    }
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}
