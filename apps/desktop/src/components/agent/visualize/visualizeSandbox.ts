// The document an inline visualization runs as: the artifact sandbox (opaque
// origin, error reporting), plus a CSP that keeps the page off the network
// except for scripts and styles from a few CDNs, the app's theme as CSS
// variables, and a small bridge that reports the page's height, offers
// `window.nuphos.sendPrompt` / `insertPrompt`, and hands a clicked link to the
// app. The page cannot open a window or leave its document itself: the sandbox
// has no allow-popups, and the main process refuses the frame's navigations
// (electron/main/visualize-frame-guard.ts).

import { artifactBootstrap, withArtifactHead } from '../artifacts/artifactSandbox.ts'

import { PRIVATE_FRAME_NETWORK_BOOTSTRAP, SCRIPT_ONLY_FRAME_SANDBOX } from './privateFrame.ts'

/** Scripts only: no popups, forms, same-origin or top navigation. */
export const VISUALIZE_FRAME_SANDBOX = SCRIPT_ONLY_FRAME_SANDBOX

/** The fence languages a visualization is written in. */
export const VISUALIZE_LANGUAGES = ['nuphos-visualize', 'visualize']

/** Longest prompt a page may send or insert. */
export const VISUALIZE_PROMPT_MAX = 4000
/** Longest document rendered; anything larger shows as code. */
export const VISUALIZE_HTML_MAX = 300_000
export const VISUALIZE_MIN_HEIGHT = 48
export const VISUALIZE_MAX_HEIGHT = 900

export const VISUALIZE_CDNS = [
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdnjs.cloudflare.com',
]

const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${VISUALIZE_CDNS.join(' ')}`,
  `style-src 'unsafe-inline' ${VISUALIZE_CDNS.join(' ')}`,
  `font-src data: ${VISUALIZE_CDNS.join(' ')}`,
  'img-src data: blob:',
  'media-src data: blob:',
  "connect-src 'none'",
  'worker-src blob:',
  "frame-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

export type VisualizeTheme = { theme: 'light' | 'dark'; vars: Record<string, string> }

export type VisualizeMessage =
  { type: 'height'; height: number } | { type: 'send' | 'insert' | 'open'; text: string }

/** Longest link a page may hand the app to open. */
export const VISUALIZE_LINK_MAX = 2048
const LINK = /^(?:https?:\/\/|mailto:)/i

const cssVars = (vars: Record<string, string>) =>
  Object.entries(vars)
    .filter(([name, value]) => /^--[\w-]+$/.test(name) && !/[;{}<>]/.test(value))
    .map(([name, value]) => `${name}:${value}`)
    .join(';')

// :where() keeps these at zero specificity, so the page's own rules win.
function themeStyle({ theme, vars }: VisualizeTheme): string {
  return (
    // Hidden until the page outgrows the frame's cap (the bridge turns it back on):
    // the frame already grows to fit, so a scrollbar would only ever be an empty track.
    `<style>:root{color-scheme:${theme};overflow-y:hidden;${cssVars(vars)}}` +
    ':where(body){margin:0;padding:4px 2px;background:transparent;color:var(--nuphos-text);' +
    'font:14px/1.55 var(--nuphos-font)}' +
    ':where(button,input,select,textarea){font:inherit;color:inherit}' +
    ':where(.nx-card){background:var(--nuphos-surface);border:1px solid var(--nuphos-border);' +
    'border-radius:var(--nuphos-radius);padding:12px 14px}' +
    ':where(.nx-btn){cursor:pointer;border:1px solid var(--nuphos-border);background:var(--nuphos-surface);' +
    'border-radius:8px;padding:5px 10px}:where(.nx-btn:hover){border-color:var(--nuphos-accent)}' +
    ':where(.nx-btn.primary){background:var(--nuphos-accent);color:var(--nuphos-accent-text);border-color:transparent}' +
    ':where(.nx-muted){color:var(--nuphos-text-secondary)}</style>'
  )
}

function bridge(channel: string, theme: 'light' | 'dark'): string {
  // ES5 and self-contained, like the artifact bootstrap it follows.
  const script = `(function(){
var channel=${JSON.stringify(channel)},max=${String(VISUALIZE_PROMPT_MAX)},listeners=[];
${PRIVATE_FRAME_NETWORK_BOOTSTRAP}
function post(type,text){try{parent.postMessage({nuphosVisualize:channel,type:type,text:text},'*')}catch(e){}}
function prompt(type,text){
if(typeof text!=='string')return false;text=text.trim();
if(!text||text.length>max){console.warn('nuphos.'+type+'Prompt: text must be 1-'+max+' characters');return false}
var ua=navigator.userActivation;if(ua&&!ua.isActive){console.warn('nuphos.'+type+'Prompt only works from a click');return false}
post(type,text);return true}
var api={theme:${JSON.stringify(theme)},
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
if(h.charAt(0)==='#'){var to=document.getElementById(h.slice(1));if(to)to.scrollIntoView();return}var ua2=navigator.userActivation;
if(/^(https?:|mailto:)/i.test(a.href)&&a.href.length<=${String(VISUALIZE_LINK_MAX)}&&(!ua2||ua2.isActive))post('open',a.href)});
window.addEventListener('message',function(e){
var d=e.data;if(e.source!==parent||!d||d.nuphosVisualize!==channel||d.type!=='theme'||!d.vars)return;
var root=document.documentElement;root.setAttribute('data-theme',d.theme);root.style.colorScheme=d.theme;
for(var k in d.vars)if(/^--[\\w-]+$/.test(k))root.style.setProperty(k,String(d.vars[k]));
api.theme=d.theme;for(var i=0;i<listeners.length;i++){try{listeners[i](d.theme)}catch(err){}}});
var last=-1,root=document.documentElement;
function bodyBottom(){var b=document.body;if(!b)return 0;
return b.getBoundingClientRect().top+window.scrollY+b.scrollHeight+(parseFloat(getComputedStyle(b).marginBottom)||0)}
function size(){var h=Math.ceil(Math.max(root.getBoundingClientRect().height,bodyBottom()));
root.style.overflowY=h>${String(VISUALIZE_MAX_HEIGHT)}?'auto':'hidden';
if(h!==last){last=h;post('height',String(h))}}
try{var ro=new ResizeObserver(size);ro.observe(root);if(document.body)ro.observe(document.body)}catch(e){}
window.addEventListener('load',size);
document.documentElement.setAttribute('data-theme',api.theme);
})();`

  return `<script>${script}</script>`
}

export function visualizeSrcDoc(html: string, channel: string, theme: VisualizeTheme): string {
  const head = `<meta http-equiv="x-dns-prefetch-control" content="off"><meta http-equiv="Content-Security-Policy" content="${CSP}">${themeStyle(
    theme,
  )}${artifactBootstrap(channel)}${bridge(channel, theme.theme)}`

  return withArtifactHead(html, head)
}

/** A message from the page with `channel`, or null when it is not one we accept. */
export function readVisualizeMessage(data: unknown, channel: string): VisualizeMessage | null {
  if (!data || typeof data !== 'object') return null
  const { nuphosVisualize, type, text } = data as Record<string, unknown>

  if (nuphosVisualize !== channel || typeof text !== 'string') return null
  if (type === 'height') {
    const height = Number(text)

    return Number.isFinite(height) && height >= 0 ? { type, height } : null
  }
  if (type === 'open') {
    return LINK.test(text) && text.length <= VISUALIZE_LINK_MAX ? { type, text } : null
  }
  if (type !== 'send' && type !== 'insert') return null
  const trimmed = text.trim()

  return trimmed && trimmed.length <= VISUALIZE_PROMPT_MAX ? { type, text: trimmed } : null
}

export const clampVisualizeHeight = (height: number) =>
  Math.min(VISUALIZE_MAX_HEIGHT, Math.max(VISUALIZE_MIN_HEIGHT, Math.ceil(height)))

/** `title="…"` after the fence's language names the visualization. */
export function visualizeTitle(meta: string | undefined): string | null {
  const match = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(meta ?? '')

  return (match?.[1] ?? match?.[2] ?? '').trim() || null
}

/** Whether a message has a fence the visualize renderer runs, so it gets the full width. */
export function hasVisualizeFence(markdown: string): boolean {
  return markdown.split('\n').some((line) => {
    const trimmed = line.trimStart()

    if (line.length - trimmed.length > 3) return false
    const mark = trimmed[0]

    if (mark !== '`' && mark !== '~') return false
    let end = 0

    while (trimmed[end] === mark) end++
    const language = trimmed.slice(end).trim().split(/\s/)[0].toLowerCase()

    return end >= 3 && VISUALIZE_LANGUAGES.includes(language)
  })
}
