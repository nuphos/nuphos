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
