package ai.nuphos.android

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.StepUpInterceptor
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.StepUpDialogHost
import ai.nuphos.android.ui.theme.NuphosTheme
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/** A request that needs a recent sign-in, on the real dialog, with every reply synthetic. */
@RunWith(AndroidJUnit4::class)
class SignInAgainFixtureDeviceTest {
    @get:Rule val compose = createComposeRule()
    private val requests = CopyOnWriteArrayList<String>()
    private val user = NuphosUser.preview
    @Volatile private var cooldown = false
    private fun text(id: Int, vararg args: Any) = InstrumentationRegistry.getInstrumentation().targetContext.getString(id, *args)

    /** Sends one refused request with the dialog mounted, and returns the status it ends with. */
    private fun send(answer: () -> Unit): Int {
        val shared = Http.client
        Http.client = OkHttpClient.Builder().addInterceptor(StepUpInterceptor()).addInterceptor { chain ->
            val request = chain.request(); val session = request.header("Authorization")
            requests += "${request.method} ${request.url.encodedPath} ${session.orEmpty()}".trim()
            val (code, body) = when (request.url.encodedPath) {
                "/auth/email/request-code" -> if (cooldown) 429 to """{"error":{"code":"otp_cooldown","message":"Refused"}}""" else 200 to """{"ok":true}"""
                "/auth/email/verify-code" -> if ("123456" in okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()) 200 to """{"token":"synthetic-fresh"}"""
                    else 400 to """{"error":{"code":"otp_invalid","message":"Refused"}}"""
                "/auth/sessions/current" -> 200 to "{}"
                "/agent/devices/host/agents/custom" -> if (session == "Bearer synthetic-fresh") 201 to "{}"
                    else 403 to """{"error":{"code":"reauth_required","details":{"method":"sign_in"}}}"""
                else -> error("Unexpected synthetic request path")
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        try {
            val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as NuphosApplication
            val auth = AuthSession(app, app.tokenStore)
            @Suppress("UNCHECKED_CAST")
            (AuthSession::class.java.getDeclaredField("state\$delegate").also { it.isAccessible = true }.get(auth) as MutableState<Any>).value = AuthSession.State.SignedIn(user)
            compose.setContent { NuphosTheme { CompositionLocalProvider(LocalAuthSession provides auth) { StepUpDialogHost() } } }
            compose.waitForIdle()
            var status = 0
            val call = thread {
                status = Http.client.newCall(Request.Builder().url("https://api.example.test/agent/devices/host/agents/custom")
                    .header("Authorization", "Bearer synthetic-app").put("{}".toRequestBody(Http.jsonMedia)).build()).execute().use { it.code }
            }
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("step-up.email").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("step-up.email").assertTextEquals(text(R.string.shell_step_up_email_body, user.email.orEmpty()))
            compose.waitUntil(5_000) { requests.any { "request-code" in it } }
            answer(); call.join(5_000)
            compose.waitForIdle(); compose.onNodeWithTag("step-up.email").assertDoesNotExist()
            return status
        } finally { Http.client = shared }
    }

    @Test fun anEmailedCodeFinishesTheRequestAndEndsItsSession() {
        assertEquals(201, send {
            compose.onNodeWithTag("mfa.code").performTextInput("000000")
            compose.waitUntil(5_000) { compose.onAllNodesWithTag("mfa.error").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("mfa.error").assertTextEquals(text(R.string.shell_auth_code_expired))
            compose.onNodeWithTag("mfa.code").performTextInput("123456")
            compose.waitUntil(5_000) { requests.any { "sessions" in it } }
        })
        assertEquals(listOf("PUT /agent/devices/host/agents/custom Bearer synthetic-app", "POST /auth/email/request-code", "POST /auth/email/verify-code",
            "POST /auth/email/verify-code", "PUT /agent/devices/host/agents/custom Bearer synthetic-fresh", "DELETE /auth/sessions/current Bearer synthetic-fresh"), requests.toList())
    }

    @Test fun cancellingLeavesTheRequestRefused() {
        assertEquals(403, send { compose.onNodeWithText(text(R.string.cancel)).performClick() })
        assertEquals(1, requests.count { "agents/custom" in it }); assertFalse(requests.any { "verify-code" in it })
    }

    @Test fun askingAgainRightAwayUsesTheCodeAlreadySent() {
        cooldown = true
        val tooMany = text(R.string.shell_email_too_many_codes)
        assertEquals(201, send {
            compose.waitForIdle(); compose.onNodeWithText(tooMany).assertDoesNotExist()
            compose.onNodeWithText(text(R.string.shell_resend_code)).performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithText(tooMany).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("mfa.code").performTextInput("123456")
        })
    }
}
