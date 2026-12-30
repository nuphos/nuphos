import { beforeEach, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { useDeliverWaitingAnswers } from '@/lib/test/doubles/deliver-waiting-answers'
import { useSessionConfig } from '@/lib/test/doubles/session-config'
import { useTeamScope } from '@/lib/test/doubles/team-scope'

const woken: string[] = []

useDeliverWaitingAnswers({
  wakeWhereReplyFailed: async (sessionId) => {
    woken.push(sessionId)
  },
})
useSessionConfig({ conversationSessionConfig: async () => ({ status: 'ready', options: [] }) })
useTeamScope({
  resolveVerifiedTeamId: async () => 'team',
  assertConversationWritable: async () => ({ sessionId: 'bot' }) as never,
})

const { sessionConfigRoutes } = await import('./routes-session-config')

const app = new Hono().route('/agent', sessionConfigRoutes.mount())
const pick = (configId: string) =>
  app.request('/agent/conversations/bot/model-config', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ configId, value: 'other' }),
  })

beforeEach(() => woken.splice(0))

test('a picked model tries the chats that got no reply again', async () => {
  expect((await pick('model')).status).toBe(200)
  expect(woken).toEqual(['bot'])
})

test('another setting wakes nothing', async () => {
  expect((await pick('reasoning_effort')).status).toBe(200)
  expect(woken).toEqual([])
})
