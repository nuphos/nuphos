import { expect, test } from 'bun:test'

import { messageWrites } from '@/lib/agent/db/transcript-message-writes'

import { redactStreamedUpdates } from './streamed-token-redaction'

import type { OpenAbSessionUpdate } from './openab-acp-updates'

// Random ciphertext that happens to spell a provider key shape.
const SPELLS_A_KEY = `e2e1.1.${'q7'.repeat(20)}-hf_${'Ab3d'.repeat(9)}-${'z9'.repeat(10)}`
// The same, as an answer recorded in a channel names the conversation it is sealed for.
const NAMED = `sealed-for:asker:${SPELLS_A_KEY}`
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
