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
