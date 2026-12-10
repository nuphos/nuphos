// The document a team Board (#5413) runs as: the artifact sandbox (an opaque
// origin, no network) with `window.nuphos.board` added. The page reaches its
// board's items only through one MessagePort the host hands over after load.
import {
  artifactBootstrap,
  withArtifactHead,
} from '../components/agent/artifacts/artifactSandbox.ts'
import {
  PRIVATE_FRAME_NETWORK_BOOTSTRAP,
  SCRIPT_ONLY_FRAME_SANDBOX,
} from '../components/agent/visualize/privateFrame.ts'

/** Keep the page in an opaque frame without forms, popups or top-level navigation. */
export const TEAM_BOARD_FRAME_SANDBOX = SCRIPT_ONLY_FRAME_SANDBOX

// Inline code and styles run; nothing is fetched, framed or posted anywhere.
export const TEAM_BOARD_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

export type TeamBoardOp = 'list' | 'get' | 'create' | 'update' | 'remove'

const OPS: ReadonlySet<string> = new Set(['list', 'get', 'create', 'update', 'remove'])

/** A call from the page, as it arrives on the port. */
export type TeamBoardRequest = { id: number; op: TeamBoardOp; args: unknown[] }

/**
 * Until the page says otherwise it takes the app's theme and lets the sheet under
 * the frame show through: no white block, no seam. `:where` keeps these at zero
 * specificity, so any rule of the page's own wins.
 */
const TEAM_BOARD_DEFAULTS =
  '<style>:where(:root){background:transparent}' +
  ':where(:root[data-theme="light"]){color-scheme:light}' +
  ':where(:root[data-theme="dark"]){color-scheme:dark}</style>'

/** The bridge the page gets; kept ES5 and self-contained, ahead of the page's own code. */
function bridge(nonce: string, theme: TeamBoardTheme): string {
  return `(function(){
${PRIVATE_FRAME_NETWORK_BOOTSTRAP}
var nonce=${JSON.stringify(nonce)},port=null,queue=[],seq=0,pending={},listeners=[];
var board={id:null,theme:${JSON.stringify(theme)}};
document.documentElement.dataset.theme=board.theme;
function send(m){if(port)port.postMessage(m);else queue.push(m)}
function call(op,args){return new Promise(function(resolve,reject){var id=++seq;pending[id]={resolve:resolve,reject:reject};send({id:id,op:op,args:args})})}
function notify(type,value){for(var i=0;i<listeners.length;i++){if(listeners[i].type!==type)continue;try{listeners[i].cb(value)}catch(e){setTimeout(function(){throw e})}}}
function on(type,cb){var l={type:type,cb:cb};listeners.push(l);return function(){var i=listeners.indexOf(l);if(i>=0)listeners.splice(i,1)}}
function receive(e){var d=e.data||{};
if(d.type==='result'){var p=pending[d.id];if(!p)return;delete pending[d.id];
if(d.ok)p.resolve(d.value);else{var err=new Error(d.error&&d.error.message||'error');err.code=d.error&&d.error.code||'error';p.reject(err)}}
else if(d.type==='change')notify('change',d.items);
else if(d.type==='theme'){board.theme=d.theme;document.documentElement.dataset.theme=d.theme;notify('theme',d.theme)}}
window.addEventListener('message',function(e){var d=e.data;
if(port||e.source!==parent||!d||d.nuphosBoard!==nonce||!e.ports||!e.ports[0])return;
port=e.ports[0];port.onmessage=receive;board.id=d.boardId;board.theme=d.theme;document.documentElement.dataset.theme=d.theme;
while(queue.length)port.postMessage(queue.shift())});
board.items={
list:function(){return call('list',[])},
get:function(id){return call('get',[id])},
create:function(data){return call('create',[data])},
update:function(id,version,data){return call('update',[id,version,data])},
remove:function(id,version){return call('remove',[id,version])}};
board.onChange=function(cb){return on('change',cb)};
board.onTheme=function(cb){return on('theme',cb)};
window.nuphos=window.nuphos||{};window.nuphos.board=board;
window.addEventListener('load',function(){parent.postMessage({nuphosBoardReady:nonce},'*')});
})();`
}

export type TeamBoardTheme = 'light' | 'dark'

/**
 * The board's markup with the CSP, the artifact bootstrap and the bridge ahead of it. The page
 * starts in `theme` (its <html data-theme>, before first paint); later switches come over the port.
 */
export function teamBoardSrcDoc(html: string, nonce: string, theme: TeamBoardTheme): string {
  const csp = `<meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="${TEAM_BOARD_CSP}">`

  return withArtifactHead(
    html,
    `${csp}${TEAM_BOARD_DEFAULTS}${artifactBootstrap(nonce)}<script>${bridge(nonce, theme)}</script>`,
  )
}

/** A call the page made, or null when it is not one the host answers. */
export function readTeamBoardRequest(data: unknown): TeamBoardRequest | null {
  if (!data || typeof data !== 'object') return null
  const { id, op, args } = data as Record<string, unknown>

  if (typeof id !== 'number' || typeof op !== 'string' || !OPS.has(op)) return null

  return { id, op: op as TeamBoardOp, args: Array.isArray(args) ? args : [] }
}
