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
import androidx.compose.ui.test.performClick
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
 * Drives MainActivity with a synthetic transport: an open integration question shows its card in the
 * conversation, "Open Connectors" reaches the Connectors page, and the card goes once the Inbox
 * notice answers it. Opt-in with the same emulator-only argument as the conversation link fixture.
 */
@RunWith(AndroidJUnit4::class)
class ConversationIntegrationCardFixtureDeviceTest {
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
    private val token = "integration-card-synthetic-no-credentials"
    @Volatile private var answered = false

    private val question = "Connect Trello for this conversation?"
    private val tool = """{"type":"dynamic-tool","toolName":"request_user_decision","toolCallId":"ask-1","state":"output-available",""" +
        """"input":{"category":"integration","question":"$question","providers":["trello"]},"output":{"requestId":"req-1"}}"""
    private val notice = "Your question (requestId req-1) was answered from the Inbox.\\n" +
        "Answered by: \\\"Sam\\\", this conversation's owner: it is their own answer.\\n" +
        "Question: $question\\n\\nAnswer:\\nOptions: Done\\nAnswer:\\n- $question → Done\\nContinue the task with this answer."
    private val noticeMetadata = """{"version":1,"source":"agent.resource","sentAt":"2026-11-14T01:47:00Z",""" +
        """"sender":{"id":"nuphos:decision","type":"system","displayName":"Nuphos"}}"""

    private fun detail(): String {
        val ask = """{"id":"m1","role":"assistant","parts":[$tool]}"""
        val reply = """{"id":"m2","role":"user","metadata":$noticeMetadata,""" +
            """"parts":[{"type":"text","text":"$notice"}]}"""
        return """{"title":"Integration fixture chat","messages":[$ask${if (answered) ",$reply" else ""}],"isOwner":true,"readOnly":false}"""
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
                // My connections reads the member's own accounts and whether Google ones can connect.
                path == "/personal-credentials" -> """{"credentials":[]}"""
                path == "/teams/$team/google-oauth-client" -> """{"clientId":"fixture-client"}"""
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
        .setData(Uri.parse("https://nuphos.ai/teams/$team/agent/integration-chat"))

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

    @Test fun cardOpensConnectorsAndGoesOnceAnswered() {
        identity()
        val monitor = Instrumentation.ActivityMonitor(MainActivity::class.java.name, null, false)
        instrumentation.addMonitor(monitor)
        try {
            app.startActivity(incoming().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            activity = monitor.waitForActivityWithTimeout(10_000) as? MainActivity ?: throw AssertionError("MainActivity did not launch")
        } finally { instrumentation.removeMonitor(monitor) }

        awaitText(question)
        compose.onNodeWithTag("integration-choose").assertIsDisplayed()
        snapshot("integration-card-in-conversation")

        compose.onNodeWithTag("integration-connectors").performClick()
        awaitText("Connectors")
        assertTrue(compose.onAllNodesWithTag("integration-connectors").fetchSemanticsNodes().isEmpty())
        snapshot("integration-card-connectors")

        // The Inbox answer arrives as a notice; the reopened conversation no longer offers the card.
        answered = true
        app.startActivity(incoming().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("integration-connectors").fetchSemanticsNodes().isEmpty() }
        assertTrue(compose.onAllNodesWithTag("integration-choose").fetchSemanticsNodes().isEmpty())
        snapshot("integration-card-answered")
    }
}
