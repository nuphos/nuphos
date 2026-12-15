import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { memberPresenceNote, presenceMessage } from './presenceReason'

import type { OfflinePresence } from './presenceReason'

const offline = (reason: OfflinePresence['reason'], message?: string): OfflinePresence => ({
  state: 'offline',
  reason,
  ...(message ? { message } : {}),
})

test('an offline Bot reads as the backend words it, as is', () => {
  assert.equal(
    presenceMessage(offline('computer_offline', 'このコンピューターはオフラインです。')),
    'このコンピューターはオフラインです。',
  )
})

test('an older backend that sends no sentence still gets one', () => {
  assert.equal(presenceMessage(offline('runtime_disabled')), 'This Bot can’t reply right now.')
})

const outOfUsage = (resetsAt: string): OfflinePresence => ({
  ...offline('usage_limit', 'This Bot ran out of usage.'),
  resetsAt,
})

test('a Bot out of usage also says when it can reply again, while that is still ahead', () => {
  const now = new Date('2026-12-15T10:00:00.000Z')

  assert.equal(
    presenceMessage(outOfUsage('2026-12-15T13:20:00.000Z'), now),
    'This Bot ran out of usage. It can reply again in 3h 20m.',
  )
  assert.equal(
    presenceMessage(outOfUsage('2026-12-15T09:00:00.000Z'), now),
    'This Bot ran out of usage.',
  )
})

test('only member Bots that cannot reply get a note in the member list', () => {
  const note = memberPresenceNote([
    { sessionId: 'a', title: 'Atlas', ownerId: 'me', presence: { state: 'busy' } },
    {
      sessionId: 's',
      title: 'Scribe',
      ownerId: 'o',
      presence: offline('sign_in_required', 'This Bot is signed out on its computer.'),
    },
  ])

  assert.equal(note({ id: 'a' }), undefined)
  assert.equal(note({ id: 'person' }), undefined)
  assert.equal(note({ id: 's' }), 'This Bot is signed out on its computer.')
})
