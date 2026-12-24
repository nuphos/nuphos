package ai.nuphos.android.session

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.model.TeamBoardItem
import ai.nuphos.android.ui.components.Mermaid
import ai.nuphos.android.ui.components.Visualize

/**
 * The document an untrusted Board page runs in and the messages it trades with the app through
 * `window.nuphos.board`, the contract every client gives a Board.
 */
internal object TeamBoardSandbox {
    /** A name no resolver can answer. The WebView is handed the document; nothing is fetched. */
    const val PAGE_URL = "https://board.nuphos.invalid/"

    /** The object Android puts in the page for the bridge script to post through. */
    const val PORT = "nuphosBoardPort"
    const val WRITES_PER_MINUTE = 60

    val CSP = listOf(
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "connect-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
    ).joinToString("; ")

    /**
     * Sent as headers, where `sandbox` counts: an origin of its own, with scripts and nothing else. The empty
     * `Connection-Allowlist` names no address the page may connect to, for WebViews that know the header.
     */
    val RESPONSE_HEADERS = mapOf(
        "Content-Security-Policy" to "$CSP; sandbox allow-scripts",
        "X-DNS-Prefetch-Control" to "off",
        "Referrer-Policy" to "no-referrer",
        "Cache-Control" to "no-store",
        "Connection-Allowlist" to "()",
    )

    enum class Op(val wire: String) { List("list"), Get("get"), Create("create"), Update("update"), Remove("remove") }

    data class Request(val id: Long, val op: Op, val args: List<JsonValue>)

    /** Our head always comes first, so nothing [html] writes can precede the policy or the bridge. */
    fun document(html: String, boardId: String, nonce: String, dark: Boolean, vars: Map<String, String>): String =
        "<!doctype html><html><head>" +
            "<meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">" +
            "<meta http-equiv=\"Content-Security-Policy\" content=\"$CSP\">" +
            "<meta charset=\"utf-8\">" +
            (if (Visualize.VIEWPORT.containsMatchIn(html)) "" else VIEWPORT) +
            themeStyle(dark, vars) +
            "<script>${bridge(boardId, nonce, themeName(dark))}</script></head>" +
            holdPageScale(Visualize.stripResourceHints(html))

    /** A call from the page, or null when it is not one this load's bridge could have made. */
    fun parseRequest(raw: String?, nonce: String): Request? {
        val message = raw?.let(JsonValue::parse) ?: return null
        if (message["nonce"]?.stringValue != nonce) return null
        val op = message["op"]?.stringValue?.let { wire -> Op.entries.firstOrNull { it.wire == wire } } ?: return null
        val id = message["id"]?.numberValue?.takeIf { it >= 1 && it <= MAX_ID && it == it.toLong().toDouble() } ?: return null
        return Request(id.toLong(), op, message["args"]?.arrayValue.orEmpty())
    }

    /** The script that hands [payload] to the running page. */
    fun dispatchScript(nonce: String, payload: JsonValue): String {
        val json = payload.compact.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
        return "window.__nuphosBoardReceive&&window.__nuphosBoardReceive(${Mermaid.jsonString(nonce)},$json);"
    }

    fun result(id: Long, value: JsonValue): JsonValue = JsonValue.obj(
        "type" to JsonValue.Str("result"), "id" to JsonValue.Number(id.toDouble()), "ok" to JsonValue.Bool(true), "value" to value)

    fun failure(id: Long, code: String, message: String): JsonValue = JsonValue.obj(
        "type" to JsonValue.Str("result"), "id" to JsonValue.Number(id.toDouble()), "ok" to JsonValue.Bool(false),
        "error" to JsonValue.obj("code" to JsonValue.Str(code), "message" to JsonValue.Str(message)))

    fun theme(dark: Boolean, vars: Map<String, String>): JsonValue = JsonValue.obj(
        "type" to JsonValue.Str("theme"), "theme" to JsonValue.Str(themeName(dark)),
        "vars" to JsonValue.Obj(vars.mapValues { JsonValue.Str(it.value) }))

    fun change(items: List<TeamBoardItem>): JsonValue = JsonValue.obj(
        "type" to JsonValue.Str("change"), "items" to JsonValue.Arr(items.map { it.json }))

    /** 2^53 - 1, the largest whole number the page's own counter can hold. */
    private const val MAX_ID = 9_007_199_254_740_991.0

    // Without minimum-scale=1, WebView widens its layout viewport to fit a page wider than the screen, and a sticky
    // header then sticks to that taller viewport and scrolls away. The page can still be dragged sideways.
    private const val VIEWPORT = "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,minimum-scale=1,viewport-fit=cover\">"

    private val META_TAG = Regex("<meta\\b(?:\"[^\"]*\"|'[^']*'|[^>\"'])*>", RegexOption.IGNORE_CASE)
    private val CONTENT = Regex("(?<![\\w-])content\\s*=\\s*[\"']?", RegexOption.IGNORE_CASE)
    private val SHRUNK = Regex("(?<![\\w-])width\\s*=\\s*\\d|-scale\\s*=\\s*0?\\.\\d", RegexOption.IGNORE_CASE)

    /**
     * A later viewport tag replaces ours whole, so a page that brings its own gets `minimum-scale=1` inside it. It goes
     * first because the last value wins: a scale the page names itself still counts.
     * A page drawn for a fixed width, or that opens zoomed out, is left alone.
     */
    private fun holdPageScale(page: String): String = META_TAG.replace(page) { tag ->
        val own = tag.value
        val at = if (!Visualize.VIEWPORT.containsMatchIn(own) || SHRUNK.containsMatchIn(own)) null else CONTENT.find(own)
        if (at == null) own else own.replaceRange(at.range.last + 1, at.range.last + 1, "minimum-scale=1,")
    }

    private fun themeName(dark: Boolean) = if (dark) "dark" else "light"

    // :where() keeps these at zero specificity, so the page's own rules win.
    private fun themeStyle(dark: Boolean, vars: Map<String, String>) =
        "<style>:root{color-scheme:${themeName(dark)};${Visualize.cssVars(vars)}}" +
            ":where(html){-webkit-text-size-adjust:100%;text-size-adjust:100%}" +
            ":where(body){margin:0;background:transparent;color:var(--nuphos-text);font:15px/1.5 var(--nuphos-font)}" +
            ":where(img,video,canvas){max-width:100%;height:auto}" +
            ":where(svg,iframe,embed,object,table){max-width:100%}" +
            ":where(pre){overflow-x:auto}</style>"

    // ES5, with the same `window.nuphos.board` as every other client.
    private fun bridge(boardId: String, nonce: String, theme: String) = """(function(){
window.open=function(){return null};
var port=window.$PORT,nonce=${Mermaid.jsonString(nonce)},seq=0,pending={},listeners=[];
var board={id:${Mermaid.jsonString(boardId)},theme:${Mermaid.jsonString(theme)}};
document.documentElement.dataset.theme=board.theme;
document.documentElement.style.colorScheme=board.theme;
function notify(type,value){for(var i=0;i<listeners.length;i++){if(listeners[i].type!==type)continue;try{listeners[i].cb(value)}catch(e){setTimeout(function(){throw e})}}}
function on(type,cb){if(typeof cb!=='function')return function(){};var l={type:type,cb:cb};listeners.push(l);return function(){var i=listeners.indexOf(l);if(i>=0)listeners.splice(i,1)}}
function call(op,args){return new Promise(function(resolve,reject){var id=++seq;pending[id]={resolve:resolve,reject:reject};
try{port.postMessage(JSON.stringify({nonce:nonce,id:id,op:op,args:args}))}
catch(e){delete pending[id];var err=new Error('Bridge unavailable');err.code='bridge_unavailable';reject(err)}})}
window.__nuphosBoardReceive=function(n,d){if(n!==nonce||!d)return;
if(d.type==='result'){var p=pending[d.id];if(!p)return;delete pending[d.id];
if(d.ok)p.resolve(d.value);else{var err=new Error(d.error&&d.error.message||'error');err.code=d.error&&d.error.code||'error';p.reject(err)}}
else if(d.type==='change'){notify('change',d.items)}
else if(d.type==='theme'){board.theme=d.theme;var root=document.documentElement;root.dataset.theme=d.theme;root.style.colorScheme=d.theme;
if(d.vars){for(var k in d.vars){if(/^--[\w-]+${'$'}/.test(k))root.style.setProperty(k,String(d.vars[k]))}}
notify('theme',d.theme)}};
board.items={
list:function(){return call('list',[])},
get:function(id){return call('get',[id])},
create:function(data){return call('create',[data])},
update:function(id,version,data){return call('update',[id,version,data])},
remove:function(id,version){return call('remove',[id,version])}};
board.onChange=function(cb){return on('change',cb)};
board.onTheme=function(cb){return on('theme',cb)};
window.nuphos=window.nuphos||{};window.nuphos.board=board;
})();"""
}
