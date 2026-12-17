import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePushNotify } from '@/lib/test/doubles/push-notify'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type { AgentConversation } from './db'
import type * as dbActual from '@/lib/db'

let memory = portabilityDb()
const nudges: unknown[] = []

useDb({ db: () => memory })
useIdentity({
  getTeamMembers: async () => [],
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
usePushNotify({
  notifyNudge: (_users, push) => {
    nudges.push(push)
  },
})

const { notePost } = await import('./mentions')

const channel = (extra: Partial<AgentConversation> = {}) =>
  ({
    sessionId: 'chat',
    userId: 'owner',
    teamId: 'team',
    kind: 'channel',
    title: 'chat',
    watcherIds: ['owner'],
    ...extra,
  }) as AgentConversation & { teamId: string }
const post = {
  id: 'post',
  text: 'hello',
  metadata: {
    version: 1,
    sender: { type: 'agent', id: 'bot-a', displayName: 'A' },
    source: 'nuphos',
    sentAt: new Date().toISOString(),
  },
} as never

beforeEach(() => {
  memory = portabilityDb()
  nudges.length = 0
})

test('a Bot posting in a Bot DM does not push its owner, a Bot posting in a group does', async () => {
  await notePost(channel({ botToBot: true, agentSessionIds: ['bot-a', 'bot-b'] }), post, true)
  expect(nudges).toHaveLength(0)

  await notePost(channel({ group: true, agentSessionIds: ['bot-a', 'bot-b'] }), post, true)
  expect(nudges).toHaveLength(1)
})
