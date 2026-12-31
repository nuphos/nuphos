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
    private val loginAllowed: (AgentRuntime) -> Boolean = { administrator() && it.kind == "external" },
    private val useSelectedRuntime: Boolean = true,
    /**
     * Sign-in failed: at most once for each start or answer the person sends. Has the request's error, or null when
     * the attempt itself failed or expired. Background reads and a cancelled sign-in are not failures.
     */
    private val signInFailed: (Exception?) -> Unit = {},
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
    /** The person sent a start or an answer, and how it went is not known yet. */
    private var awaitingOutcome = false
    private fun reportFailure(e: Exception?) { if (awaitingOutcome) { awaitingOutcome = false; signInFailed(e) } }
    private fun current(ticket: Long) = active && selection.valid && generation == ticket && sourceCurrent()
    private fun loginTargetCurrent() = signInRuntime?.let {
        loginAllowed(it) && it.id == selection.loginRuntimeId && it.provider == selection.loginProvider
    } == true
    private var opening = 0L
    /** An API key, or [RUNTIME_SIGN_OUT], sent once the runtime waits for an answer. Memory only. */
    private var queued by mutableStateOf<String?>(null)
    val answerQueued get() = queued != null
    /** From Remove key until the runtime has signed out, or could not. */
    var removingKey by mutableStateOf(false)
        private set
    private var accountNext = false
    fun detail(runtimeId: String): RuntimeDetailStore? = (api as? RuntimeManagementTransport)?.let {
        val ownerOpening = opening
        RuntimeDetailStore(it, api, scope, { active && opening == ownerOpening && state.catalogLoaded && isSourceCurrent() }, { canAdminister }, selection, runtimeId, expired)
    }
    fun isSourceCurrent() = selection.valid && sourceCurrent()
    val canAdminister get() = isSourceCurrent() && administrator()
    val canSignIn get() = isSourceCurrent() && signInRuntime?.let { it.status == "active" && !it.deleting && loginAllowed(it) } == true
    fun open() { opening++; active = true; refresh() }
    fun close() {
        active = false; dropAnswer(); generation++; job?.cancel(); poll?.cancel(); job = null; poll = null
        state = state.copy(busy = false, catalogLoaded = false, attempt = null, loginReconciled = false, waking = false)
    }
    fun setForeground(resumed: Boolean) {
        foreground = resumed; poll?.cancel(); poll = null
        if (resumed && active && canSignIn && selection.loginReview && loginTargetCurrent()) refreshLogin()
    }
    private fun launch(login: Boolean = false, failed: (Exception) -> Unit = {}, action: suspend (Long) -> Unit) {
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
                if (current(ticket)) { failed(e); fail(e) }
            } finally {
                if (current(ticket)) { state = state.copy(busy = false); proceed() }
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
        dropAnswer(); generation++; poll?.cancel()
        state = state.copy(attempt = null, loginReconciled = false, attemptMismatch = false, message = null)
        if (selection.loginReview && selection.loginRuntimeId == id) refreshLogin()
        return true
    }
    fun clearSignInFocus() {
        if (signInTargetId == null) return
        dropAnswer(); generation++; job?.cancel(); poll?.cancel(); signInTargetId = null
        state = state.copy(busy = false, attempt = null, loginReconciled = false, attemptMismatch = false, waking = false)
    }
    fun select(id: String) {
        if (state.busy || !active || !isSourceCurrent() || !state.catalogLoaded) return
        if (selection.select(id)) {
            signInTargetId = null
            generation++; poll?.cancel(); state = state.copy(attempt = null, loginReconciled = false, attemptMismatch = false,
                message = Words(R.string.storetext_runtime_selected))
            if (selection.loginReview && selection.loginRuntimeId == id && canSignIn) refreshLogin()
        }
    }
    fun startLogin() {
        val runtime = signInRuntime?.takeIf { loginAllowed(it) && it.status == "active" } ?: return
        // A sign-in under review on this runtime continues through Try again. One on another runtime does not hold this
        // one back: the server keeps an attempt per runtime, and iOS has no such lock either.
        if (selection.loginReview && selection.loginRuntimeId == runtime.id) return
        // An unclear start is read back; when that fails too, the start is what went wrong.
        var unclear: Exception? = null
        launch(login = true, failed = { reportFailure(unclear ?: it) }) { ticket ->
            awaitingOutcome = true
            if (!awaitRuntime(runtime.id, ticket)) return@launch
            selection.loginReview = true; selection.loginRuntimeId = runtime.id; selection.loginProvider = runtime.provider; selection.loginAttemptId = null
            state = state.copy(attempt = null, loginReconciled = false, attemptMismatch = false)
            val result = try { api.start(runtime.id) } catch (e: Exception) {
                if (e is CancellationException) throw e
                if (!current(ticket) || !canSignIn) return@launch
                if (definite(e)) { selection.loginReview = false; throw e }
                unclear = e
                state = state.copy(message = Words(R.string.storetext_runtime_signin_maybe_started))
                readLogin(ticket); return@launch
            }
            if (!current(ticket) || !canSignIn || signInRuntime?.id != runtime.id) return@launch
            selection.loginAttemptId = result.attemptId
            adopt(result, ticket)
        }
    }
    fun signInWithKey(key: String) = answerWith(key.trim(), false)
    /** Removes the API key the runtime uses; [thenAccount] goes on to the account sign-in, which the key would override. */
    fun removeKey(thenAccount: Boolean = false) = answerWith(RUNTIME_SIGN_OUT, thenAccount)
    private fun answerWith(answer: String, thenAccount: Boolean) {
        if (state.busy || !active || !canSignIn || state.attemptMismatch) return
        queued = answer; accountNext = thenAccount; removingKey = answer == RUNTIME_SIGN_OUT
        if (currentAttempt() != null) proceed()
        else if (selection.loginReview && selection.loginRuntimeId == signInRuntime?.id) retryLogin()
        else startLogin()
    }
    private fun dropAnswer() { queued = null; accountNext = false; removingKey = false }
    /** What follows a finished request: the queued answer, the account sign-in after a removed key, or the next poll. */
    private fun proceed() {
        val attempt = currentAttempt()
        val answer = queued
        if (attempt == null) removingKey = false
        when {
            answer != null && attempt == null -> dropAnswer()
            answer != null && attempt?.state == "awaiting_authorization" && !attempt.codeSubmitted -> { queued = null; submitCode(answer) }
            accountNext && attempt == null -> { val next = !selection.loginReview; accountNext = false; if (next) startLogin() }
            else -> schedulePoll()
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
        // Keep the attempt on screen while it is read again (busy blocks every action), so the sign-in steps
        // don't vanish and reset the sheet's scroll position; only a failed read leaves it unconfirmed,
        // unless it had finished already: another can start whatever the read would have said.
        val result = try { api.login(id) } catch (e: Exception) {
            if (e !is CancellationException && current(ticket) && state.attempt?.pending != false) state = state.copy(loginReconciled = false)
            throw e
        }
        reconcile(result, ticket)
    }
    /** Takes a read of the reviewed attempt, unless another attempt replaced it meanwhile. */
    private suspend fun reconcile(result: RuntimeLogin, ticket: Long) {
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
        if (observed.state == "failed") reportFailure(null)
        if (observed.state in setOf("connected", "signed_out")) {
            awaitingOutcome = false
            state = state.copy(catalogLoaded = false)
            val saved = api.catalog()
            if (!current(ticket) || !canSignIn) return
            selection.saveCatalog(saved); state = state.copy(catalogLoaded = true)
            // Its key is gone, so the runtime starts over with a fresh sign-in.
            if (observed.state == "signed_out") { selection.loginReview = false; selection.loginAttemptId = null; state = state.copy(attempt = null, loginReconciled = false) }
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
        launch(login = true, failed = ::reportFailure) { ticket ->
            awaitingOutcome = true
            state = state.copy(loginReconciled = false)
            val result = api.code(id, attempt.attemptId, code.trim())
            if (!current(ticket) || !canSignIn) return@launch
            if (result.attemptId != attempt.attemptId) { state = state.copy(attemptMismatch = true, error = Words(R.string.storetext_runtime_signin_other_ignored)); return@launch }
            adopt(result, ticket)
        }
    }
    fun cancelLogin() {
        dropAnswer()
        val attempt = currentAttempt() ?: return
        val id = selection.loginRuntimeId ?: return
        awaitingOutcome = false
        // Remove authorization fields immediately. A DELETE receipt is still required for server cancellation.
        state = state.copy(attempt = attempt.copy(verificationUri = null, userCode = null, authorizationUrl = null, step = null), loginReconciled = false)
        launch(login = true) { ticket ->
            api.cancel(id, attempt.attemptId)
            if (current(ticket) && canSignIn) state = state.copy(attempt = attempt.copy(state = "cancelled", verificationUri = null,
                userCode = null, authorizationUrl = null, step = null), loginReconciled = true, message = Words(R.string.storetext_runtime_signin_cancelled))
        }
    }
    fun confirmLoginRestart() {
        val attempt = state.attempt ?: return
        if (active && canSignIn && !state.busy && state.loginReconciled && !state.attemptMismatch && !attempt.pending &&
            attempt.attemptId == selection.loginAttemptId && loginTargetCurrent()) {
            selection.loginReview = false; selection.loginAttemptId = null; state = state.copy(attempt = null, loginReconciled = false)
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
                dropAnswer()
                state = state.copy(attempt = attempt.copy(state = "failed", verificationUri = null, userCode = null, authorizationUrl = null, step = null),
                    message = Words(R.string.storetext_runtime_signin_expired))
                reportFailure(null)
            } else pollLogin(attempt)
        }
    }
    /**
     * A background read must not mark the sheet busy: that disables the answer field, which drops its focus
     * and hides the keyboard every few seconds. A changed attempt takes the regular path with the result already read;
     * an unreadable one is read again there.
     */
    private suspend fun pollLogin(seen: RuntimeLogin) {
        val ticket = generation
        val id = selection.loginRuntimeId
        val result = try { id?.let { api.login(it) } } catch (e: Exception) { if (e is CancellationException) throw e; null }
        if (!current(ticket) || state.busy || !canSignIn || !loginTargetCurrent()) return
        if (result != null && result == seen && result.attemptId == selection.loginAttemptId && state.attempt == seen) schedulePoll()
        else if (result == null) refreshLogin()
        else launch(login = true) { next -> reconcile(result, next) }
    }
    companion object {
        const val WAKE_ATTEMPTS = 90
        const val WAKE_INTERVAL_MS = 2_000L
    }
    /** Runs a change on the runtime's computer; an expired session signs out as everywhere else. */
    suspend fun <T> onComputer(change: suspend () -> T): T = try { change() } catch (_: NuphosApi.Failure.Unauthorized) {
        if (isSourceCurrent()) expired()
        throw CancellationException()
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
