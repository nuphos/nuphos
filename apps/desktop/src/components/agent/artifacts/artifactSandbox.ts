// The document an HTML artifact runs as. The frame is sandboxed without
// allow-same-origin, so the page gets an opaque origin: no app storage, no
// cookies, no reach into the window around it. What we add runs first: a
// content policy that keeps the page off the network except for scripts, styles
// and fonts from a few CDNs, then links the app opens in the user's browser when
// the user clicks one (the sandbox has no allow-popups, so the page cannot open
// a window itself), in-page anchors that still move the page's hash, and script
// errors reported so the agent can be asked to fix them.
// Resource hints, which the policy does not cover, are removed from the page
// (resourceHints.ts), and the main process keeps the frame on its own document
// (ARTIFACT_FRAME_NAME, electron/main/srcdoc-frame-guard.ts). Inline
// visualizations run under the same policy.

import { stripResourceHints } from './resourceHints.ts'

import type { HtmlParser } from './resourceHints.ts'

export { ARTIFACT_FRAME_NAME } from './artifactFrameName.ts'

export const ARTIFACT_CDNS = [
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdnjs.cloudflare.com',
]

export const ARTIFACT_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${ARTIFACT_CDNS.join(' ')}`,
  `style-src 'unsafe-inline' ${ARTIFACT_CDNS.join(' ')}`,
  `font-src data: ${ARTIFACT_CDNS.join(' ')}`,
  'img-src data: blob:',
  'media-src data: blob:',
  "connect-src 'none'",
  'worker-src blob:',
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** The policy, ahead of anything the page could load, and no DNS prefetching. */
export const ARTIFACT_POLICY =
  `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">` +
  '<meta http-equiv="x-dns-prefetch-control" content="off">'

/** Scripts, forms that the page handles itself, and dialogs; no popups, same-origin or top navigation. */
export const ARTIFACT_FRAME_SANDBOX = 'allow-scripts allow-forms allow-modals'
/** A card's thumbnail runs the page so it draws, but nothing it does can reach the user. */
export const ARTIFACT_THUMBNAIL_SANDBOX = 'allow-scripts'

export type ArtifactFrameMessage = {
  channel: string
  type: 'error' | 'escape' | 'click' | 'arrow' | 'open'
  message: string
}

/** Longest link a page may hand the app to open. */
export const ARTIFACT_LINK_MAX = 2048
const LINK = /^(?:https?:\/\/|mailto:)/i

/** One action per click at most: a page cannot queue a burst behind one activation. */
export const ACTION_GAP_MS = 800

/**
 * A request from the page counts only while the user is acting on its frame:
 * the click inside it gave the app transient user activation, and focus is in it.
 */
export function userIsActingOn(frame: HTMLIFrameElement | null): boolean {
  const activation = (navigator as { userActivation?: { isActive: boolean } }).userActivation

  return Boolean(frame && activation?.isActive && document.activeElement === frame)
}

/** What the page reports about a click, so a prototype around it can follow a link. */
export type ArtifactClick = {
  /** The `data-goto` of the clicked element or its ancestor. */
  goto: string | null
  /** The visible text of what was clicked. */
  text: string
  /** It is a link, a button, or something styled to be pressed. */
  clickable: boolean
  /** The page marks its own hotspots with `data-goto`, so nothing should be guessed. */
  declared: boolean
}

// Runs before the page, in every sandboxed document. A frame the page makes
// (about:blank, srcdoc, javascript:) gets its own WebRTC constructors, and WebRTC
// is outside the content policy, so a page could talk to the network through
// one. Chromium has no switch for it, so the page may not have child frames at
// all: they are removed as they are added, and the ways to add markup the
// observer could miss (document.write, setHTMLUnsafe, a template's declarative
// shadow root, which stripResourceHints removes from the markup) are gone. It
// keeps its own copy of every built-in it calls, so a page that rewrites the
// prototypes afterwards cannot turn it off.
export const SANDBOX_HARDENING = `(function(){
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
})();`

/** Frame lockdown, then error, key, click and link reporting every sandboxed page runs first. */
export function artifactBootstrap(channel: string): string {
  // Kept ES5 and self-contained: it runs before any of the artifact's own code.
  const script = `${SANDBOX_HARDENING}(function(){
var channel=${JSON.stringify(channel)};
function send(message){try{parent.postMessage({nuphosArtifact:channel,type:'error',message:String(message).slice(0,2000)},'*')}catch(e){}}
window.addEventListener('error',function(event){
var target=event.target;
if(target&&target!==window&&(target.tagName==='SCRIPT'||target.tagName==='LINK')){send('Could not load '+(target.src||target.href));return}
if(event.message)send(event.message+(event.lineno?' (line '+event.lineno+')':''))
},true);
window.addEventListener('unhandledrejection',function(event){var reason=event.reason;send('Unhandled rejection: '+(reason&&reason.message?reason.message:reason))});
window.addEventListener('keydown',function(event){if(event.key==='Escape'){try{parent.postMessage({nuphosArtifact:channel,type:'escape',message:''},'*')}catch(e){}}},true);
window.addEventListener('keydown',function(event){
if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||(event.key!=='ArrowLeft'&&event.key!=='ArrowRight'))return;
var t=event.target;if(t&&t.closest&&t.closest('input,textarea,select,[contenteditable]:not([contenteditable=false])'))return;
try{parent.postMessage({nuphosArtifact:channel,type:'arrow',message:event.key==='ArrowLeft'?'left':'right'},'*')}catch(e){}
});
function open(url){var ua=navigator.userActivation;
if(/^(https?:\\/\\/|mailto:)/i.test(url)&&url.length<=${String(ARTIFACT_LINK_MAX)}&&(!ua||ua.isActive)){try{parent.postMessage({nuphosArtifact:channel,type:'open',message:url},'*')}catch(e){}}}
window.open=function(url){try{open(String(new URL(String(url),location.href)))}catch(e){}return null};
document.addEventListener('click',function(event){
var link=event.target&&event.target.closest?event.target.closest('a[href]'):null;
if(!link)return;var href=link.getAttribute('href')||'';event.preventDefault();
if(href.charAt(0)==='#'){try{location.hash=href}catch(e){var el=document.getElementById(decodeURIComponent(href.slice(1)));if(el)el.scrollIntoView()}}
else open(link.href)
},true);
document.addEventListener('click',function(event){
var t=event.target;if(!t||!t.closest)return;
var go=t.closest('[data-goto]');var c=go||t.closest('a,button,[role=button],[onclick],input,select,label,summary');
if(!c){for(var n=t,i=0;n&&n.nodeType===1&&i<8;i++,n=n.parentElement){if(getComputedStyle(n).cursor==='pointer'){c=n;break}}}
var el=c||t;var text=(el.innerText||el.value||el.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim().slice(0,200);
try{parent.postMessage({nuphosArtifact:channel,type:'click',message:JSON.stringify({goto:go?go.getAttribute('data-goto'):null,text:text,clickable:!!c,declared:!!document.querySelector('[data-goto]')})},'*')}catch(e){}
},true);
})();`

  return `<script>${script}</script>`
}

// A viewport when the page brought none, and defaults that keep media inside a
// narrow pane or a phone screen. :where() gives them no specificity, so the
// artifact's rules win. The downloaded file (artifactExport.ts) gets them too.
const VIEWPORT =
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
const RESPONSIVE_DEFAULTS =
  '<style>:where(html){-webkit-text-size-adjust:100%;text-size-adjust:100%}' +
  ':where(img,video,canvas){max-width:100%;height:auto}' +
  ':where(svg,iframe,embed,object,table){max-width:100%}:where(pre){overflow-x:auto}</style>'
const HAS_VIEWPORT = /<meta\b[^>]*\bname\s*=\s*["']?viewport\b/i

/**
 * The artifact's markup after a fixed head: `head` first, so nothing the page
 * writes can come before it, then a charset, a viewport if the page brought
 * none, and the responsive defaults. The page is appended unparsed; the HTML
 * parser folds its own doctype, <html> and <head> into this document.
 */
export function withArtifactHead(html: string, head: string): string {
  const viewport = HAS_VIEWPORT.test(html) ? '' : VIEWPORT

  return `<!doctype html><html><head>${head}<meta charset="utf-8">${viewport}${RESPONSIVE_DEFAULTS}</head>${html}`
}

/** The artifact's markup, without resource hints, with the policy and bootstrap ahead of everything it loads. */
export function artifactSrcDoc(html: string, channel: string, parse?: HtmlParser): string {
  return withArtifactHead(
    stripResourceHints(html, parse),
    ARTIFACT_POLICY + artifactBootstrap(channel),
  )
}

export function readArtifactFrameMessage(
  data: unknown,
  channel: string,
): ArtifactFrameMessage | null {
  if (!data || typeof data !== 'object') return null
  const { nuphosArtifact, type, message } = data as Record<string, unknown>

  if (nuphosArtifact !== channel || typeof message !== 'string') return null
  if (type === 'open') {
    return LINK.test(message) && message.length <= ARTIFACT_LINK_MAX
      ? { channel, type, message }
      : null
  }
  if (type !== 'error' && type !== 'escape' && type !== 'click' && type !== 'arrow') return null

  return { channel, type, message }
}

/** An SVG artifact as an image URL: an <img> never runs the markup's scripts. */
export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** A click report from the page, or null when it is not one we can read. */
export function parseArtifactClick(message: string): ArtifactClick | null {
  try {
    const value = JSON.parse(message) as Record<string, unknown>

    return {
      goto: typeof value.goto === 'string' && value.goto ? value.goto : null,
      text: typeof value.text === 'string' ? value.text : '',
      clickable: value.clickable === true,
      declared: value.declared === true,
    }
  } catch {
    return null
  }
}
