package ai.nuphos.android.phone

import java.security.MessageDigest
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** Where this phone's own local runtime is in its lifecycle (#6328). */
sealed interface PhoneRuntimeState {
    /** Not running; [reason] says why. */
    data class Stopped(val reason: StopReason) : PhoneRuntimeState

    /** The runtime process is being started for the first time since the user enabled it or reopened Nuphos. */
    data object Starting : PhoneRuntimeState

    /** Running and connected to Nuphos, so turns can reach it. */
    data object Ready : PhoneRuntimeState

    /** Enabled but not connected: the connection dropped, or the process ended and is being started again. */
    data object Reconnecting : PhoneRuntimeState
}

enum class StopReason {
    /** The user has not enabled the runtime for this account, or the app just started. */
    Off,

    /** The user stopped it. */
    User,

    /** Nuphos left the screen. It starts again when Nuphos is opened, because the user left it enabled. */
    Background,

    /** Nuphos signed out or switched accounts. The other account does not inherit the runtime. */
    AccountChanged,

    /** This build carries no runtime executables (#6349). */
    Unavailable,

    /**
     * The runtime process kept exiting before it reported any state, for example when an executable cannot run on
     * this phone. Starting it again, or reopening Nuphos while it is left on, tries again.
     */
    Failed,
}

/** The signed-in account the runtime serves. [key] identifies it without the token. */
class PhoneAccount(val origin: String, val userId: String, val token: String) {
    val key: String = MessageDigest.getInstance("SHA-256")
        .digest("$origin\n$userId".toByteArray())
        .joinToString("") { "%02x".format(it) }

    override fun toString() = "PhoneAccount(key=${key.take(12)})"
}

/** Codex on this phone, as the runtime reports it. */
data class PhoneCodexState(
    /** The runtime has reported Codex's state since it started. */
    val known: Boolean = false,
    val signedIn: Boolean = false,
    /** Signed in with an OpenAI API key rather than a ChatGPT account. */
    val apiKey: Boolean = false,
    /** A sign-in or sign-out is in progress. */
    val busy: Boolean = false,
    /** The device code the user enters at [CodexDeviceCode.url], while a ChatGPT sign-in waits for it. */
    val deviceCode: CodexDeviceCode? = null,
    /** The last sign-in ended because the user did not finish it in time. */
    val expired: Boolean = false,
)

class CodexDeviceCode(val url: String, val code: String, val expiresAt: Long) {
    override fun toString() = "CodexDeviceCode(expiresAt=$expiresAt)"
}

/** Remembers which account the user enabled the runtime for, across app restarts. */
interface PhoneRuntimeStore {
    var enabledFor: String?
}

/**
 * Starts, stops and reconnects the phone's local runtime while Nuphos is open.
 *
 * The runtime runs only after the user enables it, and only for the account they enabled it for.
 *
 * With [keepsRunningInBackground] off, it is stopped a short grace period after Nuphos leaves the screen, because
 * Android freezes or ends a background process anyway and a clean stop lets the runtime end its child processes.
 * Opening Nuphos again starts it. With it on, a foreground service keeps the process alive, so the runtime keeps
 * running and reconnecting until the user stops it or the account changes.
 *
 * All methods must be called on [scope]'s thread. Blocking process work runs on [io].
 */
class PhoneRuntimeController(
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val host: PhoneRuntimeHost,
    private val store: PhoneRuntimeStore,
    private val label: String,
    private val keepsRunningInBackground: Boolean = false,
    /** A monotonic clock in milliseconds, for the sign-in deadline. */
    private val now: () -> Long = android.os.SystemClock::elapsedRealtime,
    private val account: () -> PhoneAccount?,
) {
    private val mutableState = MutableStateFlow<PhoneRuntimeState>(PhoneRuntimeState.Stopped(StopReason.Off))
    val state: StateFlow<PhoneRuntimeState> = mutableState.asStateFlow()

    private var foreground = false
    private var serving: PhoneAccount? = null
    private var process: PhoneRuntimeProcess? = null
    private var generation = 0
    private var retries = 0
    /** Runs in a row that ended before the runtime reported any state. */
    private var startFailures = 0
    private var timer: Job? = null
    private var signInTimer: Job? = null
    private var signingOut = false

    private val mutableCodex = MutableStateFlow(PhoneCodexState())
    val codex: StateFlow<PhoneCodexState> = mutableCodex.asStateFlow()

    /** True while a process is starting or running. */
    private val active get() = serving != null

    /** The runtime may run now: Nuphos is on screen, or a foreground service keeps it alive. */
    private val allowed get() = foreground || keepsRunningInBackground

    /** Identifies the signed-in account's runtime files without the token, or null when signed out. */
    val accountKey: String?
        get() = account()?.key

    /** The user left the runtime enabled for the current account. */
    val enabled: Boolean
        get() = account()?.let { store.enabledFor == it.key } == true

    /** The user enabled the runtime. */
    fun start() {
        val current = account() ?: return
        if (!host.available) {
            mutableState.value = PhoneRuntimeState.Stopped(StopReason.Unavailable)
            return
        }
        store.enabledFor = current.key
        if (active && serving?.key == current.key) return
        retries = 0
        startFailures = 0
        launch(current)
    }

    /** The user stopped the runtime. It stays stopped until they enable it again. */
    fun stop() {
        store.enabledFor = null
        halt(StopReason.User)
    }

    /** Nuphos came to or left the screen. */
    fun foregroundChanged(visible: Boolean) {
        foreground = visible
        if (keepsRunningInBackground) {
            // Leaving the screen changes nothing; a pending restart keeps its timer.
            if (visible) {
                checkAccount()
                resume()
            }
            return
        }
        timer?.cancel()
        timer = null
        if (visible) {
            checkAccount()
            resume()
        } else if (active) {
            timer = scope.launch {
                delay(BACKGROUND_GRACE_MS)
                halt(StopReason.Background)
            }
        } else if (state.value == PhoneRuntimeState.Reconnecting) {
            // A restart was pending; it waits for Nuphos to open again.
            mutableState.value = PhoneRuntimeState.Stopped(StopReason.Background)
        }
    }

    /** Android reports a usable network again: reconnect now instead of waiting out the backoff. */
    fun networkAvailable() {
        if (process != null) {
            if (state.value == PhoneRuntimeState.Reconnecting) send(buildJsonObject { put("cmd", "reconnect") }.toString())
            return
        }
        // A runtime that cannot start waits for the user or for Nuphos to open again, not for the network.
        if (!active && allowed && enabled && state.value != PhoneRuntimeState.Stopped(StopReason.Failed)) {
            retries = 0
            resume()
        }
    }

    /**
     * Nuphos is about to sign out, switch accounts or lose AI access: stop serving now. The user's choice is
     * kept for that account, so it starts again the next time Nuphos opens signed in to it.
     */
    fun identityReset() {
        if (active) halt(StopReason.AccountChanged)
    }

    /** Stops the runtime if the account it serves is no longer the signed-in one. */
    fun checkAccount() {
        val current = account()
        val running = serving ?: return
        if (current == null || current.key != running.key || current.token != running.token) halt(StopReason.AccountChanged)
    }

    /**
     * The signed-in account may have changed or finished loading, for example after the app started or the user signed in.
     * Stops serving another account, and starts the runtime if the user left it enabled for this one.
     */
    fun accountChanged() {
        checkAccount()
        if (!active && allowed) {
            retries = 0
            resume()
        }
    }

    /** Starts a ChatGPT sign-in for Codex. The runtime answers with a device code ([PhoneCodexState.deviceCode]). */
    fun codexSignIn() {
        val current = mutableCodex.value
        if (state.value != PhoneRuntimeState.Ready || !current.known || current.busy || current.signedIn) return
        mutableCodex.value = current.copy(busy = true, expired = false)
        command("login")
    }

    /** Signs Codex in with an OpenAI API key. Returns false, and sends nothing, when [key] is not one. */
    fun codexApiKey(key: String): Boolean {
        val trimmed = key.trim()
        val current = mutableCodex.value
        if (!API_KEY.matches(trimmed)) return false
        if (state.value != PhoneRuntimeState.Ready || !current.known || current.busy) return false
        mutableCodex.value = current.copy(busy = true, expired = false)
        send(buildJsonObject { put("cmd", "key"); put("key", trimmed) }.toString())
        return true
    }

    /** Cancels a sign-in that is waiting for the user. */
    fun codexCancelSignIn() {
        if (mutableCodex.value.busy && !signingOut) command("cancel")
    }

    fun codexSignOut() {
        val current = mutableCodex.value
        if (!current.signedIn || current.busy) return
        mutableCodex.value = current.copy(busy = true)
        signingOut = true
        command("logout")
    }

    private fun command(name: String) = send(buildJsonObject { put("cmd", name) }.toString())

    private fun resume() {
        if (active || !allowed) return
        val current = account() ?: return
        if (store.enabledFor != current.key || !host.available) return
        launch(current)
    }

    private fun launch(target: PhoneAccount) {
        stopProcess()
        timer?.cancel()
        timer = null
        val run = ++generation
        serving = target
        mutableState.value = if (retries == 0) PhoneRuntimeState.Starting else PhoneRuntimeState.Reconnecting
        scope.launch {
            val started = try {
                withContext(io) { host.launch(target) }
            } catch (_: Exception) {
                null
            }
            if (run != generation) {
                started?.let { scope.launch(io) { it.stop(STOP_GRACE_MS) } }
                return@launch
            }
            if (started == null) return@launch exited(run, reported = false)
            process = started
            send(startMessage(target))
            val lines = Channel<String>(Channel.UNLIMITED)
            scope.launch(io) {
                try {
                    started.readLines { lines.send(it) }
                } catch (_: Exception) {
                } finally {
                    lines.close()
                }
            }
            var reported = false
            for (line in lines) if (run == generation && receive(line)) reported = true
            if (run == generation) exited(run, reported)
        }
    }

    /** Returns true when [line] reported the runtime's state. */
    private fun receive(line: String): Boolean {
        val message = runCatching { Json.parseToJsonElement(line).jsonObject }.getOrNull() ?: return false
        codexMessage(message)
        if ("state" !in message) return false
        val connected = message["connected"]?.jsonPrimitive?.booleanOrNull ?: false
        if (connected) {
            retries = 0
            mutableState.value = PhoneRuntimeState.Ready
        } else {
            mutableState.value = PhoneRuntimeState.Reconnecting
        }
        return true
    }

    private fun codexMessage(message: JsonObject) {
        var codex = mutableCodex.value
        if ("state" in message) {
            codex = codex.copy(
                known = true,
                signedIn = message["authenticated"]?.jsonPrimitive?.booleanOrNull ?: false,
                apiKey = message["apiKey"]?.jsonPrimitive?.booleanOrNull ?: false,
            )
            // A sign-out finishes with the state report that shows Codex signed out.
            if (signingOut && !codex.signedIn) {
                signingOut = false
                codex = codex.copy(busy = false)
            }
        }
        val url = message["loginUrl"]?.jsonPrimitive?.contentOrNull
        val code = message["code"]?.jsonPrimitive?.contentOrNull
        if (url != null && code != null && codex.busy && isOpenAiSignIn(url)) {
            codex = codex.copy(deviceCode = CodexDeviceCode(url, code, now() + SIGN_IN_MS))
            signInTimer?.cancel()
            signInTimer = scope.launch {
                delay(SIGN_IN_MS)
                signInTimer = null
                if (mutableCodex.value.deviceCode != null) {
                    mutableCodex.value = mutableCodex.value.copy(deviceCode = null, expired = true)
                    command("cancel")
                }
            }
        }
        if ("loginDone" in message) {
            signInTimer?.cancel()
            signInTimer = null
            codex = codex.copy(busy = false, deviceCode = null, expired = codex.expired && !codex.signedIn)
        }
        mutableCodex.value = codex
    }

    // The process ended without Stop: start it again with backoff while it may run and the user left it on.
    // [reported] is false when it ended before reporting any state, so a restart would most likely end the same way.
    private fun exited(run: Int, reported: Boolean) {
        if (run != generation) return
        process = null
        serving = null
        resetCodex()
        if (!allowed || !enabled) {
            mutableState.value = PhoneRuntimeState.Stopped(if (enabled) StopReason.Background else StopReason.Off)
            return
        }
        startFailures = if (reported) 0 else startFailures + 1
        // Retrying forever would leave the screen on Connecting with no sign that the runtime cannot start.
        if (startFailures >= MAX_START_FAILURES) return halt(StopReason.Failed)
        mutableState.value = PhoneRuntimeState.Reconnecting
        val wait = RETRY_MS[minOf(retries, RETRY_MS.size - 1)]
        retries++
        timer = scope.launch {
            delay(wait)
            timer = null
            resume()
        }
    }

    private fun halt(reason: StopReason) {
        generation++
        timer?.cancel()
        timer = null
        serving = null
        retries = 0
        stopProcess()
        resetCodex()
        mutableState.value = PhoneRuntimeState.Stopped(reason)
    }

    private fun resetCodex() {
        signInTimer?.cancel()
        signInTimer = null
        signingOut = false
        mutableCodex.value = PhoneCodexState()
    }

    private fun stopProcess() {
        val old = process ?: return
        process = null
        scope.launch(io) { old.stop(STOP_GRACE_MS) }
    }

    private fun send(message: String) {
        val target = process ?: return
        scope.launch(io) { target.send(message) }
    }

    private fun startMessage(target: PhoneAccount) = buildJsonObject {
        put("cmd", "start")
        put("base", target.origin)
        put("token", target.token)
        put("label", label)
    }.toString()

    companion object {
        const val BACKGROUND_GRACE_MS = 3_000L
        const val STOP_GRACE_MS = 3_000L
        val RETRY_MS = longArrayOf(2_000, 5_000, 10_000, 30_000)

        /** Runs in a row that may end before reporting any state before the runtime stops with [StopReason.Failed]. */
        const val MAX_START_FAILURES = 3

        /** How long a ChatGPT device code stays on screen before the sign-in is cancelled. */
        const val SIGN_IN_MS = 5 * 60_000L

        private val API_KEY = Regex("^sk-[A-Za-z0-9_-]{20,400}$")

        /** Only OpenAI's own sign-in page is offered to the user. */
        fun isOpenAiSignIn(url: String) = runCatching { java.net.URI(url) }.getOrNull()
            ?.let { it.scheme == "https" && it.host == "auth.openai.com" && it.userInfo == null && it.port == -1 } == true
    }
}
