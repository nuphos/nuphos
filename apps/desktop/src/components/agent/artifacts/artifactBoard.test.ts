import assert from 'node:assert/strict'
import test from 'node:test'

import { boardFromArtifact, MAX_BOARD_HTML } from './artifactBoard.ts'

import type { ArtifactVersion } from './artifactPayload.ts'

const version = (title: string, content: string): ArtifactVersion => ({
  artifactId: 'a1',
  toolCallId: 'call-1',
  version: 1,
  kind: 'html',
  title,
  content,
})

test('an artifact becomes a Board with its title and page', () => {
  assert.deepEqual(boardFromArtifact(version(' Q3 plan ', '<h1>Q3</h1>')), {
    title: 'Q3 plan',
    html: '<h1>Q3</h1>',
  })
})

test('a long title is shortened to what the API accepts', () => {
  assert.equal(boardFromArtifact(version('x'.repeat(300), '<p></p>'))?.title.length, 200)
})

test('a blank title falls back to a name the API accepts', () => {
  assert.equal(boardFromArtifact(version('  ', '<p></p>'))?.title, 'Untitled')
})

test('a page over the limit is refused instead of truncated', () => {
  assert.equal(boardFromArtifact(version('Big', 'x'.repeat(MAX_BOARD_HTML + 1))), null)
  assert.notEqual(boardFromArtifact(version('Edge', 'x'.repeat(MAX_BOARD_HTML))), null)
})
