import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'

import { emojiLocale, toEmojiData } from './emojiData.ts'

const require = createRequire(import.meta.url)
const read = (file: string) => JSON.parse(readFileSync(require.resolve(file), 'utf8'))

test('every app locale names emoji in a bundled emojibase locale', () => {
  assert.equal(emojiLocale('en'), 'en')
  // Emojibase has no Indonesian names.
  assert.equal(emojiLocale('id'), 'en')
  assert.equal(emojiLocale('zh-TW'), 'zh-hant')
  assert.equal(emojiLocale('zh-CN'), 'zh')
  assert.equal(emojiLocale('ja'), 'ja')
})

test('emojibase data is shaped as the picker takes it, without skin tone choices', () => {
  const data = toEmojiData(
    'en',
    read('emojibase-data/en/data.json'),
    read('emojibase-data/en/messages.json'),
  )
  const thumbs = data.emojis.find((emoji) => emoji.emoji === '👍')
  const flag = data.emojis.find((emoji) => emoji.emoji === '🇹🇼')

  assert.equal(data.locale, 'en')
  assert.ok(!data.categories.some((category) => category.label === 'Component'))
  assert.equal(data.categories[0]?.label, 'Smileys & emotion')
  assert.equal(thumbs?.label, 'Thumbs up')
  assert.ok(thumbs?.tags.includes('like'))
  assert.ok(!('skins' in (thumbs ?? {})))
  assert.equal(flag?.countryFlag, true)
  assert.equal(thumbs?.countryFlag, undefined)
  assert.ok(data.emojis.length > 1800)
})

test('the picker offers only emoji the backend accepts as a reaction', () => {
  // The backend's check, from normalizeReactionEmoji in apps/backend/src/lib/agent/db/message-reactions.ts.
  const rgi = /^\p{RGI_Emoji}$/v
  const accepted = (emoji: string) => rgi.test(emoji) || rgi.test(`${emoji}️`)
  const offered = new Set(
    toEmojiData(
      'en',
      read('emojibase-data/en/data.json'),
      read('emojibase-data/en/messages.json'),
    ).emojis.map((emoji) => emoji.emoji),
  )

  assert.deepEqual(
    [...offered].filter((emoji) => !accepted(emoji)),
    [],
  )
  // Emoji 18, which the backend refuses, is left out; Emoji 17 stays.
  for (const emoji of ['🫫', '🫹', '🫺', '🫌', '🫝', '🛙', '🪋', '🪌', '🪍'])
    assert.ok(!offered.has(emoji), emoji)
  assert.ok(offered.has('🫪'))
})
