import WebKit

/// Keeps a sandboxed page from reaching WebRTC through a frame of its own. Mirrors Desktop's
/// `SANDBOX_HARDENING` (artifactSandbox.ts).
///
/// Every frame a page makes (`about:blank`, `srcdoc`, `javascript:`) gets its own WebRTC constructors,
/// and a content policy does not cover WebRTC, so deleting them from the page alone is not enough. The
/// pages here have no use for child frames, so they are removed as they are added; the ways to add
/// markup the observer could miss (`document.write`, `setHTMLUnsafe`) are gone. The script keeps its
/// own copy of every built-in it calls, so a page that rewrites the prototypes afterwards cannot turn
/// it off. It runs at document start in every frame, so a frame that slips through still loses the
/// constructors.
enum SandboxFrames {
    static let script = """
    (function(){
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
    })();
    """

    /// Adds the script to every frame of every page the web view loads.
    static func install(on configuration: WKWebViewConfiguration) {
        configuration.userContentController.addUserScript(
            WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        )
    }
}
