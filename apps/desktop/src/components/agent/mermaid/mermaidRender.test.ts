import assert from 'node:assert/strict'
import test from 'node:test'

import { acceptsMermaidSource, MERMAID_SOURCE_MAX, parseSvgSize } from './mermaidRender.ts'

test('parseSvgSize reads viewBox dimensions including negatives and decimals', () => {
  assert.deepEqual(
    parseSvgSize('<svg viewBox="-8 -8 452.5 312.25" style="max-width: 452.5px;"></svg>'),
    { width: 452.5, height: 312.25 },
  )
  assert.deepEqual(parseSvgSize('<svg viewBox="0,0,800,400"></svg>'), {
    width: 800,
    height: 400,
  })
})

test('parseSvgSize falls back to numeric width/height and then default size', () => {
  assert.deepEqual(parseSvgSize('<svg width="520" height="240px"></svg>'), {
    width: 520,
    height: 240,
  })
  assert.deepEqual(parseSvgSize('<svg width="100%" height="auto"></svg>'), {
    width: 640,
    height: 360,
  })
  assert.deepEqual(parseSvgSize('<svg viewBox="0 0 0 100"></svg>'), {
    width: 640,
    height: 360,
  })
})

test('acceptsMermaidSource rejects empty or oversized input', () => {
  assert.equal(acceptsMermaidSource(''), false)
  assert.equal(acceptsMermaidSource('   \n\t '), false)
  assert.equal(acceptsMermaidSource('graph TD\nA-->B'), true)
  assert.equal(acceptsMermaidSource('a'.repeat(MERMAID_SOURCE_MAX)), true)
  assert.equal(acceptsMermaidSource('a'.repeat(MERMAID_SOURCE_MAX + 1)), false)
})
