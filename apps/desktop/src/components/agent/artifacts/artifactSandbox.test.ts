import assert from 'node:assert/strict'
import test from 'node:test'

import { Window } from 'happy-dom'

import {
  artifactSrcDoc,
  parseArtifactClick,
  readArtifactFrameMessage,
  withArtifactHead,
} from './artifactSandbox.ts'

const bootstrapAt = (doc: string) => doc.indexOf('<base target="_blank">')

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
