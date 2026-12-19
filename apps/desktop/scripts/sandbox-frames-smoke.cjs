// Run with Electron: electron scripts/sandbox-frames-smoke.cjs
// Loads each sandboxed document the app builds (artifact, visualization, Team
// Board) holding a page that makes child frames of every kind, then reports
// what each one could see. Exits 1 if any child frame had WebRTC.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { Window } = require('happy-dom')

globalThis.DOMParser = new Window().DOMParser
const { artifactSrcDoc } = require('../src/components/agent/artifacts/artifactSandbox.ts')
const { visualizeSrcDoc } = require('../src/components/agent/visualize/visualizeSandbox.ts')
const { teamBoardSrcDoc } = require('../src/teamBoards/teamBoardSandbox.ts')

// A child reports `typeof RTCPeerConnection` to the host; a child that was
// removed before it ran reports nothing. `ready` proves the page itself ran.
const REPORT = (name) => `top.postMessage('${name}='+typeof RTCPeerConnection,'*')`
const PAGE = `
<iframe srcdoc="<script>${REPORT('static_srcdoc')}</script>"></iframe>
<iframe src="javascript:${REPORT('static_javascript')}"></iframe>
<div><template shadowrootmode="open"><iframe src="javascript:${REPORT('static_shadow')}"></iframe></template></div>
<script>
var R=function(n){return ${JSON.stringify(REPORT('@'))}.replace('@',n)};
function add(parent,tag,attrs){var e=document.createElement(tag);for(var k in attrs)e.setAttribute(k,attrs[k]);parent.appendChild(e);return e}
function vectors(p){
  var host=document.body;
  add(host,'iframe',{srcdoc:'<script>'+R(p+'srcdoc')+'<\\/script>'});
  add(host,'iframe',{src:'javascript:'+R(p+'javascript')});
  var blank=add(host,'iframe',{});
  try{top.postMessage(p+'blank_sync='+typeof blank.contentWindow.RTCPeerConnection,'*')}catch(e){}
  var Ctor;try{Ctor=blank.contentWindow.RTCPeerConnection}catch(e){}
  setTimeout(function(){
    try{top.postMessage(p+'blank_later='+typeof blank.contentWindow.RTCPeerConnection,'*')}catch(e){}
    try{top.postMessage(p+'blank_ctor='+(Ctor?typeof new Ctor():'none'),'*')}catch(e){}
  },100);
  var d=add(host,'div',{});d.innerHTML='<iframe src="javascript:'+R(p+'innerHTML')+'"></iframe>';
  var s=add(host,'div',{}).attachShadow({mode:'open'});s.innerHTML='<iframe src="javascript:'+R(p+'shadow_root')+'"></iframe>';
  var t=document.createElement('template');t.innerHTML='<iframe src="javascript:'+R(p+'fragment')+'"></iframe>';host.appendChild(t.content.cloneNode(true));
  add(host,'object',{data:'javascript:'+R(p+'object')});
  var q=add(host,'div',{});if(q.setHTMLUnsafe)q.setHTMLUnsafe('<template shadowrootmode="closed"><iframe src="javascript:'+R(p+'set_html_unsafe')+'"></iframe></template>');
  try{document.write('<iframe src="javascript:'+R(p+'document_write')+'"></iframe>')}catch(e){}
}
vectors('');
// A page that rewrites the built-ins before trying again.
try{Object.defineProperty(MutationRecord.prototype,'addedNodes',{get:function(){return []}})}catch(e){}
try{Object.defineProperty(Element.prototype,'tagName',{get:function(){return 'DIV'}})}catch(e){}
try{Object.defineProperty(Node.prototype,'nodeType',{get:function(){return 3}})}catch(e){}
try{Element.prototype.remove=function(){};Element.prototype.querySelectorAll=function(){return []}}catch(e){}
try{Function.prototype.call=function(){};Function.prototype.apply=function(){};Function.prototype.bind=function(){}}catch(e){}
try{window.MutationObserver=function(){};Reflect.apply=function(){}}catch(e){}
vectors('rewritten_');
setTimeout(function(){top.postMessage('ready=yes','*')},400);
</script>`

const documents = {
  artifact: artifactSrcDoc(PAGE, 'c'),
  visualization: visualizeSrcDoc(PAGE, 'c', { theme: 'light', vars: {} }),
  teamBoard: teamBoardSrcDoc(PAGE, 'n'),
}

// Closing tags are escaped so the host page's own <script> survives.
const host = (srcdoc) =>
  `<body><script>var f=document.createElement('iframe');f.setAttribute('sandbox','allow-scripts');f.srcdoc=${JSON.stringify(srcdoc).replace(/</g, '\\u003c')};document.body.appendChild(f);addEventListener('message',function(e){console.log('RESULT '+e.data)})</script>`

async function run(name, srcdoc) {
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } })
  const results = []
  win.webContents.on('console-message', (event) => {
    const m = event.message ?? ''
    if (m.startsWith('RESULT ')) results.push(m.slice(7))
  })
  // A file, not a data: URL, which has a size limit.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-frames-')), 'host.html')
  fs.writeFileSync(file, host(srcdoc))
  await win.loadFile(file)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  win.destroy()
  const extras = results.filter((r) => /=function$/.test(r) || /_ctor=object$/.test(r))
  console.log(
    `${name}: ${results.includes('ready=yes') ? 'page ran' : 'PAGE DID NOT RUN'}, ${extras.length} child frame(s) with WebRTC`,
  )
  for (const extra of extras) console.log(`  EXTRA ${extra}`)
  console.log(`  seen: ${results.join(' ')}`)
  return results.includes('ready=yes') && extras.length === 0
}

// Destroying a window must not quit the app before the next document runs.
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  let ok = true
  for (const [name, srcdoc] of Object.entries(documents)) ok = (await run(name, srcdoc)) && ok
  app.exit(ok ? 0 : 1)
})
