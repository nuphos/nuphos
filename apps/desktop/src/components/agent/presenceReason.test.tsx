import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { memberPresenceNote, presenceNextStep, presenceReason } from './presenceReason'

import type { OfflinePresence } from './presenceReason'

const offline = (reason: OfflinePresence['reason'], resetsAt?: string): OfflinePresence => ({
  state: 'offline',
  reason,
  ...(resetsAt ? { resetsAt } : {}),
})

test('every offline reason has its own plain words and a next step', () => {
  const reasons = [
    'owner_removed',
    'runtime_deleted',
    'runtime_disabled',
    'computer_offline',
    'sign_in_required',
    'usage_limit',
  ] as const
  const said = new Set(reasons.map((reason) => presenceReason(offline(reason))))

  assert.equal(said.size, reasons.length)
  for (const reason of reasons) {
    assert.ok(presenceNextStep(offline(reason), { owner: true }))
    assert.ok(presenceNextStep(offline(reason), { owner: false }))
  }
})

test('the owner is told the fix, anyone else whom to ask', () => {
  const out = offline('runtime_disabled')

  assert.equal(presenceNextStep(out, { owner: true }), 'Switch this Bot to another runtime.')
  assert.equal(
    presenceNextStep(out, { owner: false, ownerName: 'Olga' }),
    'Ask Olga to switch this Bot to another runtime.',
  )
  assert.equal(presenceNextStep(out, { owner: false }), 'Ask the Bot’s owner to fix this.')
  assert.equal(
    presenceNextStep(offline('owner_removed'), { owner: false, ownerName: 'Olga' }),
    'It needs a new owner before it can reply.',
  )
})

test('out of usage says when it resets', () => {
  const soon = new Date(Date.now() + 90 * 60_000).toISOString()

  assert.match(
    presenceNextStep(offline('usage_limit', soon), { owner: false }),
    /^It can reply again in 1h 30m\.$/,
  )
  assert.equal(
    presenceNextStep(offline('usage_limit'), { owner: false }),
    'It can reply again once its usage resets.',
  )
})

test('only member Bots that cannot reply get a note in the member list', () => {
  const note = memberPresenceNote(
    [
      { sessionId: 'a', title: 'Atlas', ownerId: 'me', presence: { state: 'busy' } },
      { sessionId: 's', title: 'Scribe', ownerId: 'o', presence: offline('sign_in_required') },
    ],
    'me',
    null,
    [{ id: 'o', name: 'Olga' }],
  )

  assert.equal(note({ id: 'a' }), undefined)
  assert.equal(note({ id: 'person' }), undefined)
  assert.equal(
    note({ id: 's' }),
    'This Bot is signed out on its computer. Ask Olga to sign this Bot in again.',
  )
})
