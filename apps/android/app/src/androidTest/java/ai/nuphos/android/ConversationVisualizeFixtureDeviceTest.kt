package ai.nuphos.android

import android.app.Instrumentation
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.MutableState
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.click
import androidx.compose.ui.test.center
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import ai.nuphos.android.data.Http
import ai.nuphos.android.model.NuphosUser
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Drives MainActivity with a synthetic transport: a finished reply with a nuphos-visualize block shows the page
 * in the conversation, and tapping its button puts the prompt in the composer without sending it. Opt-in with
 * the same emulator-only argument as the conversation link fixture.
 */
@RunWith(AndroidJUnit4::class)
class ConversationVisualizeFixtureDeviceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private lateinit var app: NuphosApplication
    private lateinit var originalAuth: AuthSession
    private lateinit var auth: AuthSession
    private var activity: MainActivity? = null
    private val originals = mutableMapOf<String, OkHttpClient>()
    private val unexpected = CopyOnWriteArrayList<String>()
    private val requests = CopyOnWriteArrayList<Request>()
    private val team = "507f1f77bcf86cd799439011"
    private val token = "visualize-synthetic-no-credentials"
    @Volatile private var answered = false

    private val prompt = "Break this down by region"
    private val page = """<button style="display:block;width:100%;height:240px" onclick="nuphos.sendPrompt('$prompt')">Go</button>"""
    private val reply = "Here is the chart.\n\n```nuphos-visualize\n$page\n```\n\nDone."

    private fun detail(): String {
        val part = org.json.JSONObject().put("type", "text").put("text", reply)
        val message = org.json.JSONObject().put("id", "m1").put("role", "assistant").put("parts", org.json.JSONArray().put(part))
        return """{"title":"Visualize fixture chat","messages":[$message],"isOwner":true,"readOnly":false}"""
    }

    @Suppress("UNCHECKED_CAST")
    private fun setState(value: AuthSession.State) {
        val field = AuthSession::class.java.getDeclaredField("state\$delegate").also { it.isAccessible = true }
        (field.get(auth) as MutableState<AuthSession.State>).value = value
    }

    private fun identity() = instrumentation.runOnMainSync {
        AuthSession::class.java.getDeclaredField("token").also { it.isAccessible = true }.set(auth, token)
        AiAccess.activate(token)
        AiAccess.grant(token)
        setState(AuthSession.State.SignedIn(NuphosUser.preview))
    }

    @Before fun setup() {
        assumeTrue("Disposable emulator fixture is disabled by default",
            InstrumentationRegistry.getArguments().getString("isolatedConversationLinks") == "true")
        assertTrue("Physical devices require the isolated fixture package",
            Build.HARDWARE in setOf("ranchu", "goldfish") || instrumentation.targetContext.packageName == "ai.nuphos.android.adaptivefixture")
        instrumentation.uiAutomation.grantRuntimePermission(
            instrumentation.targetContext.packageName, android.Manifest.permission.POST_NOTIFICATIONS)
        app = instrumentation.targetContext.applicationContext as NuphosApplication
        assertNull("Refuse to replace an installed account", app.tokenStore.read())
        originalAuth = app.authSession
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            requests += request
            val path = request.url.encodedPath
            val body = when {
                request.method != "GET" -> {
                    unexpected += "${request.method} $path"
                    throw IOException("No writes are allowed")
                }
                path == "/auth/ai-consent" -> """{"version":"2026-11-23","accepted":true}"""
                path == "/auth/me" -> Http.json.encodeToString(NuphosUser.serializer(), NuphosUser.preview)
                path == "/teams" -> """{"teams":[{"id":"$team","name":"Fixture Alpha"}]}"""
                path == "/agent/credential-options" -> """{"options":{}}"""
                path == "/agent/devices" -> """{"devices":[]}"""
                path == "/auth/social/login" -> "{}"
                path.endsWith("/agent-runtimes/quota") -> """{"quotas":{}}"""
                path.endsWith("/agent-runtimes") -> """{"runtimes":[]}"""
                path == "/agent/conversations" -> """{"conversations":[],"nextCursor":null}"""
                path.endsWith("/resources") -> """{"resources":[]}"""
                path.startsWith("/agent/conversations/") -> detail()
                path == "/invitations" -> """{"invitations":[]}"""
                path.endsWith("/file-transfers/downloads") -> """{"groups":[]}"""
                path.endsWith("/favorites") -> """{"entries":[],"revision":0}"""
                path.endsWith("/members") -> """{"members":[]}"""
                path.endsWith("/connectors") -> "{}"
                path == "/agent/channels/mentions" -> """{"mentions":[]}"""
                path == "/agent/plans" -> """{"plans":[],"hasMore":false}"""
                path == "/agent/auto-mode/bypass" -> """{"bypass":false}"""
                else -> {
                    unexpected += "${request.method} $path"
                    throw IOException("Unexpected synthetic request")
                }
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200)
                .message("fixture").body(body.toResponseBody(Http.jsonMedia)).build()
        }.build()
        for (name in listOf("client", "chatClient")) {
            val field = Http::class.java.getDeclaredField(name).also { it.isAccessible = true }
            originals[name] = field.get(null) as OkHttpClient
            field.set(null, client)
        }
        instrumentation.runOnMainSync {
            app.conversationLinks.value.value?.let(app.conversationLinks::complete)
            auth = AuthSession(app, app.tokenStore)
            NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, auth)
            app.getSharedPreferences("nuphos.prefs", Context.MODE_PRIVATE).edit()
                .putString("nuphos.workspace.lastTeamId", team).commit()
        }
    }

    @After fun cleanup() {
        activity?.let { target ->
            val destroyed = CountDownLatch(1)
            val callback = androidx.test.runner.lifecycle.ActivityLifecycleCallback { current, stage ->
                if (current === target && stage == Stage.DESTROYED) destroyed.countDown()
            }
            instrumentation.runOnMainSync {
                val monitor = ActivityLifecycleMonitorRegistry.getInstance()
                monitor.addLifecycleCallback(callback)
                if (monitor.getLifecycleStageOf(target) == Stage.DESTROYED) destroyed.countDown() else target.finish()
            }
            assertTrue("Fixture Activity did not close", destroyed.await(5, TimeUnit.SECONDS))
            instrumentation.runOnMainSync { ActivityLifecycleMonitorRegistry.getInstance().removeLifecycleCallback(callback) }
        }
        if (::auth.isInitialized) instrumentation.runOnMainSync {
            (AuthSession::class.java.getDeclaredField("scope").also { it.isAccessible = true }.get(auth) as CoroutineScope).cancel()
            AiAccess.revoke()
            NuphosApplication::class.java.getDeclaredField("authSession").also { it.isAccessible = true }.set(app, originalAuth)
            app.conversationLinks.value.value?.let(app.conversationLinks::complete)
        }
        originals.forEach { (name, client) -> Http::class.java.getDeclaredField(name).also { it.isAccessible = true }.set(null, client) }
        if (::app.isInitialized) assertNull("Fixture persisted an account", app.tokenStore.read())
        assertTrue("Unexpected requests: $unexpected", unexpected.isEmpty())
    }

    private fun incoming(): Intent = Intent(app, MainActivity::class.java).setAction(Intent.ACTION_VIEW)
        .setData(Uri.parse("https://nuphos.ai/teams/$team/agent/visualize-chat"))

    private fun awaitText(text: String) {
        compose.waitUntil(10_000) {
            runCatching { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)
        }
        compose.onNodeWithText(text).assertIsDisplayed()
    }

    private fun snapshot(name: String) {
        if (InstrumentationRegistry.getArguments().getString("captureSynthetic") != "true") return
        java.io.File(app.getExternalFilesDir(null), "$name.png").outputStream().use {
            compose.onRoot().captureToImage().asAndroidBitmap().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    @Test fun tappingAButtonOnAVisualizationFillsTheComposerAndSendsNothing() {
        identity()
        val monitor = Instrumentation.ActivityMonitor(MainActivity::class.java.name, null, false)
        instrumentation.addMonitor(monitor)
        try {
            app.startActivity(incoming().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            activity = monitor.waitForActivityWithTimeout(10_000) as? MainActivity ?: throw AssertionError("MainActivity did not launch")
        } finally { instrumentation.removeMonitor(monitor) }

        compose.waitUntil(15_000) { runCatching { compose.onAllNodesWithTag("visualize-block").fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false) }
        // The block starts at 160 dp and grows past it only once the page has loaded and sized itself to its button.
        compose.waitUntil(15_000) {
            compose.onNodeWithTag("visualize-block").fetchSemanticsNode().size.height > 160 * app.resources.displayMetrics.density
        }
        assertTrue(compose.onAllNodesWithText(prompt, substring = true).fetchSemanticsNodes().isEmpty())
        snapshot("visualize-before-tap")

        compose.onNodeWithTag("visualize-block").performTouchInput { click(center) }
        compose.waitUntil(10_000) { compose.onAllNodesWithText(prompt, substring = true).fetchSemanticsNodes().isNotEmpty() }
        snapshot("visualize-composer-filled")
        // A POST would have failed the test in cleanup: the prompt was only put in the composer.
    }
}
