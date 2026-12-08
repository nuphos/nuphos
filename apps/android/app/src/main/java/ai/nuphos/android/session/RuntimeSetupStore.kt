package ai.nuphos.android.session

import ai.nuphos.android.model.Words
import ai.nuphos.android.R
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import ai.nuphos.android.data.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

data class RuntimeSetupState(val busy: Boolean = false, val catalogLoaded: Boolean = false, val catalogRevision: Long = 0,
    val error: String? = null, val message: String? = null,
    val attempt: RuntimeLogin? = null, val loginReconciled: Boolean = false,
    val attemptMismatch: Boolean = false,
    /** A check found that another runtime's sign-in is still in progress. */
    val otherSignInPending: Boolean = false,
    /** Waiting for the runtime's agent to answer before sign-in starts. */
    val waking: Boolean = false)

/** A sheet owns bounded foreground work; the application retains only IDs and uncertainty. */
class RuntimeSetupStore(
    private val api: RuntimeTransport,
    private val scope: CoroutineScope,
    private val sourceCurrent: () -> Boolean,
    private val administrator: () -> Boolean,
    val selection: RuntimeSelections.Selection,
    private val expired: () -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
    private val loginAllowed: (AgentRuntime) -> Boolean = { administrator() && it.kind in setOf("managed", "external") },
    private val useSelectedRuntime: Boolean = true,
) {
    var state by mutableStateOf(RuntimeSetupState())
        private set
    private var signInTargetId by mutableStateOf<String?>(null)
    val signInRuntime get() = signInTargetId?.let { id -> selection.catalog.firstOrNull { it.id == id && it.status == "active" && !it.deleting } }
        ?: if (signInTargetId == null && useSelectedRuntime) selection.selected else null
    private var active = true
    private var foreground = false
    private var generation = 0L
    private var job: Job? = null
    private var poll: Job? = null
    private fun current(ticket: Long) = active && selection.valid && generation == ticket && sourceCurrent()
    private fun loginTargetCurrent() = signInRuntime?.let {
        loginAllowed(it) && it.id == selection.loginRuntimeId && it.provider == selection.loginProvider
    } == true
    private var opening = 0L
    fun detail(runtimeId: String): RuntimeDetailStore? = (api as? RuntimeManagementTransport)?.let {
        val ownerOpening = opening
        RuntimeDetailStore(it, api, scope, { active && opening == ownerOpening && state.catalogLoaded && isSourceCurrent() }, { canAdminister }, selection, runtimeId, expired)
    }
    fun isSourceCurrent() = selection.valid && sourceCurrent()
    val canAdminister get() = isSourceCurrent() && administrator()
    val canSignIn get() = isSourceCurrent() && signInRuntime?.let { it.status == "active" && !it.deleting && loginAllowed(it) } == true
    fun open() { opening++; active = true; refresh() }
    fun close() {
        active = false; generation++; job?.cancel(); poll?.cancel(); job = null; poll = null
        state = state.copy(busy = false, catalogLoaded = false, attempt = null, loginReconciled = false, waking = false)
    }
    fun setForeground(resumed: Boolean) {
        foreground = resumed; poll?.cancel(); poll = null
        if (resumed && active && canSignIn && selection.loginReview && loginTargetCurrent()) refreshLogin()
    }
    private fun launch(login: Boolean = false, action: suspend (Long) -> Unit) {
        if (state.busy || !active || !isSourceCurrent() || (login && !canSignIn)) return
        poll?.cancel(); poll = null
        val ticket = ++generation
        state = state.copy(busy = true, error = null)
        job = scope.launch {
            try {
                if (!current(ticket) || (login && !canSignIn)) return@launch
                action(ticket)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (current(ticket)) fail(e)
            } finally {
                if (current(ticket)) { state = state.copy(busy = false); schedulePoll() }
            }
        }
    }
    fun refresh() {
        if (state.busy || !active || !isSourceCurrent()) return
        state = state.copy(catalogLoaded = false)
        launch { ticket ->
            val saved = api.catalog()
            if (!current(ticket)) return@launch
            selection.saveCatalog(saved); state = state.copy(catalogLoaded = true, catalogRevision = state.catalogRevision + 1)
            if (canSignIn && selection.loginReview && loginTargetCurrent()) readLogin(ticket)
        }
    }
    /** Focus provider setup without changing the default Agent for new conversations. */
    fun focusSignIn(id: String): Boolean {
        if (state.busy || !active || !isSourceCurrent() || !state.catalogLoaded ||
            selection.catalog.none { it.id == id && it.status == "active" && !it.deleting && loginAllowed(it) }) return false
        signInTargetId = id
        generation++; poll?.cancel()
        state = state.copy(attempt = null, loginReconciled = false, attemptMismatch = false, otherSignInPending = false, message = null)
        if (selection.loginReview && selection.loginRuntimeId == id) refreshLogin()
        return true
    }
    fun clearSignInFocus() {
        if (signInTargetId == null) return
        generation++; job?.cancel(); poll?.cancel(); signInTargetId = null
        state = state.copy(busy = false, attempt = null, loginReconciled = false, attemptMismatch = false, otherSignInPending = false, waking = false)
    }
    fun select(id: String) {
        if (state.busy || !active || !isSourceCurrent() || !state.catalogLoaded) return
        if (selection.select(id)) {
            signInTargetId = null
            generation++; poll?.cancel(); state = state.copy(attempt = null, loginReconciled = false, attemptMismatch = false, otherSignInPending = false,
                message = Words(R.string.storetext_runtime_selected))
            if (selection.loginReview && selection.loginRuntimeId == id && canSignIn) refreshLogin()
        }
    }
    fun startLogin() {
        val runtime = signInRuntime?.takeIf { loginAllowed(it) && it.status == "active" } ?: return
        if (selection.loginReview && !otherSignInFinished) return
        launch(login = true) { ticket ->
            // Like iOS, an ended sign-in on another runtime does not hold this one back.
            if (otherSignInFinished) { selection.loginReview = false; selection.loginAttemptId = null; selection.loginFinished = false }
            if (!awaitRuntime(runtime.id, ticket)) return@launch
            selection.loginReview = true; selection.loginRuntimeId = runtime.id; selection.loginProvider = runtime.provider; selection.loginAttemptId = null
            selection.loginFinished = false
            state = state.copy(attempt = null, loginReconciled = false, attemptMismatch = false)
            val result = try { api.start(runtime.id) } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (!current(ticket) || !canSignIn) return@launch
                if (definite(e)) { selection.loginReview = false; throw e }
                state = state.copy(message = Words(R.string.storetext_runtime_signin_maybe_started))
                readLogin(ticket); return@launch
            }
            if (!current(ticket) || !canSignIn || signInRuntime?.id != runtime.id) return@launch
            selection.loginAttemptId = result.attemptId
            adopt(result, ticket)
        }
    }
    private val otherSignInFinished get() = selection.loginReview && selection.loginFinished && selection.loginRuntimeId != signInRuntime?.id
    /** Another runtime's sign-in holds this one back until it is known to have ended. */
    val blockingSignInRuntimeId get() = selection.loginRuntimeId?.takeIf { selection.loginReview && !selection.loginFinished && it != signInRuntime?.id }
    /**
     * Reads the blocking sign-in once. An ended attempt releases this runtime; one still in progress keeps it held
     * and says so. The result of an earlier attempt is unknown after the app restarts, for example.
     */
    fun checkBlockingSignIn() {
        val id = blockingSignInRuntimeId ?: return
        if (!canSignIn) return
        launch(login = true) { ticket ->
            val result = api.login(id)
            if (!current(ticket) || blockingSignInRuntimeId != id) return@launch
            val ended = !result.pending || !result.valid(now())
            if (ended) selection.loginFinished = true
            state = state.copy(otherSignInPending = !ended)
        }
    }
    /** Starts a new sign-in after one that did not finish, as iOS's "Try Again" does. */
    fun retryLogin() {
        if (selection.loginReview && (state.attempt == null || state.attempt?.pending == true)) { refreshLogin(); return }
        confirmLoginRestart()
        startLogin()
    }
    /**
     * Like iOS and Desktop: wait (up to about 3 minutes) until the runtime's agent answers, then sign in.
     * `wake` resumes a paused Box, which would otherwise never answer. After the wait, sign-in is tried anyway.
     */
    private suspend fun awaitRuntime(id: String, ticket: Long): Boolean {
        try {
            repeat(WAKE_ATTEMPTS) {
                val online = try { api.online(id) } catch (e: Exception) {
                    when {
                        e is CancellationException || e is NuphosApi.Failure.Unauthorized -> throw e
                        // A just-added runtime answers this way until its first sign-in: it is ready for it.
                        e is RuntimeHttpFailure && e.errorCode == "runtime_login_required" -> true
                        e is RuntimeHttpFailure && e.status in setOf(403, 404) -> throw e
                        else -> false
                    }
                }
                if (!current(ticket) || !canSignIn) return false
                if (online) return true
                state = state.copy(waking = true)
                delay(WAKE_INTERVAL_MS)
                if (!current(ticket) || !canSignIn) return false
            }
            return true
        } finally {
            if (current(ticket)) state = state.copy(waking = false)
        }
    }
    fun refreshLogin() {
        if (!selection.loginReview || !loginTargetCurrent()) return
        launch(login = true) { ticket -> readLogin(ticket) }
    }
    private suspend fun readLogin(ticket: Long) {
        if (!current(ticket) || !canSignIn || !loginTargetCurrent()) return
        val id = selection.loginRuntimeId ?: return
        state = state.copy(loginReconciled = false)
        val result = api.login(id)
        if (!current(ticket) || !canSignIn || !loginTargetCurrent()) return
        val expected = selection.loginAttemptId
        if (expected != null && expected != result.attemptId) {
            state = state.copy(attemptMismatch = true, error = Words(R.string.storetext_runtime_signin_other_saved))
            return
        }
        selection.loginAttemptId = result.attemptId
        adopt(result, ticket)
    }
    private suspend fun adopt(result: RuntimeLogin, ticket: Long) {
        if (!current(ticket) || !canSignIn) return
        val observed = if (result.pending && !result.valid(now())) result.copy(state = "failed", verificationUri = null, userCode = null, authorizationUrl = null, step = null) else result
        state = state.copy(attempt = observed, loginReconciled = true, attemptMismatch = false,
            message = null)
        if (loginTargetCurrent() && observed.attemptId == selection.loginAttemptId) selection.loginFinished = !observed.pending
        if (observed.state == "connected") {
            state = state.copy(catalogLoaded = false)
            val saved = api.catalog()
            if (!current(ticket) || !canSignIn) return
            selection.saveCatalog(saved); state = state.copy(catalogLoaded = true)
        }
    }
    private fun currentAttempt(): RuntimeLogin? {
        if (!active || !canSignIn || state.busy || state.attemptMismatch || !state.loginReconciled ||
            !loginTargetCurrent()) return null
        return state.attempt?.takeIf { it.attemptId == selection.loginAttemptId && it.pending && it.valid(now()) }
    }
    fun authorizationUrlFor(attemptId: String): String? = currentAttempt()
        ?.takeIf { it.attemptId == attemptId && it.state == "awaiting_authorization" }
        ?.browserUrl
    fun submitCode(code: String) {
        val attempt = currentAttempt() ?: return
        if (attempt.state != "awaiting_authorization" || attempt.codeSubmitted || !validRuntimeAnswer(attempt, code)) {
            state = state.copy(error = Words(R.string.storetext_runtime_signin_invalid_answer)); return
        }
        val id = selection.loginRuntimeId ?: return
        launch(login = true) { ticket ->
            state = state.copy(loginReconciled = false)
            val result = api.code(id, attempt.attemptId, code.trim())
            if (!current(ticket) || !canSignIn) return@launch
            if (result.attemptId != attempt.attemptId) { state = state.copy(attemptMismatch = true, error = Words(R.string.storetext_runtime_signin_other_ignored)); return@launch }
            adopt(result, ticket)
        }
    }
    fun cancelLogin() {
        val attempt = currentAttempt() ?: return
        val id = selection.loginRuntimeId ?: return
        // Remove authorization fields immediately. A DELETE receipt is still required for server cancellation.
        state = state.copy(attempt = attempt.copy(verificationUri = null, userCode = null, authorizationUrl = null, step = null), loginReconciled = false)
        launch(login = true) { ticket ->
            api.cancel(id, attempt.attemptId)
            if (current(ticket) && canSignIn) selection.loginFinished = true
            if (current(ticket) && canSignIn) state = state.copy(attempt = attempt.copy(state = "cancelled", verificationUri = null,
                userCode = null, authorizationUrl = null, step = null), loginReconciled = true, message = Words(R.string.storetext_runtime_signin_cancelled))
        }
    }
    fun confirmLoginRestart() {
        val attempt = state.attempt ?: return
        if (active && canSignIn && !state.busy && state.loginReconciled && !state.attemptMismatch && !attempt.pending &&
            attempt.attemptId == selection.loginAttemptId && loginTargetCurrent()) {
            selection.loginReview = false; selection.loginAttemptId = null; selection.loginFinished = false; state = state.copy(attempt = null, loginReconciled = false)
        }
    }
    private fun schedulePoll() {
        val attempt = currentAttempt() ?: return
        if (!foreground) return
        val remaining = attempt.expiresAt - now()
        poll = scope.launch {
            delay(minOf(3_000L, remaining).coerceAtLeast(1))
            if (!active || !foreground || !canSignIn) return@launch
            if (!attempt.valid(now())) {
                selection.loginFinished = true
                state = state.copy(attempt = attempt.copy(state = "failed", verificationUri = null, userCode = null, authorizationUrl = null, step = null),
                    message = Words(R.string.storetext_runtime_signin_expired))
            } else pollLogin(attempt)
        }
    }
    /**
     * A background read must not mark the sheet busy: that disables the answer field, which drops its focus
     * and hides the keyboard every few seconds. Only a changed or unreadable attempt takes the regular path.
     */
    private suspend fun pollLogin(seen: RuntimeLogin) {
        val ticket = generation
        val id = selection.loginRuntimeId
        val result = try { id?.let { api.login(it) } } catch (e: Exception) { if (e is CancellationException) throw e; null }
        if (!current(ticket) || state.busy || !canSignIn || !loginTargetCurrent()) return
        if (result != null && result == seen && result.attemptId == selection.loginAttemptId && state.attempt == seen) schedulePoll()
        else refreshLogin()
    }
    companion object {
        const val WAKE_ATTEMPTS = 90
        const val WAKE_INTERVAL_MS = 2_000L
    }
    private fun definite(e: Exception) = e is NuphosApi.Failure.Unauthorized || e is IllegalArgumentException ||
        e is RuntimeHttpFailure && e.status in 400..499
    private fun fail(e: Exception) {
        if (e is NuphosApi.Failure.Unauthorized) expired()
        else state = state.copy(error = when {
            e is RuntimeLoginAbsent -> Words(R.string.storetext_runtime_signin_absent)
            e is RuntimeHttpFailure && e.status == 403 -> Words(R.string.storetext_runtime_admin_required)
            else -> Words(R.string.storetext_runtime_unconfirmed)
        })
    }
}
