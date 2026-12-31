package ai.nuphos.android.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Interceptor
import okhttp3.Response

/**
 * Step-up re-authentication. With two-factor authentication on, some actions
 * answer `403 reauth_required` (`method: mfa`) unless a code was entered in the
 * last few minutes. [StepUpInterceptor] sits on [Http.client], so every request
 * gets the same treatment: ask for a code ([StepUpDialogHost] shows it),
 * confirm it on `POST /auth/mfa/reauth`, then send the request once more.
 *
 * Without two-factor authentication a few actions ask for a recent sign-in
 * instead (`method: sign_in`). That signs in with a code sent by email and uses
 * the new session for the one repeated request, so the app and what is being
 * filled in stay as they are.
 */
object StepUp {
    /** The account asking; set while the dialog is up. */
    var token: String? by mutableStateOf(null)
        private set
    /** Whether it asks for a new sign-in instead of a two-factor code. */
    var signIn by mutableStateOf(false)
        private set

    /** Set while a host can show the dialog; without one, nothing asks. */
    @Volatile var hosted = false

    private val lock = Any()
    private var answer: CompletableDeferred<String?>? = null

    /** What a refusal asks for, `mfa` or `sign_in`; null when it is not a step-up. */
    fun method(body: String): String? = runCatching {
        val error = Http.json.parseToJsonElement(body).jsonObject["error"]?.jsonObject
        if (error?.get("code")?.jsonPrimitive?.contentOrNull != "reauth_required") return null
        error["details"]?.jsonObject?.get("method")?.jsonPrimitive?.contentOrNull?.takeIf { it == "mfa" || it == "sign_in" }
    }.getOrNull()

    /**
     * Blocks the calling network thread until the user answers; requests that ask together share one answer.
     * Returns the session to repeat the request with, or null when the user cancelled.
     */
    internal fun confirm(token: String, signIn: Boolean): String? {
        if (!hosted) return null
        val pending = synchronized(lock) {
            answer ?: CompletableDeferred<String?>().also { answer = it; this.signIn = signIn; this.token = token }
        }
        return runBlocking { pending.await() }
    }

    /** Sends the code; throws when it is refused, which keeps the dialog up. */
    suspend fun submit(code: String) {
        val account = token ?: return
        AccountApi(account).reauthMfa(code)
        finish(account)
    }

    /** Signs in again with the code sent to [email]; throws when it is refused, which keeps the dialog up. */
    suspend fun submitSignIn(email: String, code: String) = withContext(NonCancellable) {
        val account = token ?: return@withContext
        val fresh = AccountApi("").emailSignIn(email, code)
        BackendOrigin.bind(fresh, BackendOrigin.forToken(account))
        // Cancelled while the code was checked: nothing uses the new session, so it does not stay behind.
        if (token != account || !finish(fresh)) AccountApi(fresh).endSession()
    }

    /** Answers with a passkey instead of a code. */
    suspend fun submitPasskey(activity: android.app.Activity) {
        val account = token ?: return
        val api = AccountApi(account)
        api.reauthMfaPasskey(Passkeys.answer(activity, api.sessionPasskeyOptions()))
        finish(account)
    }

    fun cancel() { finish(null) }

    /** Whether a request was still waiting for the answer. */
    internal fun finish(session: String?): Boolean {
        val pending = synchronized(lock) { answer.also { answer = null; token = null } }
        return pending?.complete(session) == true
    }
}

class StepUpInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (response.code != 403 || request.url.encodedPath.endsWith("/auth/mfa/reauth")) return response
        val body = response.peekBody(64 * 1024).string()
        val token = request.header("Authorization")?.removePrefix("Bearer ")
        val method = StepUp.method(body) ?: return response
        // Account settings that need a recent sign-in ask on their own page (TwoFactorSheet).
        if (token.isNullOrBlank() || method == "sign_in" && request.url.encodedPath.startsWith("/auth/")) return response
        val session = StepUp.confirm(token, signIn = method == "sign_in") ?: return response
        response.close()
        if (session == token) return chain.proceed(request)
        return try { chain.proceed(request.newBuilder().header("Authorization", "Bearer $session").build()) }
        finally { runBlocking { AccountApi(session).endSession() } }
    }
}
