import { expect, test } from 'bun:test'

import { UNLISTED_FIELDS } from '@/lib/agent/db/conversations-unlisted'
import { serializeConversation } from '@/routes/admin/helpers'

import { serializeConversationForViewer } from './conversation-view'

const conversation = {
  sessionId: 'conv-1',
  userId: 'owner',
  teamId: 'team-1',
  title: 'Release notes',
  personalHeld: { v: 1, accounts: ['key-1'] },
}

test.each(['owner', 'teammate'])('the %s is not sent the account record', (viewerId) => {
  const viewer = { id: viewerId, name: viewerId, email: '', avatarURL: '' }
  const sent = serializeConversationForViewer(
    conversation,
    viewer as never,
    new Map(),
    undefined,
    null,
  )

  expect(sent).toMatchObject({ sessionId: 'conv-1', title: 'Release notes' })
  expect(JSON.stringify(sent)).not.toMatch(/personalHeld|key-1/u)
})

test('the admin view leaves the account record out', () => {
  const { personalHeld: _personalHeld, ...rest } = conversation

  expect(serializeConversation(conversation)).toEqual(rest)
})

test('a list does not load the account record', () => {
  expect(UNLISTED_FIELDS).toHaveProperty('personalHeld', 0)
})
