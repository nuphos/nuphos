// In an end-to-end encrypted team a question card's words are names its agent's computer sealed
// (nuphos/nuphos#7147): plaintext is refused before a card is opened or changed.
import { beforeEach, expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { shownText } from '@/lib/secrets/shown-text'
import { useDb } from '@/lib/test/doubles/db'
import { useRedis } from '@/lib/test/doubles/redis'

import type { PreviewToolContext } from '../preview-tool-context'
import type { EncryptionState } from '@/lib/identity/encryption'

let state: EncryptionState = 'off'
const updates: string[] = []

useRedis({ redisEnabled: () => false, withRedis: async () => null })
useDb({
  db: () => ({
    collection: () => ({
      findOne: async (filter?: { bypass?: boolean }) =>
        filter?.bypass ? null : { encryption: { state } },
      find: () => ({ toArray: async () => [], sort: () => ({ toArray: async () => [] }) }),
      updateOne: async (...args: unknown[]) => {
        updates.push(JSON.stringify(args))

        return { matchedCount: 1 }
      },
    }),
  }),
})
const { decisionToolModule } = await import('./decisions')

const ctx = { userId: 'u', teamId: new ObjectId().toHexString(), sessionId: 's', localTools: true }
const call = async (name: string, args: object) =>
  JSON.stringify(
    await decisionToolModule({
      publish: async () => {},
      runStreamId: async () => undefined,
    }).handlers(ctx as PreviewToolContext)[name]!({ ...args }),
  )
// Split, or a scan of this file takes it for a key.
const KEY_SHAPE = ['-sk', 'Ab3'.repeat(12)].join('-')
/** A name as long as `text` sealed: the more it says, the longer. */
const name = (text: string) =>
  `sealed-for:name:e2e1.1.${Buffer.from(text.padEnd(60)).toString('base64url')}`
const card = {
  label: 'Ask',
  category: 'preference',
  question: name('Where?'),
  body: name('Both are open.'),
  options: [name('Here'), name('There')],
}
const several = {
  ...card,
  options: undefined,
  questions: [
    { question: name('One?'), options: [name('a'), name('b')] },
    { question: name('Two?') },
  ],
}

beforeEach(() => {
  updates.length = 0
  state = 'on'
})

test.each([
  ['question', { ...card, question: 'Where?' }],
  ['body', { ...card, body: 'words' }],
  ['option', { ...card, options: [name('Here'), 'There'] }],
  ['one of several', { ...several, questions: [several.questions[0], { question: 'Two?' }] }],
  [
    'field',
    {
      label: 'Ask',
      category: 'credential',
      question: card.question,
      secretName: 'CLINIC',
      site: 'example.com',
      fields: [{ name: 'BIRTH', label: 'Date of birth' }],
    },
  ],
])('a card with a plaintext %s opens in no encrypted team', async (_what, args) => {
  for (state of ['enabling', 'on'] as const)
    expect(await call('request_user_decision', args)).toContain('end-to-end encrypted')
  expect(updates).toEqual([])
})

test('a card with sealed words is kept as it came', async () => {
  const body = name('b'.repeat(8_000))

  expect(await call('request_user_decision', { ...card, body })).not.toContain('"isError":true')
  expect(updates.join()).toContain(body)
  updates.length = 0
  // An app that opens the names draws the questions itself, so the body stays as sealed.
  expect(await call('request_user_decision', several)).not.toContain('"isError":true')
  expect(updates.join()).toContain(`"body":"${several.body}"`)
})

test('sealed words that look like a key by chance are kept whole, in an encrypted team only', async () => {
  const words = ['question', 'body', 'option', 'one', 'two', 'pick', 'field'].map(
    (word) => name(word) + KEY_SHAPE,
  )
  const [question, body, option, one, two, pick, label] = words

  expect(await shownText(body!)).toContain('[REDACTED')
  for (state of ['off', 'enabling', 'on'] as const) {
    updates.length = 0
    await call('request_user_decision', {
      ...card,
      question,
      body,
      options: [option, card.options[1]],
    })
    await call('request_user_decision', {
      ...several,
      questions: [{ question: one, options: [pick, name('b')] }, { question: two }],
    })
    await call('request_user_decision', {
      label: 'Ask',
      category: 'credential',
      question,
      secretName: 'CLINIC',
      site: 'example.com',
      fields: [{ name: 'BIRTH', label }],
    })
    await call('update_user_decision', { requestId: 'q', label: 'Fix', question })
    expect(updates).toHaveLength(4)
    for (const update of updates)
      expect([state, update.includes('[REDACTED'), update.includes(KEY_SHAPE)]).toEqual([
        state,
        state === 'off',
        state !== 'off',
      ])
    if (state !== 'off') for (const word of words) expect(updates.join()).toContain(word)
  }
})

test('a change to an open card is held to the same', async () => {
  expect(
    await call('update_user_decision', { requestId: 'q', label: 'Fix', body: 'words' }),
  ).toContain('end-to-end encrypted')
  expect(updates).toEqual([])
  expect(
    await call('update_user_decision', { requestId: 'q', label: 'Fix', body: card.body }),
  ).toContain('No open question')
  state = 'off'
  expect(
    await call('update_user_decision', { requestId: 'q', label: 'Fix', body: 'words' }),
  ).toContain('No open question')
})

test('plain words keep their limits, and sealed ones have some too', async () => {
  state = 'off'
  for (const args of [
    { ...card, question: 'x'.repeat(65) },
    { ...card, body: 'x'.repeat(8_001) },
    { ...card, options: ['x'.repeat(301), 'b'] },
    { ...card, body: name('b'.repeat(40_000)) },
  ])
    expect(await call('request_user_decision', args)).toContain('"isError":true')
  expect(updates).toEqual([])
})
