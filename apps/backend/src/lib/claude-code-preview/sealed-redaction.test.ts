import { expect, spyOn, test } from 'bun:test'

import { messageWrites } from '@/lib/agent/db/transcript-message-writes'
import * as scan from '@/lib/secrets/scan-sync'

import { UNCHECKED } from './fail-closed-text'
import { redactStreamedUpdates } from './streamed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

// Random ciphertext that happens to spell a provider key shape.
const SPELLS_A_KEY = `e2e1.1.${'q7'.repeat(20)}-hf_${'Ab3d'.repeat(9)}-${'z9'.repeat(10)}`
// The same, as an answer recorded in a channel names the conversation it is sealed for.
const NAMED = `sealed-for:7b1c9a52-3d4e-4f60-8a71-92b3c4d5e6f7:${SPELLS_A_KEY}`
const TITLE = `sealed-for:name:${SPELLS_A_KEY}`
const KEY = `hf_${'Ab3d'.repeat(9)}`

function streamed(piece: string, sealed: boolean) {
  const seen: OpenAbSessionUpdate[] = []
  const live = redactStreamedUpdates(
    (update) => seen.push(update),
    () => sealed,
  )

  live.deliver({ kind: 'text', text: piece })
  live.deliver({ kind: 'agent', update: { kind: 'thought', text: piece } })
  live.flush()

  return JSON.stringify(seen)
}

async function stored(text: string, sealed: boolean) {
  const [write] = await messageWrites(
    {
      sessionId: 's',
      userId: 'u',
      messages: [{ id: 'm', role: 'assistant', parts: [{ type: 'text', text }] }],
    } as never,
    { attribution: new Map(), runtimeToolParts: [], storedAt: new Map(), now: new Date(), sealed },
  )

  return JSON.stringify(write?.updateOne.update.$set.parts)
}

test('an encrypted team keeps ciphertext whole, live and stored', async () => {
  expect(streamed(SPELLS_A_KEY, true).split(SPELLS_A_KEY)).toHaveLength(3)
  expect(await stored(SPELLS_A_KEY, true)).toContain(SPELLS_A_KEY)
  expect(await stored(NAMED, true)).toContain(NAMED)
  expect(await stored(TITLE, true)).toContain(TITLE)
})

test('a team without encryption redacts as before', async () => {
  expect(streamed(SPELLS_A_KEY, false)).not.toContain(KEY)
  expect(await stored(SPELLS_A_KEY, false)).not.toContain(KEY)
})

test('an encrypted team still redacts text that is not wholly ciphertext', async () => {
  const mixed = `${SPELLS_A_KEY} and ${KEY}`

  expect(streamed(mixed, true)).not.toContain(KEY)
  expect(await stored(mixed, true)).not.toContain(KEY)
})

test('an encrypted team still redacts a key where a conversation’s id goes', async () => {
  const text = `sealed-for:${KEY}:e2e1.1.${'A'.repeat(80)}`

  expect(streamed(text, true)).not.toContain(KEY)
  expect(await stored(text, true)).not.toContain(KEY)
})

test.each([
  ['text', 0],
  ['thought', 0],
  ['text', 1],
  ['thought', 1],
] as const)(
  'after a failed check, a sealed piece goes out and the %s after it stays away (check %i)',
  (kind, passes) => {
    const seen: string[] = []
    const live = redactStreamedUpdates(
      (update) => {
        if (update.kind === 'text') seen.push(update.text)
        else if (update.kind === 'agent' && update.update.kind === 'thought')
          seen.push(update.update.text)
      },
      () => true,
    )
    const send = (text: string) => {
      live.deliver(
        kind === 'text' ? { kind, text } : { kind: 'agent', update: { kind: 'thought', text } },
      )
    }
    const log = spyOn(console, 'error').mockImplementation(() => null)
    const failing = spyOn(scan, 'findTokenShapesSync')

    for (let i = 0; i < passes; i++) failing.mockImplementationOnce(() => [])
    failing.mockImplementationOnce(() => {
      throw new RangeError('too much')
    })

    try {
      send(`see ${KEY.slice(0, 12)}`)
      send(SPELLS_A_KEY)
      send(`${KEY.slice(12)} more`)
      live.deliver({ kind: 'complete' })
      send(`next ${KEY} turn`)
      live.flush()
    } finally {
      failing.mockRestore()
      log.mockRestore()
    }

    expect(seen.slice(0, 2)).toEqual([UNCHECKED, SPELLS_A_KEY])
    expect(seen.slice(2).join('')).toBe('next [REDACTED:huggingface] turn')
  },
)
