import assert from 'node:assert/strict'
import test from 'node:test'

import { MAX_CHUNK_CHARS, MAX_TOTAL_CHARS, toSpeakableText } from './speakableText.ts'

const cues = {
  codeBlock: '(code block)',
  table: '(table)',
  code: '(code)',
  link: '(link)',
  truncated: '(more on screen)',
}
const speak = (markdown: string) => toSpeakableText(markdown, cues)
const said = (markdown: string) => speak(markdown).chunks.join(' ')

test('Markdown marks are dropped and the words kept', () => {
  assert.equal(
    said('Use **bold**, _italic_ and ~~old~~ text. Keep NUPHOS_AGENT_HOME as is.'),
    'Use bold, italic and old text. Keep NUPHOS_AGENT_HOME as is.',
  )
})

test('headings and list items get a pause, in the script of their text', () => {
  assert.equal(
    said('# Summary\n\n- First point\n- Second point!\n1. 第一步\n'),
    'Summary. First point. Second point! 第一步。',
  )
})

test('a fenced code block is replaced by one cue, whatever its fence', () => {
  assert.equal(
    said('Run this:\n\n```bash\nkubectl get pods\n# not a heading\n```\n\nThen wait.'),
    'Run this: (code block) Then wait.',
  )
  assert.equal(said('Before\n~~~\nx = 1\n~~~\nAfter'), 'Before (code block) After')
})

test('an unclosed fence skips the rest instead of reading code', () => {
  assert.equal(said('Look:\n```\nconst a = 1\nconst b = 2'), 'Look: (code block)')
})

test('a table is replaced by one cue', () => {
  const markdown = [
    'Here are the nodes:',
    '',
    '| Node | CPU |',
    '|------|----:|',
    '| a    | 20% |',
    '| b    | 35% |',
    '',
    'All healthy.',
  ].join('\n')

  assert.equal(said(markdown), 'Here are the nodes: (table) All healthy.')
})

test('a line with pipes but no rule under it is read as text', () => {
  assert.equal(said('Use a | b to pipe'), 'Use a | b to pipe')
})

test('links read as their text, bare URLs as a cue, images not at all', () => {
  assert.equal(
    said('See [the docs](https://example.com/docs) or https://example.com/a?b=1. ![chart](c.png)'),
    'See the docs or (link) .',
  )
  assert.equal(
    said('Open <https://example.com> or www.example.com now'),
    'Open (link) or (link) now',
  )
})

test('short inline code is read, long inline code becomes a cue', () => {
  assert.equal(said('Run `ls -la` first.'), 'Run ls -la first.')
  assert.equal(
    said('Set `NUPHOS_TOKEN=abcdefghijklmnopqrstuvwxyz0123456789abcd` there.'),
    'Set (code) there.',
  )
})

test('emoji and HTML are dropped', () => {
  assert.equal(said('Done ✅ 🚀 👍🏽 👨‍👩‍👧 🇹🇼<br>Next <b>step</b>'), 'Done Next step')
})

test('the reply’s own words are kept apart from cues for language detection', () => {
  const result = speak('日本語の説明です。\n\n```\ncode\n```')

  assert.equal(result.plain, '日本語の説明です。')
  assert.deepEqual(result.chunks, ['日本語の説明です。 (code block)'])
})

test('no chunk is longer than the limit, and chunks split at sentence ends', () => {
  const sentence = 'This sentence is about forty-five chars long. '
  const result = speak(sentence.repeat(60))

  assert.ok(result.chunks.length > 1)
  for (const chunk of result.chunks) {
    assert.ok(chunk.length <= MAX_CHUNK_CHARS, `${chunk.length}`)
    assert.ok(chunk.endsWith('.'), chunk.slice(-20))
  }
  assert.equal(result.truncated, false)
})

test('CJK text without spaces is still split under the limit', () => {
  const result = speak('這是一段很長的中文說明。'.repeat(150))

  for (const chunk of result.chunks) assert.ok(chunk.length <= MAX_CHUNK_CHARS)
  assert.ok(result.chunks[0]?.endsWith('。'))
})

test('a very long reply is cut with a notice at the end', () => {
  const paragraph = `${'word '.repeat(150).trim()}.`
  const result = speak(Array.from({ length: 20 }, () => paragraph).join('\n\n'))
  const spoken = result.chunks.slice(0, -1).join(' ')

  assert.equal(result.truncated, true)
  assert.equal(result.chunks.at(-1), '(more on screen)')
  assert.ok(spoken.length <= MAX_TOTAL_CHARS + result.chunks.length, `${spoken.length}`)
})

test('a reply with nothing speakable gives no chunks', () => {
  assert.deepEqual(speak('🚀🎉').chunks, [])
  assert.deepEqual(speak('').chunks, [])
})
