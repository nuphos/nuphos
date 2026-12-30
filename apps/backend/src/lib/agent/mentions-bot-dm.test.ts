import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePushNotify } from '@/lib/test/doubles/push-notify'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import type { AgentConversation } from './db'
import type * as dbActual from '@/lib/db'

let memory = portabilityDb()
const nudges: { users: string[]; title?: string; body?: string; mention?: boolean }[] = []
// Fictional.
const KEY = `ghp_${'abcDEF123456'.repeat(3)}`

useDb({ db: () => memory })
useIdentity({
  getTeamMembers: async () => [],
  getTeamMembership: async () => ({ role: 'MEMBER' }),
})
usePushNotify({
  notifyNudge: (users, push) => {
    nudges.push({ users, ...push })
  },
})

const { noteMentions, notePost } = await import('./mentions')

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

test('a Bot post that mentions a watcher pushes them once, as a mention', async () => {
  const group = channel({
    group: true,
    agentSessionIds: ['bot-a', 'bot-b'],
    participantIds: ['mei'],
    watcherIds: ['owner', 'mei'],
  })
  const { metadata } = post as { metadata: object }
  const mentions = [{ id: 'owner', displayName: 'Owner' }]

  await notePost(group, { ...(post as object), metadata: { ...metadata, mentions } } as never, true)

  expect(nudges.map(({ users, mention }) => ({ users, mention }))).toEqual([
    { users: ['owner'], mention: true },
    { users: ['mei'], mention: undefined },
  ])
})

test('a push for a post shows a key redacted, one that the preview would cut too', async () => {
  const group = channel({ group: true, agentSessionIds: ['bot-a', 'bot-b'] })
  const say = (text: string) => notePost(group, { ...(post as object), text } as never, true)

  await say(`rotated: \`${KEY}\` done`)
  await say(`${'x '.repeat(70)}${KEY}`)

  expect(nudges[0]?.body).toBe('rotated: REDACTED:github-token done')
  expect(nudges).toHaveLength(2)
  expect(nudges[1]?.body).not.toContain('ghp_')
})

test('a mention push shows a key redacted, one that the preview would cut too', async () => {
  const chat = channel({ kind: undefined })
  const mention = (text: string) =>
    noteMentions(chat, {
      id: 'message',
      text,
      metadata: {
        version: 1,
        sender: { type: 'user', id: 'teammate', displayName: 'Teammate' },
        source: 'nuphos',
        sentAt: new Date().toISOString(),
        mentions: [{ id: 'owner', displayName: 'Owner' }],
      },
    } as never)

  await mention(`the key is ${KEY} ok`)
  await mention(`${'x'.repeat(160)} ${KEY}`)

  expect(nudges[0]?.body).toBe('the key is [REDACTED:github-token] ok')
  expect(nudges).toHaveLength(2)
  expect(nudges[1]?.body).not.toContain('ghp_')
})
