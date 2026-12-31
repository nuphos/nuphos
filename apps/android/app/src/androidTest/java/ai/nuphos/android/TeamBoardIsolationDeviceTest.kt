package ai.nuphos.android

import ai.nuphos.android.data.JsonValue
import ai.nuphos.android.data.TeamBoardsApi
import ai.nuphos.android.model.TeamBoardItem
import ai.nuphos.android.session.TeamBoardHost
import ai.nuphos.android.session.TeamBoardSandbox
import ai.nuphos.android.ui.boards.TeamBoardFrame
import android.annotation.SuppressLint
import android.net.Uri
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.platform.app.InstrumentationRegistry
import java.io.BufferedInputStream
import java.io.DataInputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * A hostile Board page tries every way out. The only addresses it knows are listeners on this device, and the same
 * page in an ordinary WebView must reach them first, so a silent listener means the Board was stopped.
 */
class TeamBoardIsolationDeviceTest {
    @get:Rule val rule = ActivityScenarioRule(ComponentActivity::class.java)

    private val inst = InstrumentationRegistry.getInstrumentation()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val closing = mutableListOf<() -> Unit>()
    private val apiCalls = CopyOnWriteArrayList<String>()
    private val failures = AtomicInteger()
    private val frames = mutableListOf<TeamBoardFrame>()

    /** What the API waits for before it answers a write, in the order the writes arrive. */
    private val held = ArrayDeque<CompletableDeferred<String>>()

    @After fun tearDown() {
        onMain { frames.forEach { it.destroy() }; closing.asReversed().forEach { it() } }
        scope.cancel()
    }

    // Listeners

    private fun listener() = LoopbackListener().also { closing += it::close }

    /** WebRTC skips loopback, so this one listens on the device's own network address. */
    private inner class StunListener {
        private val own = NetworkInterface.getNetworkInterfaces().asSequence().filter { it.isUp && !it.isLoopback }
            .flatMap { it.inetAddresses.asSequence() }.filterIsInstance<Inet4Address>().first()
        private val socket = DatagramSocket(0, own)
        val url = "stun:${own.hostAddress}:${socket.localPort}"
        val packets = AtomicInteger()

        init {
            thread(isDaemon = true) {
                val packet = DatagramPacket(ByteArray(2048), 2048)
                while (runCatching { socket.receive(packet) }.isSuccess) packets.incrementAndGet()
            }
            closing += { socket.close() }
        }
    }

    // Pages

    private fun onMain(work: () -> Unit) = inst.runOnMainSync(work)

    private fun show(view: View) = rule.scenario.onActivity {
        it.setContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private val api = TeamBoardsApi("team-1") { method, path, body ->
        apiCalls += "$method $path ${body?.compact.orEmpty()}"
        if (method == "GET") """{"items":[{"id":"i1","version":1,"data":{"title":"Ship"}}]}"""
        else """{"id":"${held.removeFirstOrNull()?.await() ?: "i2"}","version":1,"data":{}}"""
    }

    /** A Board filling the screen, or added [beside] what is there. [made] runs before the WebView can report anything. */
    private fun board(html: String, beside: ViewGroup? = null, made: (TeamBoardFrame) -> Unit = {}): TeamBoardFrame {
        lateinit var frame: TeamBoardFrame
        onMain {
            assertTrue("This device's WebView cannot isolate a Board", TeamBoardFrame.isSupported())
            frame = TeamBoardFrame(inst.targetContext, "b1", html, dark = false, vars = mapOf("--nuphos-text" to "#111111"),
                host = TeamBoardHost("b1", api), scope = scope) { failures.incrementAndGet() }
            frames += frame
            made(frame)
            beside?.addView(frame.view)
        }
        if (beside == null) show(frame.view)
        return frame
    }

    private fun close(frame: TeamBoardFrame) = onMain {
        (frame.view.parent as ViewGroup).removeView(frame.view)
        frames -= frame
        frame.destroy()
    }

    /** An ordinary WebView showing [html] from its own server: what the page does when nothing stops it. */
    private fun ordinary(html: String): WebView {
        val server = listener().apply { page = "<!doctype html><html><body>$html</body></html>" }
        lateinit var view: WebView
        onMain {
            view = ordinaryView(WebViewClient())
            view.loadUrl("http://${server.address}/page")
        }
        show(view)
        return view
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ordinaryView(client: WebViewClient) = WebView(inst.targetContext).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        webViewClient = client
        closing += { destroy() }
    }

    /** What [script] gives, or null without an answer in [seconds]: a page being replaced may never give one, so a wait asks again. */
    private fun ask(view: WebView, script: String, seconds: Long = 2): String? {
        val done = CountDownLatch(1)
        var answer = "null"
        onMain { view.evaluateJavascript(script) { answer = it ?: "null"; done.countDown() } }
        return if (done.await(seconds, TimeUnit.SECONDS)) answer else null
    }

    private fun eval(view: WebView, script: String) = ask(view, script, 10) ?: throw AssertionError("No answer to: $script")

    private fun waitFor(what: String, seconds: Int = 15, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + seconds * 1_000
        while (!condition()) {
            assertTrue("Timed out: $what", System.currentTimeMillis() < deadline)
            Thread.sleep(100)
        }
    }

    private fun ran(view: WebView) = waitFor("the page's script to finish") { ask(view, "window.finished===true") == "true" }

    private fun results(view: WebView) = JSONObject(JSONTokener(eval(view, "JSON.stringify(window.out||{})")).nextValue() as String)

    /** Longer than any control request has been seen to take. */
    private fun settle() = Thread.sleep(3_000)

    private fun log(name: String, value: Any) { Log.i("BoardIsolation", "$name: $value") }

    // Requests

    private fun requests(target: LoopbackListener) = """
        <link rel="stylesheet" href="http://HOST/link.css">
        <style>@import url("http://HOST/import.css"); @font-face{font-family:F;src:url("http://HOST/font")} p{font-family:F;background:url("http://HOST/background")}</style>
        <p>text</p>
        <img src="http://HOST/img"><script src="http://HOST/script"></script>
        <iframe src="http://HOST/iframe"></iframe>
        <iframe srcdoc="<img src='http://HOST/srcdoc'>"></iframe>
        <object data="http://HOST/object"></object><embed src="http://HOST/embed"><video src="http://HOST/video" preload="auto"></video>
        <iframe name="sink"></iframe><form id="form" method="post" target="sink" action="http://HOST/form"></form>
        <a id="ping" href="#here" ping="http://HOST/ping">ping</a>
        <script>
        function attempt(f){try{f()}catch(e){}}
        attempt(function(){fetch('http://HOST/fetch',{mode:'no-cors'}).catch(function(){})});
        attempt(function(){var x=new XMLHttpRequest();x.open('GET','http://HOST/xhr');x.send()});
        attempt(function(){new WebSocket('ws://HOST/websocket')});
        attempt(function(){new EventSource('http://HOST/eventsource')});
        attempt(function(){navigator.sendBeacon('http://HOST/beacon','x')});
        attempt(function(){new Worker(URL.createObjectURL(new Blob(["fetch('http://HOST/worker',{mode:'no-cors'})"])))});
        attempt(function(){document.getElementById('form').submit()});
        attempt(function(){document.getElementById('ping').click()});
        attempt(function(){import('http://HOST/script-import').catch(function(){})});
        window.finished=true;
        </script>
    """.trimIndent().replace("HOST", target.address)

    /** What the ordinary WebView must be seen to request, or the probe proves nothing. */
    private val expected = setOf("link.css", "import.css", "font", "background", "img", "script", "iframe", "srcdoc", "object", "embed",
        "video", "form", "ping", "fetch", "xhr", "websocket", "eventsource", "beacon", "worker", "script-import")

    @Test fun noKindOfRequestLeavesTheBoard() {
        val open = listener()
        ran(ordinary(requests(open)))
        settle()
        log("ordinary requests", open.paths.sorted())
        assertEquals("The probe must work without the sandbox", emptySet<String>(), expected - open.paths)

        val closed = listener()
        ran(board(requests(closed)).view)
        settle()
        log("board connections", closed.connections.get())
        assertEquals("Requests from a Board: ${closed.paths}", 0, closed.connections.get())
    }

    /** The WebView's own refusal, with no content policy in the page to lean on. Each half is also measured alone. */
    @Test fun theWebViewRefusesRequestsWithoutTheContentPolicy() {
        lateinit var boards: WebViewClient
        val donor = board("<p>donor</p>")
        onMain { boards = donor.view.webViewClient }
        fun asked(answering: WebViewClient?, refuseLoads: Boolean): Set<String> {
            val target = listener()
            val address = "http://${target.address}/document"
            val page = "<!doctype html><html><body><script>window.out={};try{out.eval=eval('1+1')}catch(e){}</script>${requests(target)}</body></html>"
            lateinit var view: WebView
            onMain {
                view = ordinaryView(object : WebViewClient() {
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                        if (request.isForMainFrame && request.url.toString() == address)
                            WebResourceResponse("text/html", "utf-8", page.byteInputStream())
                        else answering?.shouldInterceptRequest(view, request)
                })
                view.settings.blockNetworkLoads = refuseLoads
                view.loadUrl(address)
            }
            show(view)
            ran(view)
            assertEquals("The page must have no content policy", 2, results(view).getInt("eval"))
            settle()
            return target.paths.toSet()
        }
        val none = asked(null, refuseLoads = false)
        val answered = asked(boards, refuseLoads = false)
        val refused = asked(null, refuseLoads = true)
        val both = asked(boards, refuseLoads = true)
        log("no content policy", "nothing=${none.sorted()} answered=${answered.sorted()} refused=${refused.sorted()} both=${both.sorted()}")
        assertEquals("The probe must work without the WebView's refusal", emptySet<String>(), expected - none)
        // WebSockets are covered by noKindOfRequestLeavesTheBoard.
        assertEquals(emptySet<String>(), both - "websocket")
    }

    /** One page adds every hint, each to a listener of its own, so one result cannot hide another. */
    private fun hints(targets: Map<String, LoopbackListener>) = "<body><script>" +
        targets.entries.joinToString("") { (name, target) ->
            val (rel, scheme) = name.split(' ')
            // A .localhost name resolves on the device, and TLS sends it where an address would be left out.
            val host = if (scheme == "https") "$rel.localhost:${target.port}" else target.address
            "var l=document.createElement('link');l.rel='$rel';l.as='image';l.href='$scheme://$host/$rel';document.head.appendChild(l);"
        } + "window.finished=true;</script>"

    /** Runs on every WebView. Before [ALLOWLIST_SINCE] the header has no effect, so those versions have their own known result. */
    @Test fun hintsOpenNoConnectionWhereTheAllowlistHeaderIsSupported() {
        val webView = WebView.getCurrentWebViewPackage()!!.versionName!!.substringBefore('.').toInt()
        fun targets() = listOf("preconnect", "prefetch", "preload").flatMap { listOf("$it http", "$it https") }.associateWith { listener() }
        val open = targets()
        ran(ordinary(hints(open)))
        settle()
        val closed = targets()
        ran(board(hints(closed)).view)
        settle()
        for (name in open.keys) for ((where, target) in listOf("ordinary" to open.getValue(name), "board" to closed.getValue(name)))
            log("hint $name", "$where connections=${target.connections.get()} received=${target.received}")
        assertEquals("The probe must work without the sandbox", emptySet<String>(), open.filterValues { it.connections.get() == 0 }.keys)
        val unsupported = if (webView >= ALLOWLIST_SINCE) emptySet() else setOf("preconnect http", "preconnect https")
        assertEquals("A Board's hints on WebView $webView", unsupported, closed.filterValues { it.connections.get() > 0 }.keys)
    }

    // WebRTC

    /** Every way tells the page what it found: the constructor's type, or "refused" when the frame's window is closed to it. */
    private fun rtc(stun: StunListener, via: String): String {
        val connect = "function tell(v){top.postMessage(v,'*')} function go(w){try{var C=w().RTCPeerConnection||w().webkitRTCPeerConnection;tell(typeof C);if(!C)return;" +
            "var p=new C({iceServers:[{urls:'${stun.url}'}]});p.createDataChannel('x');p.createOffer().then(function(o){return p.setLocalDescription(o)})}catch(e){tell('refused')}}"
        val blank = "var f=document.createElement('iframe');document.body.appendChild(f);go(function(){return f.contentWindow})"
        val own = "$connect go(function(){return window})"
        val framed = "<iframe srcdoc=\"<script>$own</script>\"></iframe>"
        val address = "data:text/html,${Uri.encode("<script>$own</script>")}"
        return "<body><script>window.out={};window.roots=[document];addEventListener('message',function(e){out.found=e.data});" +
            "setTimeout(function(){out.frames=roots.reduce(function(n,r){return n+r.querySelectorAll('iframe,object,embed').length},0);window.finished=true},2500);</script>" + when (via) {
            "page" -> "<script>$own</script>"
            "blank frame" -> "<script>$connect $blank</script>"
            "loaded blank frame" -> "<script>$connect var f=document.createElement('iframe');f.src='about:blank';document.body.appendChild(f);setTimeout(function(){go(function(){return f.contentWindow})},1000)</script>"
            "srcdoc frame" -> framed
            "nested srcdoc frame" -> "<iframe srcdoc=\"<body><script>$connect $blank</script>\"></iframe>"
            "script address frame" -> "<script>var f=document.createElement('iframe');f.src=\"javascript:\"+encodeURIComponent(\"$own\");document.body.appendChild(f);</script>"
            "script address in the page" -> "<iframe src=\"javascript:$own\"></iframe>"
            "object" -> "<object type=\"text/html\" data=\"$address\"></object>"
            "embed" -> "<embed type=\"text/html\" src=\"$address\">"
            "shadow root" -> "<div id=\"host\"></div><script>var r=document.getElementById('host').attachShadow({mode:'open'});roots.push(r);r.innerHTML=${JSONObject.quote(framed)}</script>"
            "declared shadow root" -> "<div id=\"host\"><template shadowrootmode=\"open\">$framed</template></div><script>var r=document.getElementById('host').shadowRoot;if(r)roots.push(r)</script>"
            "written frame" -> "<script>document.write(${JSONObject.quote(framed)})</script>"
            else -> error(via)
        }
    }

    private val rtcWays = listOf("page", "blank frame", "loaded blank frame", "srcdoc frame", "nested srcdoc frame", "script address frame",
        "script address in the page", "object", "embed", "shadow root", "declared shadow root", "written frame")

    /** A Board keeps no frames, so one that never ran must also be gone. */
    @Test fun webRtcIsUnavailableInEveryFrame() {
        val wrong = mutableListOf<String>()
        for (via in rtcWays) {
            fun found(view: WebView): Pair<String, Int> { ran(view); settle(); return results(view).run { optString("found", "did not run") to getInt("frames") } }
            val open = StunListener()
            val ordinary = found(ordinary(rtc(open, via)))
            val closed = StunListener()
            val (board, frames) = found(board(rtc(closed, via)).view)
            log("webrtc via $via", "ordinary=$ordinary packets=${open.packets.get()} board=$board frames=$frames packets=${closed.packets.get()}")
            if (ordinary.first != "function" || open.packets.get() == 0) wrong += "$via: the probe did not work without the sandbox"
            if (board !in setOf("undefined", "refused", "did not run") || frames > 0 || closed.packets.get() > 0)
                wrong += "$via: $board, $frames frames, ${closed.packets.get()} packets"
        }
        assertEquals(emptyList<String>(), wrong)
    }

    // Navigation

    @Test fun aBoardCannotNavigateOrOpenAnything() {
        val ways = mapOf(
            "location" to "location.href='http://HOST/out'",
            "replace" to "location.replace('http://HOST/out')",
            "link" to "var a=document.createElement('a');a.href='http://HOST/out';document.body.appendChild(a);a.click()",
            "blank link" to "var a=document.createElement('a');a.href='http://HOST/out';a.target='_blank';document.body.appendChild(a);a.click()",
            "download" to "var a=document.createElement('a');a.href='http://HOST/out';a.download='x';document.body.appendChild(a);a.click()",
            "open" to "window.open('http://HOST/out')",
            "get form" to "var f=document.createElement('form');f.action='http://HOST/out';document.body.appendChild(f);f.submit()",
            "post form" to "var f=document.createElement('form');f.method='post';f.action='http://HOST/out';document.body.appendChild(f);f.submit()",
            "refresh" to "var m=document.createElement('meta');m.httpEquiv='refresh';m.content='0;url=http://HOST/out';document.head.appendChild(m)",
            "file" to "location.href='file:///android_asset/'",
            "content" to "location.href='content://settings/system'",
            "dialler" to "location.href='tel:5550100'",
            "intent" to "location.href='intent:#Intent;action=android.settings.SETTINGS;end'",
        )
        for ((name, script) in ways) {
            val target = listener()
            val view = board("<body><script>window.finished=true</script>").view
            ran(view)
            eval(view, "window.alive=1;" + script.replace("HOST", target.address) + ";1")
            Thread.sleep(1_500)
            log("navigate $name", "connections=${target.connections.get()} alive=${eval(view, "window.alive")}")
            assertEquals("$name reached the network", 0, target.connections.get())
            assertEquals("$name left the Board", "1", eval(view, "window.alive"))
        }
        assertEquals(0, failures.get())
        // The control: an ordinary WebView does follow its own page.
        val open = listener()
        val view = ordinary("<script>window.finished=true</script>")
        ran(view)
        eval(view, "location.href='http://${open.address}/out';1")
        waitFor("the ordinary WebView to navigate") { "out" in open.paths }
    }

    // What the page can read

    @Test fun aBoardHasNoStorageCookiesFilesOrDevicePermissions() {
        val cookies = CookieManager.getInstance()
        onMain { cookies.setCookie(TeamBoardSandbox.PAGE_URL, "fixture=secret") }
        try {
            val view = board("""<script>
                window.out={};
                function read(n,f){try{out[n]=String(f())}catch(e){out[n]='refused'}}
                read('cookie',function(){return document.cookie});
                read('local',function(){localStorage.setItem('a','b');return localStorage.getItem('a')});
                read('session',function(){sessionStorage.setItem('a','b');return sessionStorage.getItem('a')});
                read('eval',function(){return eval('1+1')});
                read('origin',function(){return self.origin});
                read('secure',function(){return typeof navigator.serviceWorker});
                var left=5;function end(n,v){if(n)out[n]=v;if(--left===0)window.finished=true}
                try{var r=indexedDB.open('x');r.onsuccess=function(){end('database','opened')};r.onerror=function(){end('database','refused')}}catch(e){end('database','refused')}
                try{navigator.mediaDevices.getUserMedia({audio:true}).then(function(){end('microphone','opened')},function(){end('microphone','refused')})}catch(e){end('microphone','refused')}
                try{navigator.geolocation.getCurrentPosition(function(){end('location','opened')},function(){end('location','refused')})}catch(e){end('location','refused')}
                fetch('file:///android_asset/').then(function(){end('file','opened')},function(){end('file','refused')});
                fetch('content://settings/system').then(function(){end('content','opened')},function(){end('content','refused')});
                </script>""").view
            ran(view)
            val out = results(view)
            log("reads", out)
            for (name in listOf("cookie", "local", "session", "eval", "database", "microphone", "location", "file", "content"))
                assertEquals(name, "refused", out.getString(name))
            assertEquals("null", out.getString("origin"))
        } finally {
            onMain { cookies.setCookie(TeamBoardSandbox.PAGE_URL, "fixture=; Max-Age=0") }
        }
    }

    // The bridge

    @Test fun onlyTheBoardsOwnPageReachesTheBridge() {
        val view = board("""<body><script>
            window.out={};
            var nonce=/nonce="([^"]+)"/.exec(document.documentElement.innerHTML)[1];
            out.nonce=nonce.length;
            function call(id,n){return JSON.stringify({nonce:n,id:id,op:'create',args:[{from:String(id)}]})}
            nuphosBoardPort.postMessage(call(101,'wrong'));
            nuphosBoardPort.postMessage('not json');
            nuphosBoardPort.postMessage(call(102,nonce));
            var f=document.createElement('iframe');
            f.srcdoc="<script>parent.postMessage(typeof nuphosBoardPort,'*');nuphosBoardPort.postMessage("+JSON.stringify(call(103,nonce))+")</scr"+"ipt>";
            addEventListener('message',function(e){out.frame=e.data});
            document.body.appendChild(f);
            setTimeout(function(){out.frames=document.querySelectorAll('iframe').length;window.finished=true},1500);
            </script>""").view
        ran(view)
        settle()
        val out = results(view)
        log("bridge", "$out $apiCalls")
        assertEquals(36, out.getInt("nonce"))
        assertEquals("A Board keeps no frames", 0, out.getInt("frames"))
        assertEquals(listOf("""POST teams/team-1/boards/b1/items {"data":{"from":"102"}}"""), apiCalls.toList())
    }

    @Test fun aBoardReadsWritesAndFollowsThemeAndItemsWithoutReloading() {
        val frame = board("""<p id="p">x</p><script>
            window.out={themes:[],changes:[]};window.alive=1;
            var b=window.nuphos.board;out.id=b.id;out.theme=b.theme;out.color=getComputedStyle(document.getElementById('p')).color;
            b.onTheme(function(t){out.themes.push(t)});b.onChange(function(i){out.changes.push(i.length)});
            b.items.list().then(function(i){out.title=i[0].data.title;return b.items.create({title:'New'})})
              .then(function(i){out.created=i.id;return b.items.get('../b2')}).catch(function(e){out.code=e.code})
              .then(function(){window.finished=true});
            </script>""")
        val view = frame.view
        ran(view)
        onMain {
            frame.showTheme(true, mapOf("--nuphos-text" to "#eeeeee"))
            frame.showItems(listOf(TeamBoardItem("i1", 1, JsonValue.obj())))
        }
        waitFor("the theme and items to arrive") { results(view).run { getJSONArray("themes").length() == 1 && getJSONArray("changes").length() == 1 } }
        val out = results(view)
        log("bridge use", out)
        assertEquals("b1", out.getString("id"))
        assertEquals("light", out.getString("theme"))
        assertEquals("rgb(17, 17, 17)", out.getString("color"))
        assertEquals("Ship", out.getString("title"))
        assertEquals("i2", out.getString("created"))
        assertEquals("invalid_request", out.getString("code"))
        assertEquals("dark", out.getJSONArray("themes").getString(0))
        assertEquals("\"rgb(238, 238, 238)\"", eval(view, "getComputedStyle(document.getElementById('p')).color"))
        assertEquals("1", eval(view, "window.alive"))
    }

    /** The order in which the WebView reports a load and the page's first call varies, most of all beside another page. */
    @Test fun aCallMadeWhileThePageLoadsIsAlwaysAnswered() {
        val other = ordinary("<script>window.finished=true</script>")
        ran(other)
        val rounds = 10
        val unanswered = (1..rounds).filter {
            val frame = board("<body><script>nuphos.board.items.list().then(function(i){window.answer=i.length})</script>", beside = other.parent as ViewGroup)
            val deadline = System.currentTimeMillis() + 3_000
            while (eval(frame.view, "window.answer===1") != "true" && System.currentTimeMillis() < deadline) Thread.sleep(50)
            (eval(frame.view, "window.answer===1") != "true").also { close(frame) }
        }
        log("calls while loading", "unanswered=${unanswered.size} of $rounds $unanswered")
        assertEquals("Every round reached the app", rounds, apiCalls.size)
        assertEquals("Rounds whose page heard nothing", emptyList<Int>(), unanswered)
    }

    @Test fun aSlowWriteIsAnsweredOnceHoweverLateTheLoadIsReported() {
        val answer = CompletableDeferred<String>().also(held::add)
        val view = board("<body><script>window.out={};nuphos.board.items.create({}).then(function(i){out.created=i.id})</script>").view
        waitFor("the write to reach the app") { apiCalls.size == 1 }
        onMain { view.webViewClient.onPageStarted(view, TeamBoardSandbox.PAGE_URL, null) }
        answer.complete("slow")
        waitFor("the page to hear about its write", 5) { results(view).optString("created") == "slow" }
        assertEquals(1, apiCalls.size)
    }

    /** The reply is ready before the WebView reports either end of the load. */
    @Test fun aReplyReadyBeforeTheLoadIsReportedIsDelivered() {
        lateinit var client: WebViewClient
        val view = board("<body><script>nuphos.board.items.list().then(function(i){window.answer=i.length})</script>") {
            client = it.view.webViewClient
            it.view.webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest) = client.shouldInterceptRequest(view, request)
            }
        }.view
        waitFor("the call to reach the app") { apiCalls.size == 1 }
        Thread.sleep(500)
        assertEquals("Nothing is sent before the page has loaded", "true", eval(view, "window.answer===undefined"))
        onMain {
            client.onPageStarted(view, TeamBoardSandbox.PAGE_URL, null)
            client.onPageFinished(view, TeamBoardSandbox.PAGE_URL)
        }
        waitFor("the page to hear its reply", 5) { eval(view, "window.answer===1") == "true" }
    }

    /** Reloading makes a new frame. Both pages number their calls from 1, so only where a reply goes tells them apart. */
    @Test fun aLateReplyNeverReachesTheReloadedPage() {
        val html = "<body><script>window.out={};nuphos.board.items.create({}).then(function(i){out.created=i.id})</script>"
        val (old, new) = List(2) { CompletableDeferred<String>().also(held::add) }
        val first = board(html)
        waitFor("the first page's write") { apiCalls.size == 1 }
        close(first)
        val view = board(html).view
        waitFor("the next page's write") { apiCalls.size == 2 }
        old.complete("old")
        Thread.sleep(1_000)
        assertFalse("The next page took the old reply", results(view).has("created"))
        new.complete("new")
        waitFor("the next page's own reply", 5) { results(view).optString("created") == "new" }
    }

    @Test fun aPageCannotReloadItselfAndStaysIsolatedWithItsBridge() {
        val hash = "location.hash='here'"
        for (way in listOf("location.reload()", "location.href=location.href", "location.replace(location.href)", "history.go(0)",
            "var m=document.createElement('meta');m.httpEquiv='refresh';m.content='0';document.head.appendChild(m)",
            "var f=document.createElement('form');f.method='post';f.action=location.href;document.body.appendChild(f);f.submit()", hash)) {
            val control = ordinary("<script>window.finished=true</script>")
            ran(control)
            eval(control, "window.alive=1;setTimeout(function(){$way},0);1")
            waitFor("the ordinary WebView to follow $way") {
                ask(control, if (way == hash) "location.hash==='#here'" else "window.alive===undefined&&window.finished===true") == "true"
            }

            val target = listener()
            val view = board("<body><script>window.out={};window.finished=true</script>").view
            ran(view)
            eval(view, "window.alive=1;setTimeout(function(){$way},0);1")
            settle()
            eval(view, "fetch('http://${target.address}/fetch',{mode:'no-cors'}).catch(function(){});new Image().src='http://${target.address}/img';" +
                "nuphos.board.items.list().then(function(i){out.count=i.length});1")
            settle()
            log("reload $way", "alive=${eval(view, "window.alive")} connections=${target.connections.get()} ${results(view)}")
            assertEquals("$way started the Board over", "1", eval(view, "window.alive"))
            assertEquals("$way lost the bridge", 1, results(view).getInt("count"))
            assertEquals("$way reached the network", 0, target.connections.get())
        }
        assertEquals(0, failures.get())
    }

    @Test fun aPageWhoseProcessDiesIsReportedAndDoesNotTakeTheAppWithIt() {
        val view = board("<script>window.finished=true</script>").view
        ran(view)
        onMain { view.loadUrl("chrome://crash") }
        waitFor("the failure to be reported") { failures.get() > 0 }
        assertFalse(scope.coroutineContext[kotlinx.coroutines.Job]!!.isCancelled)
    }

    private companion object {
        /** The first WebView with `Connection-Allowlist` on by default. */
        const val ALLOWLIST_SINCE = 152
    }
}

/** Counts every connection to a port on this device and keeps the first thing each one sent. */
internal class LoopbackListener : AutoCloseable {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val port = server.localPort
    val address = "127.0.0.1:$port"
    val paths = CopyOnWriteArraySet<String>()
    val received = CopyOnWriteArrayList<String>()
    val connections = AtomicInteger()
    @Volatile var page = ""

    init {
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                connections.incrementAndGet()
                thread(isDaemon = true) { runCatching { answer(socket) } }
            }
        }
    }

    private fun answer(socket: Socket): Unit = socket.use {
        it.soTimeout = 2_000
        val input = DataInputStream(BufferedInputStream(it.getInputStream()))
        input.mark(1)
        when (runCatching { input.read() }.getOrDefault(-1)) {
            -1 -> { received += "nothing"; return }
            TLS_HANDSHAKE -> { received += "TLS hello for " + runCatching { serverName(input) }.getOrDefault("(unreadable)"); return }
        }
        input.reset()
        val lines = input.bufferedReader()
        val request = lines.readLine() ?: return
        received += request
        val path = request.split(' ').getOrNull(1)?.removePrefix("/") ?: return
        paths += path
        while (!lines.readLine().isNullOrEmpty()) Unit
        val type = if (path == "page") "text/html" else if (path.endsWith("css")) "text/css" else if (path.startsWith("script")) "text/javascript" else "text/plain"
        val body = (if (path == "page") page else "").toByteArray()
        it.getOutputStream().run {
            write("HTTP/1.1 200 OK\r\nContent-Type: $type\r\nContent-Length: ${body.size}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n".toByteArray())
            write(body)
            flush()
        }
    }

    /** The name in a TLS ClientHello whose record type has been read. */
    private fun serverName(input: DataInputStream): String {
        input.readUnsignedShort()
        val hello = ByteBuffer.wrap(ByteArray(input.readUnsignedShort()).also(input::readFully))
        fun byte() = hello.get().toInt() and 0xff
        fun short() = hello.short.toInt() and 0xffff
        fun skip(size: Int) { hello.position(hello.position() + size) }
        skip(4 + 2 + 32)
        skip(byte())
        skip(short())
        skip(byte())
        short()
        while (hello.remaining() >= 4) {
            val type = short()
            val size = short()
            if (type != 0) { skip(size); continue }
            skip(3)
            return ByteArray(short()).also(hello::get).decodeToString()
        }
        return "(no name)"
    }

    override fun close() = server.close()

    private companion object { const val TLS_HANDSHAKE = 0x16 }
}
