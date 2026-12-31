import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePushNotify } from '@/lib/test/doubles/push-notify'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { agentConversations } from './db'
import { inviteToConversation } from './mentions'

import type { AgentConversation } from './db'
import type { notifyNudge } from '@/lib/push/notify'

type Push = Parameters<typeof notifyNudge>[1]

let memory = portabilityDb()
let pushes: (Push & { users: string[] })[] = []
let pushFails = false

useDb({ db: () => memory })
useIdentity({
  getTeamMembers: async () =>
    [
      { id: 'owner', name: 'Owner' },
      { id: 'mei', name: 'Mei Chen' },
      { id: 'lin', name: 'Lin' },
    ] as never,
  getTeamMembership: async () => ({ role: 'MEMBER' }) as never,
})
usePushNotify({
  notifyNudge: (users, push) => {
    if (pushFails) throw new Error('Push unavailable')
    pushes.push({ users, ...push })
  },
})

const seed = async (extra: Partial<AgentConversation> = {}) => {
  await agentConversations().insertOne({
    sessionId: 'chat',
    userId: 'owner',
    teamId: 'team',
    kind: 'channel',
    group: true,
    title: 'Release',
    ...extra,
  } as never)
}
const invite = (...ids: string[]) => inviteToConversation('team', 'chat', 'owner', ids)
const titles = () => pushes.map(({ users, title }) => [users, title])

beforeEach(() => {
  memory = portabilityDb()
  pushes = []
  pushFails = false
})

test('an invite pushes the person added, in the words their desktop uses', async () => {
  await seed()
  await invite('mei')

  expect(pushes).toEqual([
    {
      users: ['mei'],
      sessionId: 'chat',
      teamId: 'team',
      title: 'Owner invited you to Release',
      body: '',
      invite: true,
    },
  ])
})

test('only people who were not in it before get a push', async () => {
  await seed({ participantIds: ['mei'] })
  await invite('mei', 'owner', 'lin', 'lin')
  expect(titles()).toEqual([[['lin'], 'Owner invited you to Release']])

  await invite('mei', 'lin')
  expect(pushes).toHaveLength(1)
})

test('an unnamed chat is named after everyone but the person told', async () => {
  await seed({ title: '' })
  await invite('mei', 'lin')

  expect(titles()).toEqual([
    [['mei'], 'Owner invited you to Lin, Owner'],
    [['lin'], 'Owner invited you to Mei Chen, Owner'],
  ])
})

test('an untitled Task is called by its first message, as in its other pushes', async () => {
  await seed({
    kind: undefined,
    group: undefined,
    title: undefined,
    firstMessage: 'Check the build',
  })
  await invite('mei')

  expect(titles()).toEqual([[['mei'], 'Owner invited you to Check the build']])
})

test('a push that fails does not fail the invite', async () => {
  await seed()
  pushFails = true

  expect((await invite('mei'))?.participantIds).toEqual(['mei'])
})
