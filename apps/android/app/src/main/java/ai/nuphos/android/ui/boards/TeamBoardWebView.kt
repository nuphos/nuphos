package ai.nuphos.android.ui.boards

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.TeamBoardItem
import ai.nuphos.android.session.TeamBoardHost
import ai.nuphos.android.session.TeamBoardSandbox
import ai.nuphos.android.ui.components.Visualize
import ai.nuphos.android.ui.theme.LocalDarkTheme
import android.annotation.SuppressLint
import android.content.Context
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.ByteArrayInputStream
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * One load of an untrusted Board page. It can't load from the web, use storage or files, open pop-ups or navigate, and reaches
 * the app only through [host], which knows this Board alone. A reload is a new frame with a new nonce.
 * Main thread only.
 */
internal class TeamBoardFrame(
    context: Context,
    boardId: String,
    html: String,
    dark: Boolean,
    vars: Map<String, String>,
    private val host: TeamBoardHost,
    scope: CoroutineScope,
    private val onFailed: () -> Unit,
) {
    private val nonce = UUID.randomUUID().toString()
    private val page = TeamBoardSandbox.document(html, boardId, nonce, dark, vars).toByteArray(Charsets.UTF_8)
    private val calls = Job(scope.coroutineContext[Job])
    private val scope = CoroutineScope(scope.coroutineContext + calls)
    private var ready = false
    private val waiting = mutableListOf<JsonValue>()
    private var theme = TeamBoardSandbox.theme(dark, vars)
    private var items: List<TeamBoardItem>? = null

    val view = WebView(context)

    init {
        lockDown()
        view.loadUrl(TeamBoardSandbox.PAGE_URL)
    }

    @SuppressLint("SetJavaScriptEnabled", "RequiresFeature") // [isSupported] is checked before a frame is made.
    private fun lockDown() {
        view.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        view.settings.apply {
            javaScriptEnabled = true
            blockNetworkLoads = true
            cacheMode = WebSettings.LOAD_NO_CACHE
            allowFileAccess = false
            allowContentAccess = false
            domStorageEnabled = false
            setGeolocationEnabled(false)
            // Nothing is fetched, so there is no address to look up.
            safeBrowsingEnabled = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
        }
        WebViewCompat.addDocumentStartJavaScript(view, Visualize.SANDBOX_HARDENING, setOf("*"))
        // The page's origin is opaque, which only "*" matches; the main frame and the nonce decide instead.
        WebViewCompat.addWebMessageListener(view, TeamBoardSandbox.PORT, setOf("*")) { _, message, _, isMainFrame, _ ->
            if (isMainFrame) receive(message.data)
        }
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

            // Called off the main thread for every request the page makes; only its own document is answered.
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                if (request.isForMainFrame && request.url.toString() == TeamBoardSandbox.PAGE_URL)
                    WebResourceResponse("text/html", "utf-8", 200, "OK", TeamBoardSandbox.RESPONSE_HEADERS, ByteArrayInputStream(page))
                else WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))

            override fun onPageFinished(view: WebView, url: String?) {
                if (ready) return
                ready = true
                waiting.forEach(::send)
                waiting.clear()
                items?.let { send(TeamBoardSandbox.change(it)) }
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) onFailed()
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                onFailed()
                return true
            }
        }
    }

    private fun receive(raw: String?) {
        val request = TeamBoardSandbox.parseRequest(raw, nonce) ?: return
        scope.launch { deliver(host.handle(request)) }
    }

    /** Repaints the running page instead of reloading it. */
    fun showTheme(dark: Boolean, vars: Map<String, String>) {
        val next = TeamBoardSandbox.theme(dark, vars)
        if (next == theme) return
        theme = next
        deliver(next)
    }

    /** Tells the page its items changed, now or once it has loaded. */
    fun showItems(next: List<TeamBoardItem>) {
        if (next == items) return
        items = next
        if (ready) send(TeamBoardSandbox.change(next))
    }

    private var toTop: Int? = null

    /** Smoothly scrolls the page back to its top each time [request] changes; the first count only sets where to start. */
    fun showTop(request: Int) {
        val previous = toTop
        toTop = request
        if (previous != null && previous != request) view.pageUp(true)
    }

    private fun deliver(payload: JsonValue) {
        if (ready) send(payload) else waiting += payload
    }

    private fun send(payload: JsonValue) {
        view.evaluateJavascript(TeamBoardSandbox.dispatchScript(nonce, payload), null)
    }

    fun destroy() {
        calls.cancel()
        view.destroy()
    }

    companion object {
        /** A Board opens only where the WebView can apply all of its limits. */
        fun isSupported(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
    }
}

/**
 * A Board's page. [reloads] changing, or the page itself, starts it over; theme and [items] changes do not.
 * [toTop] changing scrolls it back to its top.
 */
@Composable
internal fun TeamBoardWebView(
    boardId: String,
    html: String,
    items: List<TeamBoardItem>?,
    reloads: Int,
    toTop: Int,
    host: TeamBoardHost,
    onFailed: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (!remember { TeamBoardFrame.isSupported() }) {
        LaunchedEffect(Unit) { onFailed() }
        return
    }
    val dark = LocalDarkTheme.current
    val vars = Visualize.vars(MaterialTheme.colorScheme, dark)
    val failed by rememberUpdatedState(onFailed)
    val scope = rememberCoroutineScope()
    key(html, reloads) {
        AndroidView(
            modifier = modifier.testTag("boards.webview"),
            factory = { context ->
                TeamBoardFrame(context, boardId, html, dark, vars, host, scope) { failed() }.run { view.also { it.tag = this } }
            },
            update = { view ->
                val frame = view.tag as TeamBoardFrame
                frame.showTheme(dark, vars)
                items?.let(frame::showItems)
                frame.showTop(toTop)
            },
            onRelease = { (it.tag as TeamBoardFrame).destroy() },
        )
    }
}
