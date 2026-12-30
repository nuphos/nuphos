import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mentionExcerpt } from './mentionExcerpt.ts'

const names = ['Jordan Lee', 'jordan@example.com']

test('a short message shows whole, with the mention set apart and its Markdown gone', () => {
  assert.deepEqual(mentionExcerpt('Hi @Jordan Lee, is **this** right?', names), {
    before: 'Hi ',
    mention: '@Jordan Lee',
    after: ', is this right?',
  })
})

test('a mention far into a message starts at its own sentence', () => {
  const text = `${'The first region moved over the weekend. '.repeat(4)}Before the last one, @Jordan Lee please confirm.`

  assert.deepEqual(mentionExcerpt(text, names), {
    before: '…Before the last one, ',
    mention: '@Jordan Lee',
    after: ' please confirm.',
  })
})

test('a mention far into one long sentence starts at a word near it', () => {
  const { before, mention } = mentionExcerpt(`${'alpha '.repeat(40)}@Jordan Lee ok?`, names)

  assert.equal(mention, '@Jordan Lee')
  assert.match(before, /^…alpha (alpha )+$/)
  assert.ok(before.length <= 62)
})

test('text without spaces is cut at its own sentence, or anywhere', () => {
  assert.equal(
    mentionExcerpt(`${'前面的說明很長。'.repeat(12)}請@Jordan Lee確認`, ['Jordan Lee確認']).before,
    '…請',
  )
  assert.equal(mentionExcerpt(`${'長'.repeat(100)}@Jordan Lee`, names).before.length, 61)
})

test('a longer name is not taken for the viewer, and a message without the name shows from its start', () => {
  const text = 'Ask @Jordan Leeson first'

  assert.deepEqual(mentionExcerpt(text, names), { before: text, mention: '', after: '' })
  assert.equal(mentionExcerpt('@JORDAN@example.com hi', names).mention, '@JORDAN@example.com')
})
