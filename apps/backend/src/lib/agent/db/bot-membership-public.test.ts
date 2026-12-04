import { beforeEach, expect, test } from 'bun:test'

import { useDb } from '@/lib/test/doubles/db'
import { portabilityDb } from '@/lib/test/runtime-portability-db'

import { setBotPublic } from './bot-membership'
import { agentConversations } from './shared'

import type * as dbActual from '@/lib/db'

let memory = portabilityDb()

useDb({ db: (() => memory) as unknown as typeof dbActual.db })

async function seed(sessionId: string, extra: Record<string, unknown> = {}) {
  await agentConversations().insertOne({
    _id: sessionId as never,
    sessionId,
    userId: 'owner',
    teamId: 'team',
    title: sessionId,
    firstMessage: '',
    messageCount: 0,
    createdAt: new Date(),
    lastActiveAt: new Date(),
    ...extra,
  })
}

const visibility = async (sessionId: string) =>
  (await agentConversations().findOne({ sessionId }))?.public

beforeEach(async () => {
  memory = portabilityDb()
  await seed('bot', { avatar: '07-ada' })
  await seed('task')
})

test('only its owner makes a Bot public or private again', async () => {
  expect(await setBotPublic('bot', 'owner', 'team', true)).toBe(true)
  expect(await visibility('bot')).toBe(true)
  expect(await setBotPublic('bot', 'someone-else', 'team', false)).toBe(false)
  expect(await setBotPublic('bot', 'owner', 'other-team', false)).toBe(false)
  expect(await visibility('bot')).toBe(true)
  expect(await setBotPublic('bot', 'owner', 'team', false)).toBe(true)
  expect(await visibility('bot')).toBeUndefined()
})

test('a Task has nothing to make public', async () => {
  expect(await setBotPublic('task', 'owner', 'team', true)).toBe(false)
  expect(await visibility('task')).toBeUndefined()
})
