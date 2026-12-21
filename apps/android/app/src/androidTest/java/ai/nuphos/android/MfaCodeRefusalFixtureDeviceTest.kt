package ai.nuphos.android

import android.content.Context
import android.content.ContextWrapper
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.session.AuthSession
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** A wrong two-factor code at sign-in is explained in the app's own words, not the server's English message. */
class MfaCodeRefusalFixtureDeviceTest {
    private val inst = InstrumentationRegistry.getInstrumentation()

    @Test fun wrongCodeIsExplainedInTheAppsLanguage() {
        val app = inst.targetContext.applicationContext as NuphosApplication
        check(app.tokenStore.read() == null)
        val context = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("mfa_fixture_$name", mode)
        }
        val store = TokenStore(context)
        val auth = AuthSession(app, store)
        val paths = CopyOnWriteArrayList<String>()
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        val previous = field.get(null)
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val path = chain.request().url.encodedPath
            paths += path
            val body = when (path) {
                "/auth/email/verify-code" -> """{"error":{"code":"mfa_required","message":"Enter the code from your authenticator app.","details":{"mfaToken":"fixture-challenge"}}}"""
                "/auth/mfa/verify" -> """{"error":{"code":"invalid_mfa_code","message":"$SERVER_MESSAGE"}}"""
                else -> error("Unexpected synthetic request path")
            }
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(401).message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val scope = AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope
        val refused = CountDownLatch(1)
        var reason: String? = null
        try {
            inst.runOnMainSync {
                auth.signOut()
                auth.emailSignIn("fixture@example.com", "123456")
            }
            waitFor { auth.mfaChallenge == "fixture-challenge" }
            inst.runOnMainSync { auth.verifyMfa("000000") { reason = it; refused.countDown() } }
            assertTrue(refused.await(5, TimeUnit.SECONDS))
            runBlocking { withTimeout(5_000) { scope.coroutineContext[Job]!!.children.toList().forEach { it.join() } } }
            assertNotEquals("The server's English message is not shown as is", SERVER_MESSAGE, reason)
            assertEquals(app.getString(R.string.shell_auth_mfa_invalid), reason)
            inst.runOnMainSync {
                assertTrue(auth.state is AuthSession.State.SignedOut)
                // The challenge stays, so the next code can be tried without signing in again.
                assertEquals("fixture-challenge", auth.mfaChallenge)
                assertNull(store.read())
            }
            assertEquals(listOf("/auth/email/verify-code", "/auth/mfa/verify"), paths.toList())
        } finally {
            runBlocking { scope.coroutineContext[Job]!!.cancelAndJoin() }
            field.set(null, previous)
            inst.runOnMainSync { auth.signOut() }
            store.clear()
            assertNull(app.tokenStore.read())
        }
    }

    private fun waitFor(condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5_000
        while (true) {
            var met = false
            inst.runOnMainSync { met = condition() }
            if (met) return
            check(System.currentTimeMillis() < deadline) { "Timed out" }
            Thread.sleep(50)
        }
    }

    private companion object {
        const val SERVER_MESSAGE = "That code is not valid"
    }
}
