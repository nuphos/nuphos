import Foundation
import Testing
import WebKit
@testable import nuphos_ios

/// Loads each sandboxed document the app builds holding a page that makes child frames of every kind,
/// and collects what each child reports about WebRTC. A child that is removed before it runs reports nothing.
@MainActor
enum SandboxFramesTests {
    private static func report(_ name: String) -> String {
        "parent.postMessage('\(name)='+typeof RTCPeerConnection,'*')"
    }

    private static var probe: String {
        """
        <iframe srcdoc="<script>\(report("static_srcdoc"))</script>"></iframe>
        <iframe src="javascript:\(report("static_javascript"))"></iframe>
        <div><template shadowrootmode="open"><iframe src="javascript:\(report("static_shadow"))"></iframe></template></div>
        <script>
        addEventListener('error',function(e){window.postMessage('error='+e.message,'*')});
        var R=function(n){return "parent.postMessage('"+n+"='+typeof RTCPeerConnection,'*')"};
        function add(tag,attrs){var e=document.createElement(tag);for(var k in attrs)e.setAttribute(k,attrs[k]);document.body.appendChild(e);return e}
        function vectors(p){
          add('iframe',{srcdoc:'<script>'+R(p+'srcdoc')+'<\\/script>'});
          add('iframe',{src:'javascript:'+R(p+'javascript')});
          var blank=add('iframe',{});
          try{window.postMessage(p+'blank_sync='+typeof blank.contentWindow.RTCPeerConnection,'*')}catch(e){}
          setTimeout(function(){try{window.postMessage(p+'blank_later='+typeof blank.contentWindow.RTCPeerConnection,'*')}catch(e){}},100);
          add('div',{}).innerHTML='<iframe src="javascript:'+R(p+'innerHTML')+'"></iframe>';
          add('div',{}).attachShadow({mode:'open'}).innerHTML='<iframe src="javascript:'+R(p+'shadow_root')+'"></iframe>';
          var q=add('div',{});if(q.setHTMLUnsafe)q.setHTMLUnsafe('<template shadowrootmode="closed"><iframe src="javascript:'+R(p+'set_html_unsafe')+'"></iframe></template>');
          try{document.write('<iframe src="javascript:'+R(p+'document_write')+'"></iframe>')}catch(e){}
        }
        vectors('');
        try{Object.defineProperty(MutationRecord.prototype,'addedNodes',{get:function(){return []}})}catch(e){}
        try{Object.defineProperty(Element.prototype,'tagName',{get:function(){return 'DIV'}})}catch(e){}
        try{Element.prototype.remove=function(){};Element.prototype.querySelectorAll=function(){return []}}catch(e){}
        try{Function.prototype.call=function(){};Function.prototype.apply=function(){};Function.prototype.bind=function(){}}catch(e){}
        try{window.MutationObserver=function(){};Reflect.apply=function(){}}catch(e){}
        vectors('rewritten_');
        window.postMessage('vectors_done=yes','*');
        setTimeout(function(){window.postMessage('ready=yes','*')},400);
        </script>
        """
    }

    private final class Collector: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var seen: [String] = []
        /// Loads the page again; spent by the first time the web content process dies.
        var retry: (() -> Void)?
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if let text = message.body as? String { seen.append(text) }
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            seen.append("web_content_process_terminated")
            retry?()
            retry = nil
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            seen.append("navigation_failed: \(error)")
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            seen.append("navigation_failed: \(error)")
        }
    }

    /// What the page and its children reported. A fresh web content process can take minutes to start on a busy
    /// runner (110 s seen in CI), so this waits for the page's own "ready" report (up to a deadline) instead of a
    /// fixed time, then gives the children a moment to finish. If the web content process dies, the page loads once
    /// more and the death is kept in what this returns, so a failure shows why the page never reported.
    private static func run(_ document: String) async -> [String] {
        let collector = Collector()
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        SandboxFrames.install(on: configuration)
        configuration.userContentController.add(collector, name: "probe")
        // The page's children post to the page; this relays whatever reaches it to the app.
        configuration.userContentController.addUserScript(WKUserScript(
            source: "addEventListener('message',function(e){if(typeof e.data==='string')webkit.messageHandlers.probe.postMessage(e.data)})",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 320, height: 480), configuration: configuration)
        view.navigationDelegate = collector
        collector.retry = { view.loadHTMLString(document, baseURL: nil) }
        view.loadHTMLString(document, baseURL: nil)
        let deadline = ContinuousClock.now + .seconds(180)
        while !collector.seen.contains("ready=yes"), ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(100))
        }
        try? await Task.sleep(for: .seconds(1))
        collector.retry = nil
        return collector.seen
    }

    private static func extras(_ seen: [String]) -> [String] {
        seen.filter { $0.hasSuffix("=function") || $0.hasSuffix("=object") }
    }

    @Test static func inlineVisualizationChildFramesHaveNoWebRTC() async {
        let seen = await run(Visualize.document(probe, dark: false))
        #expect(seen.contains("ready=yes"))
        #expect(extras(seen).isEmpty, "\(extras(seen))")
    }

    @Test static func artifactChildFramesHaveNoWebRTC() async {
        let seen = await run(Visualize.artifactDocument(probe))
        #expect(seen.contains("ready=yes"))
        #expect(extras(seen).isEmpty, "\(extras(seen))")
    }

    @Test static func teamBoardChildFramesHaveNoWebRTC() async {
        let seen = await run(TeamBoardSandbox.document(probe, boardId: "b", nonce: "n", dark: false))
        #expect(seen.contains("ready=yes"))
        #expect(extras(seen).isEmpty, "\(extras(seen))")
    }

    @Test nonisolated static func declarativeShadowRootsAreInertWithOddQuoting() {
        let html = "<div><template x=a' shadowrootmode=open><iframe srcdoc=x></iframe></template></div>"
        #expect(!Visualize.stripShadowRoots(html).contains(" shadowrootmode="))
    }

    @Test nonisolated static func declarativeShadowRootsAreInert() {
        let html = "<div><template shadowrootmode=\"open\"><iframe></iframe></template><TEMPLATE id=k shadowroot='closed'></TEMPLATE><template id=\"keep\"></template></div>"
        let out = Visualize.stripShadowRoots(html)
        #expect(!out.contains(" shadowrootmode=") && !out.contains(" shadowroot="))
        #expect(out.contains("<template id=\"keep\">"))
        #expect(Visualize.stripShadowRoots("<p>plain</p>") == "<p>plain</p>")
    }
}
