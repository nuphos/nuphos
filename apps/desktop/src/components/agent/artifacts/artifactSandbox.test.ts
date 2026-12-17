import assert from 'node:assert/strict'
import test from 'node:test'

import { Window } from 'happy-dom'

import {
  ARTIFACT_CDNS,
  ARTIFACT_CSP,
  ARTIFACT_FRAME_SANDBOX,
  ARTIFACT_LINK_MAX,
  SANDBOX_HARDENING,
  artifactBootstrap,
  artifactSrcDoc,
  parseArtifactClick,
  readArtifactFrameMessage,
  withArtifactHead,
} from './artifactSandbox.ts'
import { teamBoardSrcDoc } from '../../../teamBoards/teamBoardSandbox.ts'
import { visualizeSrcDoc } from '../visualize/visualizeSandbox.ts'

const bootstrapAt = (doc: string) => doc.indexOf('<script>(function(){')

test('the bootstrap runs before anything the page loads', () => {
  const doc = artifactSrcDoc(
    '<!DOCTYPE html><html lang="en"><head><script src="https://cdn.example/x.js"></script></head><body></body></html>',
    'c1',
  )

  assert.ok(bootstrapAt(doc) < doc.indexOf('cdn.example'))
  assert.ok(doc.includes('"c1"'))
})

test('a fragment is wrapped in a standards-mode document', () => {
  const doc = artifactSrcDoc('<div>hi</div>', 'c')

  assert.ok(doc.startsWith('<!doctype html><html><head>'))
  assert.ok(doc.endsWith('</head><div>hi</div>'))
})

// What a browser would make of the page: the policy only counts in the head.
const POLICY = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'

test('the head comes first, whatever the page starts with', () => {
  const pages = [
    '<p>x</p>',
    "<html a='>'><body>x",
    "<!doctype html><html a='>'><head><title>t</title></head><body>x",
    "<html><head a='>'></head><body>x",
    '<html a=">"><body>x',
    '<!--><body>x',
    '<!----><body>x',
    '<!--<head>--><body>x',
    "<script>var s='<head>'</script>",
  ]

  for (const page of pages) {
    const document = new Window().document

    document.write(withArtifactHead(page, `${POLICY}<title>ours</title>`))
    const first = document.head.firstElementChild

    assert.equal(first?.getAttribute('http-equiv'), 'Content-Security-Policy', page)
  }
})

test('a page gets a viewport only when it brought none, and defaults it can override', () => {
  const bare = artifactSrcDoc('<!doctype html><html><head><title>T</title></head></html>', 'c')
  const own = artifactSrcDoc(
    '<html><head><meta name="viewport" content="width=600"></head></html>',
    'c',
  )

  assert.ok(bare.includes('content="width=device-width,initial-scale=1,viewport-fit=cover"'))
  assert.ok(!own.includes('viewport-fit=cover'))
  assert.ok(bare.includes(':where(img,video,canvas){max-width:100%;height:auto}'))
})

test('only messages on the frame’s own channel are read', () => {
  assert.deepEqual(
    readArtifactFrameMessage({ nuphosArtifact: 'c', type: 'error', message: 'boom' }, 'c'),
    {
      channel: 'c',
      type: 'error',
      message: 'boom',
    },
  )
  assert.equal(
    readArtifactFrameMessage({ nuphosArtifact: 'other', type: 'error', message: 'x' }, 'c'),
    null,
  )
  assert.equal(readArtifactFrameMessage('boom', 'c'), null)
})

test('a click report is read, and a malformed one is dropped', () => {
  const report = { goto: 'next', text: 'Go', clickable: true, declared: true }

  assert.equal(
    readArtifactFrameMessage(
      { nuphosArtifact: 'c', type: 'click', message: JSON.stringify(report) },
      'c',
    )?.type,
    'click',
  )
  assert.deepEqual(parseArtifactClick(JSON.stringify(report)), report)
  assert.deepEqual(parseArtifactClick('{"goto":""}'), {
    goto: null,
    text: '',
    clickable: false,
    declared: false,
  })
  assert.equal(parseArtifactClick('not json'), null)
})

test('an arrow key the page left alone is reported, outside fields only', () => {
  const doc = artifactSrcDoc('<p>hi</p>', 'c')

  assert.equal(
    readArtifactFrameMessage({ nuphosArtifact: 'c', type: 'arrow', message: 'left' }, 'c')?.type,
    'arrow',
  )
  assert.ok(doc.includes("type:'arrow'"))
  assert.ok(doc.includes('event.defaultPrevented'))
  assert.ok(doc.includes('input,textarea,select'))
})

/** The bootstrap running in a page, with what it posts to the app. */
function runBootstrap(body: string) {
  const window = new Window({
    url: 'https://frame.test/',
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
    },
  })
  const posted: { type: string; message: string }[] = []

  Object.defineProperty(window, 'parent', {
    value: { postMessage: (message: { type: string; message: string }) => posted.push(message) },
  })
  window.document.write(`<html><head></head><body>${body}</body></html>`)
  // happy-dom lacks the accessors the frame guard copies; the guard runs in Electron (scripts/sandbox-frames-smoke.cjs).
  window.eval(
    artifactBootstrap('c')
      .replace(SANDBOX_HARDENING, '')
      .replace(/^<script>|<\/script>$/g, ''),
  )
  const click = (id: string) => {
    const event = new window.MouseEvent('click', { bubbles: true, cancelable: true })

    window.document.getElementById(id)?.dispatchEvent(event)

    return event.defaultPrevented
  }
  const open = (url: string) => (window as unknown as { open: (url: string) => unknown }).open(url)
  const opened = () => posted.filter(({ type }) => type === 'open').map(({ message }) => message)

  return { window, click, open, opened }
}

test('the page cannot open a window: a link is handed to the app instead', () => {
  assert.doesNotMatch(ARTIFACT_FRAME_SANDBOX, /allow-popups|allow-top-navigation|allow-same-origin/)
  const page = runBootstrap(
    '<a id="web" href="https://example.com/a">a</a><a id="mail" href="mailto:a@example.com">m</a>' +
      '<a id="js" href="javascript:void 0">j</a><a id="data" href="data:text/html,x">d</a>',
  )

  for (const id of ['web', 'mail', 'js', 'data']) {
    assert.equal(page.click(id), true, id)
  }
  page.open('https://example.com/b')
  // eslint-disable-next-line no-script-url -- fixture, never run
  page.open('javascript:void 0')
  assert.deepEqual(page.opened(), [
    'https://example.com/a',
    'mailto:a@example.com',
    'https://example.com/b',
  ])
})

const readOpen = (message: string) =>
  readArtifactFrameMessage({ nuphosArtifact: 'c', type: 'open', message }, 'c')

test('the app opens only an http(s) or mailto link of bounded length', () => {
  assert.equal(readOpen('https://example.com/a')?.type, 'open')
  assert.equal(readOpen('mailto:a@example.com')?.type, 'open')
  // eslint-disable-next-line no-script-url -- fixture, never run
  assert.equal(readOpen('javascript:void 0'), null)
  assert.equal(readOpen('file:///etc/hosts'), null)
  assert.equal(readOpen(`https://example.com/${'a'.repeat(ARTIFACT_LINK_MAX)}`), null)
})

const parse = (html: string) =>
  new new Window().DOMParser().parseFromString(html, 'text/html') as unknown as Document

const directives = (policy: string) =>
  new Map(
    policy.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/)

      return [name, values.join(' ')] as const
    }),
  )

test('the policy comes first, ahead of the bootstrap and the page', () => {
  const doc = artifactSrcDoc(
    '<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/x"></script></head><body><p id="x">hi</p></body></html>',
    'c',
  )
  const policy = doc.indexOf(`content="${ARTIFACT_CSP}"`)

  assert.ok(policy > 0)
  assert.ok(policy < doc.indexOf('x-dns-prefetch-control" content="off"'))
  assert.ok(doc.indexOf('x-dns-prefetch-control') < bootstrapAt(doc))
  assert.ok(bootstrapAt(doc) < doc.indexOf('cdn.jsdelivr.net/npm/x'))
  assert.ok(doc.indexOf('cdn.jsdelivr.net/npm/x') < doc.indexOf('<p id="x">'))
})

test('the page reaches the network only for scripts, styles and fonts from a few CDNs', () => {
  const policy = directives(ARTIFACT_CSP)
  const cdns = ARTIFACT_CDNS.join(' ')

  assert.equal(policy.get('default-src'), "'none'")
  assert.equal(policy.get('script-src'), `'unsafe-inline' 'unsafe-eval' ${cdns}`)
  assert.equal(policy.get('style-src'), `'unsafe-inline' ${cdns}`)
  assert.equal(policy.get('font-src'), `data: ${cdns}`)
  assert.equal(policy.get('img-src'), 'data: blob:')
  assert.equal(policy.get('media-src'), 'data: blob:')
  assert.equal(policy.get('connect-src'), "'none'")
  assert.equal(policy.get('frame-src'), "'none'")
  assert.equal(policy.get('form-action'), "'none'")
  assert.equal(policy.get('base-uri'), "'none'")
  for (const cdn of ARTIFACT_CDNS) assert.match(cdn, /^https:\/\/[a-z.]+$/)
  assert.doesNotMatch(ARTIFACT_CSP, /\*|\bhttps?:(?!\/\/)/)
})

test('resource hints are removed; stylesheets, icons and scripts stay', () => {
  const page =
    '<!doctype html><html><head>' +
    '<link rel="preconnect" href="https://a.test">' +
    '<link rel="DNS-Prefetch" href="//b.test">' +
    '<link rel="prefetch" href="https://c.test/x">' +
    '<link rel="preload" as="image" href="https://d.test/i.png">' +
    '<link rel="modulepreload" href="https://e.test/m.js">' +
    '<link rel="prerender" href="https://f.test/">' +
    '<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/x/1/x.css">' +
    '<link rel="icon" href="data:,">' +
    '<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>' +
    '</head><body><canvas id="c"></canvas></body></html>'
  const doc = artifactSrcDoc(page, 'c', parse)

  for (const host of ['a.test', 'b.test', 'c.test', 'd.test', 'e.test', 'f.test'])
    assert.doesNotMatch(doc, new RegExp(host.replace('.', '\\.')), host)
  assert.match(
    doc,
    /<link rel="stylesheet" href="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/x\/1\/x\.css">/,
  )
  assert.match(doc, /<link rel="icon" href="data:,">/)
  assert.match(doc, /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/chart\.js"><\/script>/)
  assert.match(doc, /<canvas id="c"><\/canvas>/)
})

test('a page without resource hints is kept exactly as written', () => {
  const page =
    '<!DOCTYPE html><html><head><link rel="stylesheet" href="https://unpkg.com/x.css"></head>' +
    '<body><a href="#top">link</a><script>var s = "<link rel=preconnect>"</script></body></html>'

  assert.ok(artifactSrcDoc(page, 'c', parse).endsWith(page))
})

test('every sandboxed document locks frames before any other script', () => {
  const page = '<script>var page=1</script>'
  const docs = {
    artifact: artifactSrcDoc(page, 'c'),
    visualization: visualizeSrcDoc(page, 'c', { theme: 'light', vars: {} }),
    teamBoard: teamBoardSrcDoc(page, 'n'),
  }

  for (const [name, doc] of Object.entries(docs)) {
    const first = doc.indexOf('<script>')

    assert.equal(doc.indexOf(SANDBOX_HARDENING), first + '<script>'.length, name)
    assert.equal(doc.split(SANDBOX_HARDENING).length, 2, name)
  }
})
