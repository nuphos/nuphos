import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Window } from 'happy-dom'

import { ARTIFACT_CSP } from '../artifacts/artifactSandbox.ts'

import {
  VISUALIZE_FRAME_SANDBOX,
  VISUALIZE_MAX_HEIGHT,
  VISUALIZE_PROMPT_MAX,
  clampVisualizeHeight,
  hasVisualizeFence,
  readVisualizeMessage,
  visualizeSrcDoc,
  visualizeTitle,
} from './visualizeSandbox.ts'

const theme = { theme: 'dark' as const, vars: { '--nuphos-text': 'rgb(1, 2, 3)' } }

test('the frame runs scripts and nothing else: no popups, same-origin, forms or top navigation', () => {
  assert.equal(VISUALIZE_FRAME_SANDBOX, 'allow-scripts')
})

test('the CSP comes before the page and keeps it off the network', () => {
  const doc = visualizeSrcDoc(
    '<div id="x">hi</div><script>fetch("https://e.x")</script>',
    'c1',
    theme,
  )
  const csp = doc.indexOf('Content-Security-Policy')

  assert.ok(csp > 0 && csp < doc.indexOf('<div id="x">'))
  assert.match(doc, /connect-src 'none'/)
  assert.match(doc, /script-src 'unsafe-inline' 'unsafe-eval' https:\/\/cdn\.jsdelivr\.net/)
  assert.match(doc, /img-src data: blob:;/)
  assert.match(doc, /:root\{color-scheme:dark;overflow-y:hidden;--nuphos-text:rgb\(1, 2, 3\)\}/)
  assert.match(doc, /window\.nuphos=api/)
})

test('a full document keeps its own head, after ours', () => {
  const doc = visualizeSrcDoc(
    '<!doctype html><html><head><title>t</title></head><body>b</body></html>',
    'c',
    theme,
  )

  assert.ok(doc.indexOf('Content-Security-Policy') < doc.indexOf('<title>t</title>'))
})

test('DNS prefetching is off before the page', () => {
  const doc = visualizeSrcDoc('<a href="https://e.x">x</a>', 'c', theme)

  assert.ok(doc.indexOf('x-dns-prefetch-control" content="off"') < doc.indexOf('<a href'))
})

const readLink = (text: string) =>
  readVisualizeMessage({ nuphosVisualize: 'c', type: 'open', text }, 'c')

test('a link is opened only as an http(s) or mailto URL', () => {
  assert.deepEqual(readLink('https://e.x/a'), { type: 'open', text: 'https://e.x/a' })
  assert.deepEqual(readLink('mailto:a@e.x'), { type: 'open', text: 'mailto:a@e.x' })
  for (const text of [
    ['java', 'script:alert(1)'].join(''),
    'file:///etc/passwd',
    'nuphos://x',
    `https://e.x/${'a'.repeat(2048)}`,
  ])
    assert.equal(readLink(text), null, text.slice(0, 30))
})

test('theme variables cannot break out of the style block', () => {
  const doc = visualizeSrcDoc('x', 'c', {
    theme: 'light',
    vars: { '--ok': 'red', '--bad': 'red}</style><script>', 'not-a-var': 'x' },
  })

  assert.match(doc, /--ok:red/)
  assert.doesNotMatch(doc, /--bad|not-a-var/)
})

test('only messages on the frame channel, of a known kind and length, are read', () => {
  assert.deepEqual(
    readVisualizeMessage({ nuphosVisualize: 'c', type: 'send', text: ' hi ' }, 'c'),
    {
      type: 'send',
      text: 'hi',
    },
  )
  assert.deepEqual(
    readVisualizeMessage({ nuphosVisualize: 'c', type: 'height', text: '320' }, 'c'),
    {
      type: 'height',
      height: 320,
    },
  )
  assert.equal(
    readVisualizeMessage({ nuphosVisualize: 'other', type: 'send', text: 'x' }, 'c'),
    null,
  )
  assert.equal(readVisualizeMessage({ nuphosVisualize: 'c', type: 'eval', text: 'x' }, 'c'), null)
  assert.equal(
    readVisualizeMessage({ nuphosVisualize: 'c', type: 'insert', text: '  ' }, 'c'),
    null,
  )
  const long = 'x'.repeat(VISUALIZE_PROMPT_MAX + 1)

  assert.equal(readVisualizeMessage({ nuphosVisualize: 'c', type: 'send', text: long }, 'c'), null)
  assert.equal(readVisualizeMessage('send', 'c'), null)
})

test('the height is clamped to the cap', () => {
  assert.equal(clampVisualizeHeight(5000), VISUALIZE_MAX_HEIGHT)
  assert.equal(clampVisualizeHeight(0), 48)
  assert.equal(clampVisualizeHeight(200.2), 201)
})

test('the fence meta names the visualization', () => {
  assert.equal(visualizeTitle('title="Weekly signups"'), 'Weekly signups')
  assert.equal(visualizeTitle("title='A'"), 'A')
  assert.equal(visualizeTitle(undefined), null)
})

test('a message with a visualize fence is told apart', () => {
  assert.equal(hasVisualizeFence('See:\n```nuphos-visualize title="A"\n<b>x</b>\n```'), true)
  assert.equal(hasVisualizeFence('  ~~~~ Visualize\n<i></i>\n~~~~'), true)
  assert.equal(hasVisualizeFence('```html\n<b>x</b>\n```'), false)
  assert.equal(hasVisualizeFence('use ```nuphos-visualize inline'), false)
})

test('the frame never shows an empty scrollbar and measures overflow', () => {
  const doc = visualizeSrcDoc('<p>x</p>', 'c', { theme: 'light', vars: {} })

  assert.match(doc, /:root\{[^}]*overflow-y:hidden/)
  assert.match(doc, /scrollHeight/)
})

test('a page whose own tags carry a ">" in a quoted value keeps our head first', () => {
  for (const page of ["<html a='>'><body>x", "<html><head a='>'></head><body>x"]) {
    const document = new Window().document

    document.write(visualizeSrcDoc(page, 'c', theme))
    assert.ok(document.head.querySelector('meta[http-equiv="Content-Security-Policy"]'), page)
  }
})

test('a visualization runs under the same policy as an artifact', () => {
  const doc = visualizeSrcDoc('<p>x</p>', 'c', theme)

  assert.ok(doc.includes(`content="${ARTIFACT_CSP}"`))
})
