import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

import {
  DERIVED_BOT_AVATARS,
  botAvatarLabel,
  botAvatarName,
  botAvatarUrl,
  derivedBotAvatar,
} from './botAvatars.ts'

Object.assign(globalThis, {
  window: { api: { apiUrlSync: () => 'https://api.example.test/v1' } },
})
const ORIGIN = 'https://api.example.test'
const FACES_DIR = new URL('../../../backend/src/lib/agent/bot-faces/', import.meta.url)
const faceFiles = readdirSync(FACES_DIR)
  .filter((f) => f.endsWith('.svg'))
  .sort()

test('Agent identities resolve consistently to one of the first 28 faces', () => {
  assert.equal(DERIVED_BOT_AVATARS.length, 28)
  const seen = new Set<string>()

  for (let i = 0; i < 1000; i++) {
    const id = `agent-${String(i)}`
    const url = botAvatarUrl(id)

    assert.equal(url, botAvatarUrl(id))
    assert.ok(DERIVED_BOT_AVATARS.some((name) => url.endsWith(name)))
    seen.add(url)
  }
  assert.equal(seen.size, 28)
  assert.equal(faceFiles.length, 30)
  for (const name of faceFiles) {
    const svg = readFileSync(new URL(name, FACES_DIR), 'utf8')

    assert.match(svg, /viewBox="0 0 256 256"/)
    assert.doesNotMatch(svg, /<image|<script|onload=|data:image/)
  }
})

// Swift reads this same fixture in apps/ios/tests/fixtures. Mobile still bundles its own copies.
test('Desktop, iOS and Android share the exact ID mapping and SVG bytes', () => {
  const fixtures = JSON.parse(
    readFileSync(new URL('../../../ios/tests/fixtures/bot-avatars.json', import.meta.url), 'utf8'),
  ) as { id: string; file: string }[]

  for (const { id, file } of fixtures) assert.equal(botAvatarUrl(id), `${ORIGIN}/bot-faces/${file}`)
  assert.equal(new Set(fixtures.map(({ file }) => file)).size, 28)
  for (const file of DERIVED_BOT_AVATARS) {
    const ios = new URL(
      `../../../ios/BotAvatars/BotAvatars.xcassets/bot-avatar-${file.slice(0, -4)}.imageset/${file}`,
      import.meta.url,
    )
    const android = new URL(
      `../../../android/app/src/main/assets/bot-avatars/${file}`,
      import.meta.url,
    )
    const backend = readFileSync(new URL(file, FACES_DIR))

    assert.deepEqual(readFileSync(ios), backend)
    assert.deepEqual(readFileSync(android), backend, file)
  }
})

// The fixture was recorded with 28 characters. It must keep passing as characters are appended.
test('existing Agents keep their face; an appended character is pickable but never a default', () => {
  const fixtures = JSON.parse(
    readFileSync(new URL('../../../ios/tests/fixtures/bot-avatars.json', import.meta.url), 'utf8'),
  ) as { id: string; file: string }[]
  const firstTwentyEight = new Set<string>(DERIVED_BOT_AVATARS)

  for (const { id, file } of fixtures) assert.equal(derivedBotAvatar(id), file, id)
  for (let i = 0; i < 1000; i++) {
    const file = derivedBotAvatar(`agent-${String(i)}`)

    assert.ok(firstTwentyEight.has(file))
    assert.notEqual(file, '29-amelia-earhart.svg')
  }
  assert.equal(
    botAvatarUrl('any-agent', '29-amelia-earhart'),
    `${ORIGIN}/bot-faces/29-amelia-earhart.svg`,
  )
})

test('a picked face is served by name, even one added as data; a malformed name falls back to the ID', () => {
  assert.equal(botAvatarUrl('any-agent', '05-rembrandt'), `${ORIGIN}/bot-faces/05-rembrandt.svg`)
  assert.equal(
    botAvatarUrl('any-agent', '99-from-the-future'),
    `${ORIGIN}/bot-faces/99-from-the-future.svg`,
  )
  assert.equal(botAvatarUrl('any-agent', '../etc/passwd'), botAvatarUrl('any-agent'))
  assert.equal(botAvatarUrl('any-agent', null), botAvatarUrl('any-agent'))
  for (const file of faceFiles) assert.match(botAvatarName(file), /^\d{2}-[a-z0-9-]{1,40}$/)
  assert.equal(botAvatarLabel('22-lady-with-an-ermine.svg'), 'Lady with an ermine')
  assert.equal(botAvatarLabel('03-mona-lisa.svg'), 'Mona Lisa')
  assert.equal(botAvatarLabel('10-van-gogh.svg'), 'Van Gogh')
  assert.equal(botAvatarLabel('29-amelia-earhart.svg'), 'Amelia Earhart')
  assert.equal(botAvatarName('29-amelia-earhart.svg'), '29-amelia-earhart')
})
