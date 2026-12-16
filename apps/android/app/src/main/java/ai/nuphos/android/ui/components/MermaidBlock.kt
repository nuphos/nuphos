package ai.nuphos.android.ui.components

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import ai.nuphos.android.R
import ai.nuphos.android.ui.theme.IosColor
import ai.nuphos.android.ui.theme.IosText
import ai.nuphos.android.ui.theme.LocalMuted
import java.io.ByteArrayInputStream
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonPrimitive

/**
 * Offline, network-isolated Mermaid rendering rules shared by the inline card and fullscreen
 * viewer. Diagram source is JSON-encoded (never interpolated raw into HTML) and rendered with the
 * locally bundled `assets/mermaid.min.js`.
 */
internal object Mermaid {
    val LANGUAGES = setOf("mermaid")
    const val SOURCE_MAX = 100_000
    const val MIN_HEIGHT = 80
    const val MAX_HEIGHT = 360
    const val PLACEHOLDER_HEIGHT = 140
    const val ORIGIN = "https://mermaid.nuphos.invalid"
    const val PAGE_URL = "$ORIGIN/index.html"
    const val SCRIPT_URL = "$ORIGIN/mermaid.min.js"

    val CSP = listOf(
        "default-src 'none'",
        "script-src 'self' 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data:",
        "connect-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
    ).joinToString("; ")

    fun runs(language: String?, code: String): Boolean =
        language?.trim()?.substringBefore(' ')?.lowercase() in LANGUAGES &&
            code.isNotBlank() &&
            code.length <= SOURCE_MAX

    fun clampHeight(height: Int): Int = height.coerceIn(MIN_HEIGHT, MAX_HEIGHT)

    /** Encodes [value] as a JS string literal that cannot break out of a `<script>` tag. */
    fun jsonString(value: String): String = JsonPrimitive(value).toString()
        .replace("<", "\\u003c")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")

    fun document(source: String, dark: Boolean, fullscreen: Boolean = false): String {
        val scheme = if (dark) "dark" else "light"
        val viewport = if (fullscreen) {
            "width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=4,user-scalable=yes"
        } else {
            "width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"
        }
        val bodyStyle = if (fullscreen) {
            "margin:0;padding:16px;min-height:100vh;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:transparent;"
        } else {
            "margin:0;padding:12px;overflow:hidden;background:transparent;"
        }
        val svgRule = if (fullscreen) {
            "#root{width:100%;display:flex;align-items:center;justify-content:center;}#root svg{display:block;max-width:100%;height:auto;}"
        } else {
            "#root{width:100%;display:flex;align-items:center;justify-content:center;}#root svg{display:block;max-width:100%;max-height:336px;width:auto;height:auto;}"
        }
        val literal = jsonString(source)
        val initialDark = if (dark) "true" else "false"
        return """<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="$CSP"><meta name="viewport" content="$viewport"><style>:root{color-scheme:$scheme;}html,body{$bodyStyle}$svgRule</style><script src="/mermaid.min.js"></script></head><body><div id="root"></div><script>(function(){var SOURCE=$literal;var seq=0;var render=function(isDark){if(typeof mermaid==='undefined'){NuphosMermaid.error();return;}document.documentElement.style.colorScheme=isDark?'dark':'light';try{mermaid.initialize({startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,theme:isDark?'dark':'default',fontFamily:'sans-serif'});var id='nuphos-m-'+(++seq);mermaid.render(id,SOURCE).then(function(res){var root=document.getElementById('root');root.innerHTML=res.svg;var svg=root.querySelector('svg');if(!svg){NuphosMermaid.error();return;}setTimeout(function(){var r=svg.getBoundingClientRect();NuphosMermaid.ready(Math.max(1,Math.ceil(r.height+24)));},0);}).catch(function(){NuphosMermaid.error();});}catch(e){NuphosMermaid.error();}};window.__nuphosMermaidTheme=function(isDark){render(!!isDark);};render($initialDark);})();</script></body></html>"""
    }
}

private class MermaidBridge(
    private val onReady: (Int) -> Unit,
    private val onError: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    @JavascriptInterface fun ready(height: Int) { main.post { onReady(height) } }
    @JavascriptInterface fun error() { main.post { onError() } }
}

private const val MERMAID_COPY_FEEDBACK_MS = 1_500L

@Composable
internal fun MermaidBlock(source: String, codeShade: Color, fallback: @Composable () -> Unit) {
    val context = LocalContext.current
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val copyLabel = stringResource(R.string.markdown_copy_code)
    val copiedState = stringResource(R.string.markdown_code_copied)
    val fullscreenLabel = stringResource(R.string.markdown_view_fullscreen)

    var failed by remember(source) { mutableStateOf(false) }
    var ready by remember(source) { mutableStateOf(false) }
    var height by remember(source) { mutableIntStateOf(Mermaid.PLACEHOLDER_HEIGHT) }
    var fullscreen by remember(source) { mutableStateOf(false) }
    var copyToken by remember(source) { mutableIntStateOf(0) }
    var copied by remember(source) { mutableStateOf(false) }

    LaunchedEffect(copyToken) {
        if (copyToken == 0) return@LaunchedEffect
        copied = true
        delay(MERMAID_COPY_FEEDBACK_MS)
        copied = false
    }

    if (failed) {
        fallback()
        return
    }

    Surface(
        shape = MaterialTheme.shapes.extraSmall,
        color = codeShade,
        modifier = Modifier.fillMaxWidth().testTag("mermaid-block"),
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(codeShade)
                    .padding(start = 12.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "MERMAID",
                    style = IosText.footnote.copy(fontFamily = FontFamily.Monospace),
                    color = LocalMuted.current,
                    maxLines = 1,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("MERMAID", source))
                        copyToken++
                    },
                    modifier = Modifier
                        .size(36.dp)
                        .semantics { if (copied) stateDescription = copiedState }
                        .testTag("mermaid-copy"),
                ) {
                    Icon(
                        painter = painterResource(if (copied) R.drawable.failed_turn_check else R.drawable.failed_turn_copy),
                        contentDescription = copyLabel,
                        modifier = Modifier.size(15.dp),
                        tint = if (copied) IosColor.success else LocalMuted.current,
                    )
                }
                IconButton(
                    onClick = { fullscreen = true },
                    modifier = Modifier.size(36.dp).testTag("mermaid-expand"),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.markdown_lucide_maximize_2),
                        contentDescription = fullscreenLabel,
                        modifier = Modifier.size(15.dp),
                        tint = LocalMuted.current,
                    )
                }
            }
            Box(Modifier.fillMaxWidth().height(height.dp)) {
                MermaidWebView(
                    source = source,
                    dark = dark,
                    fullscreen = false,
                    modifier = Modifier.fillMaxSize(),
                    onReady = { measured ->
                        height = Mermaid.clampHeight(measured)
                        ready = true
                    },
                    onError = { failed = true },
                )
                if (!ready) {
                    Box(Modifier.matchParentSize().background(codeShade).testTag("mermaid-loading"))
                }
                // Overlay intercepts taps for fullscreen and keeps inline WebView from capturing list scroll.
                Box(
                    Modifier
                        .matchParentSize()
                        .clickable(onClickLabel = fullscreenLabel) { fullscreen = true }
                        .testTag("mermaid-preview"),
                )
            }
        }
    }

    if (fullscreen) {
        MermaidFullscreenDialog(
            source = source,
            dark = dark,
            onDismiss = { fullscreen = false },
        )
    }
}

@Composable
private fun MermaidFullscreenDialog(source: String, dark: Boolean, onDismiss: () -> Unit) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
    ) {
        val view = LocalView.current
        DisposableEffect(view, dark) {
            (view.parent as? DialogWindowProvider)?.window?.let { window ->
                WindowCompat.getInsetsController(window, view).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            onDispose {}
        }
        val context = LocalContext.current
        val copyLabel = stringResource(R.string.markdown_copy_code)
        val copiedState = stringResource(R.string.markdown_code_copied)
        val closeLabel = stringResource(R.string.chat_image_close)
        var copyToken by remember(source) { mutableIntStateOf(0) }
        var copied by remember(source) { mutableStateOf(false) }
        var ready by remember(source) { mutableStateOf(false) }
        LaunchedEffect(copyToken) {
            if (copyToken == 0) return@LaunchedEffect
            copied = true
            delay(MERMAID_COPY_FEEDBACK_MS)
            copied = false
        }
        Column(
            Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
                .safeDrawingPadding()
                .testTag("mermaid-fullscreen-dialog"),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier.size(44.dp).testTag("mermaid-fullscreen-close"),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.dock_lucide_x),
                        contentDescription = closeLabel,
                        modifier = Modifier.size(20.dp),
                        tint = MaterialTheme.colorScheme.onBackground,
                    )
                }
                Spacer(Modifier.weight(1f))
                Text(
                    text = "MERMAID",
                    style = IosText.footnote.copy(fontFamily = FontFamily.Monospace),
                    color = LocalMuted.current,
                )
                Spacer(Modifier.weight(1f))
                IconButton(
                    onClick = {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("MERMAID", source))
                        copyToken++
                    },
                    modifier = Modifier
                        .size(44.dp)
                        .semantics { if (copied) stateDescription = copiedState }
                        .testTag("mermaid-fullscreen-copy"),
                ) {
                    Icon(
                        painter = painterResource(if (copied) R.drawable.failed_turn_check else R.drawable.failed_turn_copy),
                        contentDescription = copyLabel,
                        modifier = Modifier.size(18.dp),
                        tint = if (copied) IosColor.success else MaterialTheme.colorScheme.onBackground,
                    )
                }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                MermaidWebView(
                    source = source,
                    dark = dark,
                    fullscreen = true,
                    modifier = Modifier.fillMaxSize(),
                    onReady = { ready = true },
                    onError = onDismiss,
                )
                if (!ready) {
                    Box(Modifier.matchParentSize().testTag("mermaid-fullscreen-loading"))
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun MermaidWebView(
    source: String,
    dark: Boolean,
    fullscreen: Boolean,
    modifier: Modifier,
    onReady: (Int) -> Unit,
    onError: () -> Unit,
) {
    val latestReady by rememberUpdatedState(onReady)
    val latestError by rememberUpdatedState(onError)
    val html = remember(source, fullscreen) { Mermaid.document(source, dark = dark, fullscreen = fullscreen) }

    key(source, fullscreen) {
        AndroidView(
            modifier = modifier,
            factory = { context ->
                WebView(context).apply {
                    settings.javaScriptEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.domStorageEnabled = false
                    settings.javaScriptCanOpenWindowsAutomatically = false
                    settings.setSupportMultipleWindows(false)
                    settings.setSupportZoom(fullscreen)
                    settings.builtInZoomControls = fullscreen
                    settings.displayZoomControls = false
                    settings.useWideViewPort = fullscreen
                    settings.loadWithOverviewMode = fullscreen
                    isVerticalScrollBarEnabled = false
                    isHorizontalScrollBarEnabled = false
                    setBackgroundColor(android.graphics.Color.TRANSPARENT)
                    addJavascriptInterface(
                        MermaidBridge(onReady = { latestReady(it) }, onError = { latestError() }),
                        "NuphosMermaid",
                    )
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

                        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                            val url = request.url.toString()
                            if (url == Mermaid.PAGE_URL) {
                                return WebResourceResponse(
                                    "text/html",
                                    "utf-8",
                                    200,
                                    "OK",
                                    mapOf("Content-Security-Policy" to Mermaid.CSP),
                                    ByteArrayInputStream(html.toByteArray(Charsets.UTF_8)),
                                )
                            }
                            if (url == Mermaid.SCRIPT_URL) {
                                return WebResourceResponse(
                                    "application/javascript",
                                    "utf-8",
                                    200,
                                    "OK",
                                    emptyMap(),
                                    context.assets.open("mermaid.min.js"),
                                )
                            }
                            return WebResourceResponse(
                                "text/plain",
                                "utf-8",
                                403,
                                "Blocked",
                                emptyMap(),
                                ByteArrayInputStream(ByteArray(0)),
                            )
                        }

                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                            if (request.isForMainFrame) latestError()
                        }

                        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                            latestError()
                            return true
                        }
                    }
                    tag = dark
                    loadUrl(Mermaid.PAGE_URL)
                }
            },
            update = { view ->
                if (view.tag != dark) {
                    view.tag = dark
                    view.evaluateJavascript(
                        "window.__nuphosMermaidTheme&&window.__nuphosMermaidTheme(${if (dark) "true" else "false"})",
                        null,
                    )
                }
            },
            onRelease = { it.destroy() },
        )
    }
}
