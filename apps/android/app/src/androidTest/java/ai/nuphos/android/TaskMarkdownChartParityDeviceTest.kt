package ai.nuphos.android

import androidx.compose.ui.text.style.TextDecoration
import ai.nuphos.android.ui.theme.BrandTextLight
import ai.nuphos.android.ui.theme.BrandTextDark
import android.content.ClipboardManager
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.width
import androidx.navigation.compose.rememberNavController
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ai.nuphos.android.data.Http
import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TokenStore
import ai.nuphos.android.model.Team
import ai.nuphos.android.model.ToolCard
import ai.nuphos.android.session.AgentStore
import ai.nuphos.android.session.AiAccess
import ai.nuphos.android.session.AuthSession
import ai.nuphos.android.ui.LocalAgentStore
import ai.nuphos.android.ui.LocalAuthSession
import ai.nuphos.android.ui.chat.ConversationScreen
import ai.nuphos.android.ui.chat.ToolCardView
import ai.nuphos.android.ui.chats.ChannelScreen
import ai.nuphos.android.ui.components.MarkdownText
import ai.nuphos.android.ui.theme.LocalChatCanvas
import ai.nuphos.android.ui.theme.NuphosTheme
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.annotation.DelicateCoilApi
import coil3.asImage
import coil3.decode.DataSource
import coil3.intercept.Interceptor
import coil3.request.ErrorResult
import coil3.request.ImageResult
import coil3.request.SuccessResult
import kotlinx.coroutines.CompletableDeferred
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Parity fixture tests for Task Markdown rendering and inline Chart cards (#6603).
 * Synthetic data only; `-e darkTheme true` switches appearance and `-e captureTag <prefix>` writes PNGs.
 */
@OptIn(DelicateCoilApi::class)
@RunWith(AndroidJUnit4::class)
class TaskMarkdownChartParityDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val inst = InstrumentationRegistry.getInstrumentation()
    private val args get() = InstrumentationRegistry.getArguments()
    private val dark get() = args.getString("darkTheme") == "true"
    private val captureTag get() = args.getString("captureTag")
    private val token = "synthetic-markdown-chart-parity"
    private val team = Team("aaaaaaaaaaaaaaaaaaaaaaaa", "Fixture A")
    private lateinit var store: AgentStore
    private lateinit var auth: AuthSession
    private lateinit var tokens: TokenStore
    private lateinit var original: OkHttpClient
    private var savedAccess: Any? = null
    private val requestedImages = CopyOnWriteArrayList<String>()
    private var holdLoading: CompletableDeferred<Unit>? = null

    @Suppress("UNCHECKED_CAST") private fun access() = AiAccess::class.java.getDeclaredField("state")
        .also { it.isAccessible = true }.get(AiAccess) as MutableState<Any?>

    private val goodImg = "https://example.com/assets/diagram.png"
    private val brokenImg = "https://example.com/assets/broken.png"
    private val slowImg = "https://example.com/assets/slow.png"
    private val portraitImg = "https://example.com/assets/portrait.png"
    private val nestedImg = "https://example.com/assets/nested.png"

    private val channelReply = """
        ### Channel rollout

        Read the [release notes](https://example.com/notes) and check:

        ```sh
        kubectl rollout status deploy/api
        ```

        1. Smoke test staging
        2. Monitor error rates
    """.trimIndent()

    private val reportGroup = "0123456789abcdef01234567"
    private fun channelConversation(id: String, text: String, quote: Boolean = false): String {
        val reply = if (quote) ""","replyTo":{"id":"cu1","authorName":"Preview User","text":"Post the rollout checklist."}""" else ""
        return """{"sessionId":"$id","kind":"channel","title":"Release channel","isOwner":true,"transcriptUpdatedAt":"t","messageCount":2,"activitySeq":2,"readSeq":2,
        "faces":[{"id":"bot-rel","name":"Release Bot","agent":{"avatar":"05-rembrandt"}}],"messages":[
        {"id":"cu1","role":"user","metadata":{"version":1,"sender":{"type":"user","id":"viewer","displayName":"Preview User"},"sentAt":"2026-11-08T09:55:00Z"},"parts":[{"type":"text","text":"Post the rollout checklist."}]},
        {"id":"ca1","role":"user","metadata":{"version":1,"sender":{"type":"agent","id":"bot-rel","displayName":"Release Bot"},"sourceSessionId":"bot-rel","sentAt":"2026-11-08T09:56:00Z"$reply},"parts":[{"type":"text","text":${jsonString(text)}}]}]}"""
    }

    private val markdownReply = """
        ### Rollout summary

        Check the [Nuphos docs](https://example.com/docs) or open https://example.com/guide and run `https://example.com/setup`.

        ```kotlin
        val summary = buildDeploymentReport(region = "us-west-2", includeMetrics = true, retryLimit = 3)
        println(summary.toJson())
        ```

        <img src="$goodImg" width="260" alt="Rollout preview">

        ![Broken preview]($brokenImg)

        1. Verify staging links
        2. Inspect code block contrast
    """.trimIndent()

    private val markdownConversation get() = """{"sessionId":"task-md","title":"Rollout notes","isOwner":true,"canManage":true,
        "readOnly":false,"agentRuntime":"openab","messages":[
        {"id":"u1","role":"user","parts":[{"type":"text","text":"Summarize the rollout with links, code, and preview."}]},
        {"id":"a1","role":"assistant","parts":[{"type":"text","text":${jsonString(markdownReply)},"state":"done"}]}],
        "runtimeState":{"schemaVersion":2,"state":"idle","phase":"idle","actions":{"send":true}}}"""

    private val tripChart = """{"type":"bar","title":"Trip budget (EUR)","xKey":"item","series":[{"key":"eur","label":"EUR"}],"data":[{"item":"Hotel","eur":240},{"item":"Food","eur":120},{"item":"Transit","eur":40}]}"""
    private val tripReply = "I opened the itinerary and the budget chart beside the chat."
    private val tripConversation get() = """{"sessionId":"task-chart","title":"Lisbon trip task","isOwner":true,"canManage":true,
        "readOnly":false,"agentRuntime":"openab","messages":[
        {"id":"t-u","role":"user","parts":[{"type":"text","text":"Make me an itinerary page and a budget chart."}]},
        {"id":"t-a","role":"assistant","parts":[
          {"type":"tool-render_artifact","toolCallId":"t-art","state":"output-available","completedAt":1794131730000,
           "input":{"label":"Show the itinerary","artifactId":"lisbon-itinerary","title":"Lisbon itinerary","kind":"html",
             "content":"<!doctype html><html><body><h1>Lisbon, two days</h1></body></html>"},
           "output":{"artifactId":"lisbon-itinerary","title":"Lisbon itinerary","kind":"html","shown":"The artifact is open beside the chat."}},
          {"type":"tool-render_chart","toolCallId":"t-chart","state":"output-available","completedAt":1794131731000,"input":$tripChart,"output":$tripChart},
          {"type":"text","text":"$tripReply","state":"done"}]}],
        "runtimeState":{"schemaVersion":2,"state":"idle","phase":"idle","actions":{"send":true}}}"""

    private fun jsonString(value: String): String =
        "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\""

    private fun testPatternBitmap(): Bitmap {
        val bmp = Bitmap.createBitmap(480, 260, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val bars = intArrayOf(
            Color.rgb(98, 98, 98), Color.rgb(192, 192, 0), Color.rgb(0, 192, 192),
            Color.rgb(0, 192, 0), Color.rgb(192, 0, 192), Color.rgb(192, 0, 0), Color.rgb(0, 0, 192),
        )
        val paint = Paint()
        val w = bmp.width / bars.size.toFloat()
        bars.forEachIndexed { i, c ->
            paint.color = c
            canvas.drawRect(i * w, 0f, (i + 1) * w, bmp.height * 0.72f, paint)
        }
        paint.color = Color.rgb(32, 34, 38)
        canvas.drawRect(0f, bmp.height * 0.72f, bmp.width.toFloat(), bmp.height.toFloat(), paint)
        paint.color = Color.WHITE
        canvas.drawRect(bmp.width * 0.25f, bmp.height * 0.72f, bmp.width * 0.5f, bmp.height.toFloat(), paint)
        return bmp
    }

    @Before fun before() {
        val target = inst.targetContext
        SingletonImageLoader.setUnsafe(ImageLoader.Builder(target).components {
            add(object : Interceptor {
                override suspend fun intercept(chain: Interceptor.Chain): ImageResult {
                    val url = chain.request.data.toString()
                    requestedImages += url
                    if (url == slowImg) holdLoading?.await()
                    return if (url == brokenImg) {
                        ErrorResult(null, chain.request, IOException("Synthetic broken image"))
                    } else {
                        val bitmap = if (url == portraitImg) Bitmap.createBitmap(120, 240, Bitmap.Config.ARGB_8888) else testPatternBitmap()
                        SuccessResult(bitmap.asImage(), chain.request, DataSource.MEMORY)
                    }
                }
            })
        }.build())

        val context = object : ContextWrapper(target) {
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("md-chart-parity", mode)
        }
        val field = Http::class.java.getDeclaredField("client").also { it.isAccessible = true }
        original = field.get(null) as OkHttpClient
        field.set(null, OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            val path = request.url.encodedPath
            val body = when {
                path.endsWith("/agent/conversations/task-md") -> markdownConversation
                path.endsWith("/agent/conversations/task-chart") -> tripConversation
                path.endsWith("/agent/conversations/chat-md") -> channelConversation("chat-md", channelReply)
                path.endsWith("/agent/conversations/chat-image") -> channelConversation("chat-image", "![Rollout]($goodImg)")
                path.endsWith("/agent/conversations/chat-portrait") -> channelConversation("chat-portrait", "![Portrait]($portraitImg)")
                path.endsWith("/agent/conversations/chat-nested") -> channelConversation(
                    "chat-nested", "- Parent item\n    - ![Nested diagram]($nestedImg)")
                path.endsWith("/agent/conversations/chat-quote") -> channelConversation(
                    "chat-quote", "Preview\n\n![Rollout]($goodImg)\n\nReady", quote = true)
                path.endsWith("/agent/conversations/chat-file") -> channelConversation(
                    "chat-file", "Report\n\n![Report](https://nuphos.ai/_reply-images/$reportGroup)", quote = true)
                path.endsWith("/chat-file/attachments/$reportGroup") ->
                    """{"groupId":"$reportGroup","expiresAt":"2099-01-01T00:00:00Z","files":[{"id":"report","fileName":"report.pdf","status":"ready","contentType":"application/pdf"}]}"""
                path.endsWith("/agent/conversations/chat-short") -> channelConversation("chat-short", "OK")
                path.endsWith("/queue") -> """{"messages":[]}"""
                path.endsWith("/ai-consent") -> """{"version":"${ai.nuphos.android.data.AccountApi.AI_CONSENT_VERSION}","accepted":true}"""
                path.endsWith("/auth/me") -> """{"id":"viewer","email":"viewer@example.com","name":"Preview User"}"""
                path.endsWith("/agent/conversations") -> """{"conversations":[],"hasMore":false}"""
                path.endsWith("/agents") -> """{"agents":[]}"""
                path.endsWith("/agent/triggers") -> "[]"
                path.endsWith("/resources") -> """{"resources":[]}"""
                path.endsWith("/read") -> """{"activitySeq":2,"readSeq":2,"unread":false}"""
                else -> "{}"
            }
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("fixture")
                .body(body.toResponseBody(Http.jsonMedia)).build()
        }.build())
        val app = target.applicationContext as NuphosApplication
        val authContext = object : ContextWrapper(app) {
            override fun getApplicationContext(): Context = this
            override fun getSharedPreferences(name: String, mode: Int) = super.getSharedPreferences("md_chart_parity_$name", mode)
        }
        tokens = TokenStore(authContext)
        tokens.write(token)
        inst.runOnMainSync { savedAccess = access().value; auth = AuthSession(app, tokens); auth.restore() }
        var ready = false
        repeat(100) { if (!ready) { inst.runOnMainSync { ready = auth.user != null && auth.aiAllowed }; Thread.sleep(50) } }
        assertTrue("Synthetic sign-in did not finish", ready)
        inst.runOnMainSync { store = AgentStore(token, context); store.acceptMemberships(listOf(team), team.id) }
    }

    @After fun after() {
        holdLoading?.complete(Unit)
        holdLoading = null
        SingletonImageLoader.reset()
        inst.runOnMainSync {
            if (::store.isInitialized) store.disposeForConsent()
            if (::auth.isInitialized) auth.signOut()
            access().value = savedAccess
        }
        if (::tokens.isInitialized) tokens.clear()
        Http::class.java.getDeclaredField("client").also { it.isAccessible = true }.set(null, original)
    }

    @Test fun markdownRichReplyCaptureAndInteractions() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ConversationScreen("task-md", fresh = false, onBack = {}, nav = rememberNavController())
                }
            }
        }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Rollout summary", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("markdown-image", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("markdown-image-error", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }

        // A link in running text is link blue and underlined.
        val linkNode = compose.onNodeWithText("Nuphos docs", substring = true, useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        linkNode.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val linkAnnotations = layouts.single().layoutInput.text.getLinkAnnotations(0, layouts.single().layoutInput.text.length)
        val docsLink = linkAnnotations.first { (it.item as? LinkAnnotation.Url)?.url == "https://example.com/docs" }
        val style = (docsLink.item as LinkAnnotation.Url).styles?.style
        assertEquals(if (dark) BrandTextDark else BrandTextLight, style?.color)
        assertEquals(TextDecoration.Underline, style?.textDecoration)

        // Verify code block header & copy feedback.
        compose.onNodeWithTag("markdown-code-block", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("code-block-copy", useUnmergedTree = true).assertIsDisplayed()

        // Capture full Task Markdown reply (Light/Dark).
        capture("markdown")

        // Verify code block copy copies complete code and shows Copied state.
        compose.onNodeWithTag("code-block-copy", useUnmergedTree = true).performClick()
        compose.waitUntil(2_000) {
            compose.onNodeWithTag("code-block-copy", useUnmergedTree = true)
                .fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription) == "Copied"
        }
        compose.runOnIdle {
            val clipboard = inst.targetContext.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val copied = clipboard.primaryClip?.getItemAt(0)?.text?.toString().orEmpty()
            assertTrue("Expected full code copied, got: $copied", copied.contains("buildDeploymentReport") && copied.contains("println"))
        }

        // Verify tapping loaded inline <img> opens full-screen preview and Close dismisses it.
        compose.onNodeWithTag("markdown-image", useUnmergedTree = true).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("markdown-image-preview").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("markdown-image-preview-close").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("markdown-image-preview").fetchSemanticsNodes().isEmpty() }

        // Verify transcript scroll still works cleanly.
        compose.onNodeWithTag("transcript-list").performTouchInput { swipeUp(); swipeDown() }
        compose.onNodeWithText("Rollout summary", substring = true, useUnmergedTree = true).assertExists()
    }

    @Test fun selectableMarkdownKeepsLinkAndImageTapsAndLoadingErrorStates() {
        val opened = mutableListOf<String>()
        holdLoading = CompletableDeferred()
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(LocalChatCanvas.current).padding(16.dp)) {
                    MarkdownText(
                        text = "Open [Guide](https://example.com/guide)\n\n![Slow]($slowImg)\n\n![Broken]($brokenImg)",
                        onLink = { opened += it },
                        selectable = true,
                    )
                }
            }
        }
        compose.waitUntil(5_000) {
            compose.onAllNodesWithTag("assistant-selectable").fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("markdown-image-loading", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() &&
                compose.onAllNodesWithTag("markdown-image-error", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }

        // Tap link inside SelectionContainer -> link still fires.
        val linkNode = compose.onNodeWithText("Guide", substring = true, useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        linkNode.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { assertTrue(it(layouts)) }
        val text = layouts.single().layoutInput.text.text
        val box = layouts.single().getBoundingBox(text.indexOf("Guide"))
        linkNode.performTouchInput { click(Offset(box.center.x, box.center.y)) }
        compose.runOnIdle { assertEquals(listOf("https://example.com/guide"), opened) }

        // Tap error fallback URL -> dispatches onLink.
        opened.clear()
        compose.onNodeWithTag("markdown-image-error", useUnmergedTree = true).performClick()
        compose.runOnIdle { assertEquals(listOf(brokenImg), opened) }

        // Release slow image -> transitions from loading placeholder to loaded image and opens preview on tap.
        holdLoading?.complete(Unit)
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("markdown-image", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("markdown-image", useUnmergedTree = true).performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("markdown-image-preview").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("markdown-image-preview-close").performClick()
    }

    @Test fun indentedListItemImageStillLoadsThroughCoilFallback() {
        val md = "- Parent item\n    - ![Nested diagram]($nestedImg)"
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Column(Modifier.fillMaxSize().background(LocalChatCanvas.current).padding(16.dp)) {
                    MarkdownText(md)
                }
            }
        }
        compose.waitUntil(5_000) { nestedImg in requestedImages }
        assertTrue("Indented list-item image should still load via Coil3ImageTransformerImpl", nestedImg in requestedImages)
    }

    private fun openChannel(id: String) {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ChannelScreen(id, onBack = {}, onLink = {})
                }
            }
        }
    }

    private fun awaitInChat(matcher: SemanticsMatcher) {
        compose.waitUntil(10_000) { compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(matcher, useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun channelImageRendersWithoutAnIntrinsicMeasurement() {
        openChannel("chat-image")
        awaitInChat(hasTestTag("markdown-image"))
    }

    @Test fun channelPortraitFitsTheHeightLimitAndKeepsItsBubbleCompact() {
        openChannel("chat-portrait")
        awaitInChat(hasTestTag("markdown-image"))
        compose.onNodeWithTag("markdown-image", useUnmergedTree = true)
            .assertWidthIsEqualTo(160.dp).assertHeightIsEqualTo(320.dp)
        val bubble = compose.onNode(hasTestTag("channel-bubble") and hasAnyDescendant(hasTestTag("markdown-image")),
            useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("The portrait bubble should wrap the image and its padding", bubble.width <= 190.dp)
    }

    @Test fun channelIndentedListImageUsesTheMarkdownTransformer() {
        openChannel("chat-nested")
        compose.waitUntil(10_000) { nestedImg in requestedImages }
        awaitInChat(hasText("Parent item", substring = true))
        compose.onNodeWithTag("markdown-image", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test fun channelImageKeepsTheQuoteAndTextOnBothSides() {
        openChannel("chat-quote")
        awaitInChat(hasTestTag("markdown-image"))
        compose.onNodeWithTag("channel-reply-quote", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Preview", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Ready", useUnmergedTree = true).assertIsDisplayed()
        capture("channel-image-quote")
    }

    @Test fun channelFileCitationShowsTheFileInsteadOfLoadingItAsAnImage() {
        openChannel("chat-file")
        awaitInChat(hasText("report.pdf"))
        compose.onNodeWithText("Report", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("channel-reply-quote", useUnmergedTree = true).assertIsDisplayed()
        assertTrue(requestedImages.none { "_reply-images/" in it })
        capture("channel-file-quote")
    }

    @Test fun aShortChannelPostStillWrapsItsWords() {
        openChannel("chat-short")
        awaitInChat(hasText("OK"))
        val bubble = compose.onNode(hasTestTag("channel-bubble") and hasAnyDescendant(hasText("OK")),
            useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val row = compose.onNodeWithTag("channel-transcript").fetchSemanticsNode().boundsInRoot
        assertTrue("Short text must not stretch across the chat", bubble.width < row.width / 2)
    }

    @Test fun channelPostMarkdownCapture() {
        openChannel("chat-md")
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("Channel rollout", substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("markdown-code-block", useUnmergedTree = true).assertIsDisplayed()
        capture("channel-markdown")
    }

    @Test fun chartTaskAndOpenPanelCapture() {
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                CompositionLocalProvider(LocalAgentStore provides store, LocalAuthSession provides auth) {
                    ConversationScreen("task-chart", fresh = false, onBack = {}, nav = rememberNavController())
                }
            }
        }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("chart-card").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("chart-canvas", useUnmergedTree = true).assertIsDisplayed()
        // Single-series chart hides legend, matching iOS `.chartLegend(chart.series.count > 1 ? .visible : .hidden)`.
        compose.onAllNodesWithTag("chart-legend", useUnmergedTree = true).assertCountEquals(0)
        capture("chart-task")

        compose.onNodeWithTag("chart-card").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("tool-card-panel").fetchSemanticsNodes().isNotEmpty() }
        capture("chart-open")
        compose.onNodeWithTag("tool-card-close").performClick()
    }

    @Test fun multiSeriesAndLineChartsCapture() {
        val grouped = ToolCard.Chart(
            id = "multi-bar",
            type = "bar",
            title = "Monthly requests (k)",
            description = "API, Web, and Mobile traffic across Q1",
            xKey = "month",
            series = listOf("api" to "API", "web" to "Web", "mobile" to "Mobile"),
            rows = listOf(
                mapOf("month" to JsonValue.Str("Jan"), "api" to JsonValue.Number(180.0), "web" to JsonValue.Number(120.0), "mobile" to JsonValue.Number(75.0)),
                mapOf("month" to JsonValue.Str("Feb"), "api" to JsonValue.Number(230.0), "web" to JsonValue.Number(145.0), "mobile" to JsonValue.Number(95.0)),
                mapOf("month" to JsonValue.Str("Mar"), "api" to JsonValue.Number(260.0), "web" to JsonValue.Number(190.0), "mobile" to JsonValue.Number(135.0)),
            ),
        )
        val line = ToolCard.Chart(
            id = "multi-line",
            type = "line",
            title = "Response latency (ms)",
            description = "Median vs p95 over four releases",
            xKey = "ver",
            series = listOf("p50" to "p50", "p95" to "p95"),
            rows = listOf(
                mapOf("ver" to JsonValue.Str("v1"), "p50" to JsonValue.Number(42.0), "p95" to JsonValue.Number(140.0)),
                mapOf("ver" to JsonValue.Str("v2"), "p50" to JsonValue.Number(38.0), "p95" to JsonValue.Number(118.0)),
                mapOf("ver" to JsonValue.Str("v3"), "p50" to JsonValue.Number(31.0), "p95" to JsonValue.Number(96.0)),
                mapOf("ver" to JsonValue.Str("v4"), "p50" to JsonValue.Number(28.0), "p95" to JsonValue.Number(84.0)),
            ),
        )
        compose.setContent {
            NuphosTheme(darkTheme = dark) {
                Column(
                    Modifier.fillMaxSize().background(LocalChatCanvas.current)
                        .verticalScroll(rememberScrollState()).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    ToolCardView(grouped, onLink = {})
                    ToolCardView(line, onLink = {})
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Monthly requests (k)").fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodesWithTag("chart-legend", useUnmergedTree = true).assertCountEquals(2)
        compose.onNodeWithText("API", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("p95", useUnmergedTree = true).assertIsDisplayed()
        capture("chart-multi")
    }

    private fun capture(name: String) {
        val prefix = captureTag ?: return
        compose.waitForIdle()
        Thread.sleep(600)
        val output = File(inst.targetContext.externalMediaDirs.first(), "parity_shots").apply { mkdirs() }
        val bitmap = inst.uiAutomation.takeScreenshot() ?: error("Screenshot unavailable")
        val theme = if (dark) "dark" else "light"
        File(output, "$prefix-$name-$theme.png").outputStream().use { check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    }
}
