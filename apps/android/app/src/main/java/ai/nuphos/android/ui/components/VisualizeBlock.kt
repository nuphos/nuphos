package ai.nuphos.android.ui.components

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Where a visualization's `sendPrompt` / `insertPrompt` go: the composer, never straight to the agent. */
val LocalVisualizePrompt = compositionLocalOf<((String) -> Unit)?> { null }

/** Whether the reply being drawn is still streaming, so an unfinished block stays a code view. */
internal val LocalMarkdownStreaming = compositionLocalOf { false }

/**
 * The same rules as Desktop's inline visualization (`visualizeSandbox.ts`): a page that may run
 * scripts and load libraries from a few CDNs but has no other network, whose height follows its
 * content between [MIN_HEIGHT] and [MAX_HEIGHT], and that reaches the app only through its bridge.
 */
internal object Visualize {
    val LANGUAGES = setOf("nuphos-visualize", "visualize")
    const val HTML_MAX = 300_000
    const val PROMPT_MAX = 4000
    const val LINK_MAX = 2048
    const val MIN_HEIGHT = 48
    const val MAX_HEIGHT = 900

    private val CDNS = "https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com"
    private val CSP = listOf(
        "default-src 'none'",
        "script-src 'unsafe-inline' 'unsafe-eval' $CDNS",
        "style-src 'unsafe-inline' $CDNS",
        "font-src data: $CDNS",
        "img-src data: blob:",
        "media-src data: blob:",
        "connect-src 'none'",
        "worker-src blob:",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
    ).joinToString("; ")

    private val LINK = Regex("^(?:https?://|mailto:)", RegexOption.IGNORE_CASE)
    private val CSS_NAME = Regex("^--[\\w-]+$")

    /** Whether a code fence is run as a page: its language, and a document the renderer will take. */
    fun runs(language: String?, code: String): Boolean =
        language?.trim()?.substringBefore(' ')?.lowercase() in LANGUAGES && code.isNotBlank() && code.length <= HTML_MAX

    fun clampHeight(height: Int) = height.coerceIn(MIN_HEIGHT, MAX_HEIGHT)

    /** A prompt the page may put in the composer: trimmed, 1 to [PROMPT_MAX] characters. */
    fun acceptPrompt(text: String?): String? = text?.trim()?.takeIf { it.isNotEmpty() && it.length <= PROMPT_MAX }

    /** A link the page may hand the app to open. */
    fun acceptLink(url: String?): String? = url?.takeIf { it.length <= LINK_MAX && LINK.containsMatchIn(it) }

    internal fun cssVars(vars: Map<String, String>) = vars
        .filter { (name, value) -> CSS_NAME.matches(name) && value.none { it in ";{}<>" } }
        .entries.joinToString(";") { (name, value) -> "$name:$value" }

    // :where() keeps these at zero specificity, so the page's own rules win.
    private fun themeStyle(dark: Boolean, vars: Map<String, String>) =
        "<style>:root{color-scheme:${if (dark) "dark" else "light"};overflow-y:hidden;${cssVars(vars)}}" +
            ":where(body){margin:0;padding:4px 2px;background:transparent;color:var(--nuphos-text);font:14px/1.55 var(--nuphos-font)}" +
            ":where(button,input,select,textarea){font:inherit;color:inherit}" +
            ":where(.nx-card){background:var(--nuphos-surface);border:1px solid var(--nuphos-border);border-radius:var(--nuphos-radius);padding:12px 14px}" +
            ":where(.nx-btn){cursor:pointer;border:1px solid var(--nuphos-border);background:var(--nuphos-surface);border-radius:8px;padding:5px 10px}" +
            ":where(.nx-btn.primary){background:var(--nuphos-accent);color:var(--nuphos-accent-text);border-color:transparent}" +
            ":where(.nx-muted){color:var(--nuphos-text-secondary)}</style>"

    /**
     * Keeps a page from reaching WebRTC through a frame of its own (same script as Desktop's `SANDBOX_HARDENING`).
     *
     * Every frame a page makes (`about:blank`, `srcdoc`, `javascript:`) gets its own WebRTC constructors, and a
     * content policy does not cover WebRTC, so deleting them from the page alone is not enough. These pages have
     * no use for child frames, so they are removed as they are added; the ways to add markup the observer could
     * miss (`document.write`, `setHTMLUnsafe`) are gone. The script keeps its own copy of every built-in it calls,
     * so a page that rewrites the prototypes afterwards cannot turn it off. It must run before any other script.
     */
    internal val SANDBOX_HARDENING = """(function(){
['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'].forEach(function(k){try{delete window[k];window[k]=undefined}catch(e){}});
var uncurry=Function.prototype.bind.bind(Function.prototype.call),gop=Object.getOwnPropertyDescriptor,Watch=MutationObserver;
function get(proto,name){return uncurry(gop(proto,name).get)}
function fn(proto,name){return uncurry(proto[name])}
var added=get(MutationRecord.prototype,'addedNodes'),nodeType=get(Node.prototype,'nodeType'),tag=get(Element.prototype,'tagName'),
count=get(NodeList.prototype,'length'),remove=fn(Element.prototype,'remove'),find=fn(Element.prototype,'querySelectorAll'),
observe=fn(Watch.prototype,'observe'),attach=fn(Element.prototype,'attachShadow');
var FRAMES='iframe,frame,object,embed,fencedframe',deep={childList:true,subtree:true};
function strip(node){
if(nodeType(node)!==1)return;var t=tag(node);
if(t==='IFRAME'||t==='FRAME'||t==='OBJECT'||t==='EMBED'||t==='FENCEDFRAME'){remove(node);return}
var found=find(node,FRAMES);for(var i=0,n=count(found);i<n;i++)remove(found[i])}
var watch=new Watch(function(records){for(var i=0;i<records.length;i++){var nodes=added(records[i]);for(var j=0,n=count(nodes);j<n;j++)strip(nodes[j])}});
observe(watch,document,deep);
Element.prototype.attachShadow=function(init){var root=attach(this,init);observe(watch,root,deep);return root};
delete Element.prototype.setHTMLUnsafe;delete ShadowRoot.prototype.setHTMLUnsafe;delete Document.parseHTMLUnsafe;
Document.prototype.write=Document.prototype.writeln=function(){};
})();"""

    // ES5, like the Desktop bridge. NuphosBridge is the native side: height, prompt and open.
    private val BRIDGE = """(function(){
var max=$PROMPT_MAX,listeners=[];
function prompt(type,text){
if(typeof text!=='string')return false;text=text.trim();
if(!text||text.length>max){console.warn('nuphos.'+type+'Prompt: text must be 1-'+max+' characters');return false}
var ua=navigator.userActivation;if(ua&&!ua.isActive){console.warn('nuphos.'+type+'Prompt only works from a click');return false}
NuphosBridge.prompt(text);return true}
var api={theme:'__THEME__',
sendPrompt:function(t){return prompt('send',t)},
insertPrompt:function(t){return prompt('insert',t)},
onThemeChange:function(cb){if(typeof cb==='function')listeners.push(cb)}};
window.nuphos=api;
window.openai={sendFollowUpMessage:function(a){return api.sendPrompt(a&&a.prompt)}};
document.addEventListener('click',function(e){
var t=e.target&&e.target.closest?e.target:null;if(!t)return;
var el=t.closest('[data-nuphos-send],[data-nuphos-insert]');
if(el){e.preventDefault();var s=el.getAttribute('data-nuphos-send');
if(s!==null)api.sendPrompt(s);else api.insertPrompt(el.getAttribute('data-nuphos-insert'));return}
var a=t.closest('a[href]');if(!a)return;e.preventDefault();var h=a.getAttribute('href')||'';
if(h.charAt(0)==='#'){var to=document.getElementById(h.slice(1));if(to)to.scrollIntoView();return}
var ua2=navigator.userActivation;
if(/^(https?:|mailto:)/i.test(a.href)&&a.href.length<=$LINK_MAX&&(!ua2||ua2.isActive))NuphosBridge.open(a.href)});
window.__nuphosTheme=function(d){
if(!d||!d.vars)return;var root=document.documentElement;root.setAttribute('data-theme',d.theme);root.style.colorScheme=d.theme;
for(var k in d.vars)if(/^--[\w-]+${'$'}/.test(k))root.style.setProperty(k,String(d.vars[k]));
api.theme=d.theme;for(var i=0;i<listeners.length;i++){try{listeners[i](d.theme)}catch(err){}}};
var last=-1,root=document.documentElement;
function bodyBottom(){var b=document.body;if(!b)return 0;
return b.getBoundingClientRect().top+window.scrollY+b.scrollHeight+(parseFloat(getComputedStyle(b).marginBottom)||0)}
function size(){var h=Math.ceil(Math.max(root.getBoundingClientRect().height,bodyBottom()));
root.style.overflowY=h>$MAX_HEIGHT?'auto':'hidden';
if(h!==last){last=h;NuphosBridge.height(h)}}
try{var ro=new ResizeObserver(size);ro.observe(root);if(document.body)ro.observe(document.body)}catch(e){}
window.addEventListener('load',size);
root.setAttribute('data-theme',api.theme);
})();"""

    /**
     * The page's document: our head (CSP, theme, bridge) always comes first, then the page. The parser
     * merges a page's own doctype, html and head tags, so nothing the page writes can precede the CSP.
     */
    fun document(html: String, dark: Boolean, vars: Map<String, String>): String =
        "<!doctype html><html><head>" +
            "<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">" +
            "<meta http-equiv=\"Content-Security-Policy\" content=\"$CSP\">" +
            "<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
            themeStyle(dark, vars) + "<script>$SANDBOX_HARDENING</script><script>${BRIDGE.replace("__THEME__", if (dark) "dark" else "light")}</script></head>" +
            stripResourceHints(html)

    internal val VIEWPORT = Regex("<meta[^>]*name\\s*=\\s*[\"']?viewport", RegexOption.IGNORE_CASE)
    private val LINK_TAG = Regex("<link\\b(?:\"[^\"]*\"|'[^']*'|[^>\"'])*>", RegexOption.IGNORE_CASE)
    private val HINT = Regex("(?<![\\w-])rel\\s*=\\s*(?:\"[^\"]*|'[^']*|[^\\s\"'>]*)(?<![\\w-])(?:dns-prefetch|preconnect|prefetch|prerender|preload|modulepreload)(?![\\w-])", RegexOption.IGNORE_CASE)

    /**
     * A content policy does not cover `<link rel="preconnect">` and its kin, which tell a remote host the
     * page was opened, so those `<link>` tags are removed. Best effort: a script can still add one at runtime.
     */
    fun stripResourceHints(html: String): String {
        val page = stripShadowRoots(html)
        return if (!page.contains("link", ignoreCase = true)) page else LINK_TAG.replace(page) { if (HINT.containsMatchIn(it.value)) "" else it.value }
    }

    private val SHADOW_ATTR = Regex("(?<![\\w-])shadowroot", RegexOption.IGNORE_CASE)

    /**
     * The parser makes a `<template shadowrootmode>` into a shadow root before any script runs, so the frame guard
     * never sees an `<iframe>` inside one. The attribute is renamed everywhere on the page rather than only inside
     * `<template>` tags, because a tag regex can be thrown off by odd quoting while the parser still reads the tag.
     */
    fun stripShadowRoots(html: String): String =
        if (!html.contains("shadowroot", ignoreCase = true)) html
        else SHADOW_ATTR.replace(html, "data-removed-shadowroot")

    private val META_TAG = Regex("<meta\\b(?:\"[^\"]*\"|'[^']*'|[^>\"'])*>", RegexOption.IGNORE_CASE)
    private val CONTENT = Regex("(?<![\\w-])content\\s*=\\s*[\"']?", RegexOption.IGNORE_CASE)
    private val SHRUNK = Regex("(?<![\\w-])width\\s*=\\s*\\d|-scale\\s*=\\s*0?\\.\\d", RegexOption.IGNORE_CASE)

    /**
     * A later viewport tag replaces ours whole, so a page that brings its own gets `minimum-scale=1` inside it. It goes
     * first because the last value wins: a scale the page names itself still counts.
     * A page drawn for a fixed width, or that opens zoomed out, is left alone.
     */
    internal fun holdPageScale(page: String): String = META_TAG.replace(page) { tag ->
        val own = tag.value
        val at = if (!VIEWPORT.containsMatchIn(own) || SHRUNK.containsMatchIn(own)) null else CONTENT.find(own)
        if (at == null) own else own.replaceRange(at.range.last + 1, at.range.last + 1, "minimum-scale=1,")
    }

    /**
     * An HTML artifact's document: the same content policy as an inline page, ahead of anything the page writes.
     * Its scale is held as a Board's is, so a sticky header stays on screen when the page is wider than the phone.
     */
    fun artifactDocument(html: String): String =
        "<!doctype html><html><head>" +
            "<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">" +
            "<meta http-equiv=\"Content-Security-Policy\" content=\"$CSP\">" +
            "<meta charset=\"utf-8\">" +
            "<script>$SANDBOX_HARDENING</script>" +
            (if (VIEWPORT.containsMatchIn(html)) "" else "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,minimum-scale=1\">") +
            "</head>" + holdPageScale(stripResourceHints(html))

    /** What the running page is told when the app's theme changes. */
    fun themeMessage(dark: Boolean, vars: Map<String, String>): String = buildJsonObject {
        put("theme", if (dark) "dark" else "light")
        put("vars", buildJsonObject { vars.forEach { (name, value) -> put(name, value) } })
    }.toString()

    private val SERIES = mapOf(
        false to listOf("#2563eb", "#ea580c", "#059669", "#9333ea", "#dc2626", "#0891b2"),
        true to listOf("#60a5fa", "#fb923c", "#34d399", "#c084fc", "#f87171", "#22d3ee"),
    )

    private fun hex(color: Color) = "#%06x".format(color.toArgb() and 0xFFFFFF)

    /** The app's colors as the variables Desktop gives a page, from the Material scheme. */
    fun vars(scheme: ColorScheme, dark: Boolean): Map<String, String> = buildMap {
        put("--nuphos-font", "-apple-system, BlinkMacSystemFont, Roboto, system-ui, sans-serif")
        put("--nuphos-mono", "ui-monospace, 'SF Mono', Menlo, Consolas, monospace")
        put("--nuphos-radius", "10px")
        SERIES.getValue(dark).forEachIndexed { i, color -> put("--nuphos-series-${i + 1}", color) }
        put("--nuphos-text", hex(scheme.onSurface))
        put("--nuphos-text-secondary", hex(scheme.onSurfaceVariant))
        put("--nuphos-text-tertiary", hex(scheme.outline))
        put("--nuphos-surface", hex(scheme.surfaceContainerLow))
        put("--nuphos-subtle", hex(scheme.surfaceVariant))
        put("--nuphos-accent", hex(scheme.primary))
        put("--nuphos-accent-text", hex(scheme.onPrimary))
        put("--nuphos-success", if (dark) "#34d399" else "#059669")
        put("--nuphos-error", hex(scheme.error))
        put("--nuphos-border", hex(scheme.outlineVariant))
        put("--nuphos-bg", hex(scheme.surface))
    }
}

/** The page's side of the bridge. The page calls it on a WebView thread, so each call hops to the main one. */
private class VisualizeBridge(
    private val onHeight: (Int) -> Unit,
    private val onPrompt: (String) -> Unit,
    private val onOpen: (String) -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    @JavascriptInterface fun height(height: Int) { main.post { onHeight(height) } }
    @JavascriptInterface fun prompt(text: String?) { main.post { onPrompt(text.orEmpty()) } }
    @JavascriptInterface fun open(url: String?) { main.post { onOpen(url.orEmpty()) } }
}

/** A press that stayed put and let go quickly: not a scroll, a drag or a long press. */
internal fun isTap(dx: Float, dy: Float, ms: Long, slop: Float) = dx * dx + dy * dy <= slop * slop && ms <= 500

/**
 * What a page may do on its own: a prompt or a link only counts just after a real tap, one action per tap,
 * and at most one per [gap] ms. A page cannot fill the composer or open the browser by itself.
 */
internal class TapGate(private val now: () -> Long, private val window: Long = 1500, private val gap: Long = 800) {
    private var tappedAt: Long? = null
    private var actedAt: Long? = null

    fun tap() { tappedAt = now() }

    /** Whether the page may act now. The tap is used up either way. */
    fun take(): Boolean {
        val t = now()
        val tapped = tappedAt?.let { t - it <= window } == true
        tappedAt = null
        val rested = actedAt?.let { t - it >= gap } != false
        return (tapped && rested).also { if (it) actedAt = t }
    }
}

/**
 * A `nuphos-visualize` reply block drawn as its page. [fallback] is the code view, shown when the page
 * cannot load or its renderer dies.
 */
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
internal fun VisualizeBlock(html: String, fallback: @Composable () -> Unit) {
    val dark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val vars = Visualize.vars(MaterialTheme.colorScheme, dark)
    val prompt by rememberUpdatedState(LocalVisualizePrompt.current)
    val openLink by rememberUpdatedState(LocalUriHandler.current)
    var failed by remember(html) { mutableStateOf(false) }
    var height by remember(html) { mutableIntStateOf(160) }
    if (failed) {
        fallback()
        return
    }
    key(html) {
        AndroidView(
            modifier = Modifier.fillMaxWidth().height(height.dp).testTag("visualize-block"),
            factory = { context ->
                val gate = TapGate(android.os.SystemClock::uptimeMillis)
                WebView(context).apply {
                    settings.javaScriptEnabled = true
                    settings.allowFileAccess = false
                    settings.allowContentAccess = false
                    settings.domStorageEnabled = false
                    settings.javaScriptCanOpenWindowsAutomatically = false
                    settings.setSupportMultipleWindows(false)
                    setBackgroundColor(android.graphics.Color.TRANSPARENT)
                    val slop = ViewConfiguration.get(context).scaledTouchSlop.toFloat()
                    var downX = 0f
                    var downY = 0f
                    var downAt = 0L
                    setOnTouchListener { _, event ->
                        when (event.actionMasked) {
                            MotionEvent.ACTION_DOWN -> { downX = event.x; downY = event.y; downAt = event.eventTime }
                            MotionEvent.ACTION_UP ->
                                if (isTap(event.x - downX, event.y - downY, event.eventTime - downAt, slop)) gate.tap()
                        }
                        false
                    }
                    addJavascriptInterface(VisualizeBridge(
                        onHeight = { height = Visualize.clampHeight(it) },
                        onPrompt = { text -> Visualize.acceptPrompt(text)?.let { if (gate.take()) prompt?.invoke(it) } },
                        onOpen = { url -> Visualize.acceptLink(url)?.let { if (gate.take()) runCatching { openLink.openUri(it) } } },
                    ), "NuphosBridge")
                    webViewClient = object : WebViewClient() {
                        // The page's own links go through the bridge; nothing replaces the document.
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                            if (request.isForMainFrame) failed = true
                        }
                        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                            failed = true
                            return true
                        }
                    }
                    tag = Visualize.themeMessage(dark, vars)
                    loadDataWithBaseURL(null, Visualize.document(html, dark, vars), "text/html", "utf-8", null)
                }
            },
            update = { view ->
                // Repaint the running page in the new theme instead of reloading it.
                val theme = Visualize.themeMessage(dark, vars)
                if (view.tag != theme) {
                    view.tag = theme
                    view.evaluateJavascript("window.__nuphosTheme&&window.__nuphosTheme($theme)", null)
                }
            },
            onRelease = { it.destroy() },
        )
    }
}
