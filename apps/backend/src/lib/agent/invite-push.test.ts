import { beforeEach, expect, test } from 'bun:test'

import { fcmMessage } from '@/lib/push/fcm'
import { createTurnNotifier } from '@/lib/push/notify'
import { useDb } from '@/lib/test/doubles/db'
import { useIdentity } from '@/lib/test/doubles/identity'
import { usePushNotify } from '@/lib/test/doubles/push-notify'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { agentConversations } from './db'
import { inviteToConversation } from './mentions'

import type { AgentConversation } from './db'
import type { PushDevice } from '@/lib/push/devices'
import type { FcmRequest } from '@/lib/push/fcm'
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
/** The pushes follow the invite's answer, so this gives them time to be sent. */
const invite = async (...ids: string[]) => {
  const conversation = await inviteToConversation('team', 'chat', 'owner', ids)

  await Bun.sleep(20)

  return conversation
}
const bodies = () => pushes.map(({ users, body }) => [users, body])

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
      title: 'Release',
      body: 'Owner invited you to Release',
      invite: true,
    },
  ])
})

const task = { kind: undefined, group: undefined, agentRuntime: 'claude-code' as const }

test.each([
  ['a group chat', {}, {}],
  ['a Task', task, { taskProvider: 'claude-code' }],
  ['a Bot', { ...task, avatar: '07-ada' }, { botAvatar: '07-ada', botProvider: 'claude-code' }],
])("%s's invite reaches Android with the sentence in its body", async (_, extra, identity) => {
  await seed(extra)
  await invite('mei')
  const requests: FcmRequest[] = []
  const notifier = createTurnNotifier({
    credentials: () => null,
    fcmProject: () => 'nuphos-android',
    sendFcm: async (_project, request) => {
      requests.push(request)

      return { status: 200, deadToken: false }
    },
    devices: {
      register: async () => {},
      unregister: async () => {},
      removeToken: async () => {},
      listForUser: async (userId) => [
        {
          token: 'fcm',
          deviceId: 'phone',
          userId,
          platform: 'android',
          environment: 'production',
          projectId: 'nuphos-android',
        } as PushDevice,
      ],
    },
    send: async () => ({ status: 200 }),
    conversation: async () => await agentConversations().findOne({ sessionId: 'chat' }),
    proposedPlanNumber: async () => null,
    unreadCount: async () => 1,
    canRead: async () => true,
    schedule: () => {},
    now: () => 100_000,
  })

  for (const { users, ...push } of pushes) await notifier.nudge(users[0] ?? '', push)

  // Installed apps show a group chat's body under "Nuphos", and a Task's or Bot's under its title.
  expect(requests.map((request) => fcmMessage(request).message.data)).toEqual([
    {
      accountId: 'mei',
      teamId: 'team',
      sessionId: 'chat',
      title: 'Release',
      body: 'Owner invited you to Release',
      badge: '1',
      ...identity,
    },
  ])
})

test('only people who were not in it before get a push', async () => {
  await seed({ participantIds: ['mei'] })
  await invite('mei', 'owner', 'lin', 'lin')
  expect(bodies()).toEqual([[['lin'], 'Owner invited you to Release']])

  await invite('mei', 'lin')
  expect(pushes).toHaveLength(1)
})

test('an unnamed chat is named after everyone but the person told', async () => {
  await seed({ title: '' })
  await invite('mei', 'lin')

  expect(bodies()).toEqual([
    [['mei'], 'Owner invited you to Lin, Owner'],
    [['lin'], 'Owner invited you to Mei Chen, Owner'],
  ])
})

test('a long name is cut short', async () => {
  await seed({ title: 'a'.repeat(100) })
  await invite('mei')

  const name = `${'a'.repeat(60)}…`

  expect(pushes).toMatchObject([{ title: name, body: `Owner invited you to ${name}` }])
})

test('an untitled Task is called by its first message, as in its other pushes', async () => {
  await seed({
    kind: undefined,
    group: undefined,
    title: undefined,
    firstMessage: 'Check the build',
  })
  await invite('mei')

  expect(bodies()).toEqual([[['mei'], 'Owner invited you to Check the build']])
})

test('a push that fails does not fail the invite', async () => {
  await seed()
  pushFails = true

  expect((await invite('mei'))?.participantIds).toEqual(['mei'])
})
