import { expect, test } from 'bun:test'

import { useIdentity } from '@/lib/test/doubles/identity'

import type { NuphosTeam } from '@/lib/identity/types'
import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

// Run with: cd apps/backend && bun test src/routes/teams/agent-memory.test.ts

const set: boolean[] = []

useIdentity({
  setTeamAgentMemory: async (_teamId, enabled) => {
    set.push(enabled)

    return { id: 'team-1', ownerID: 'owner-1' } as NuphosTeam
  },
})

async function put(role: string, body: unknown) {
  const { Hono } = await import('hono')
  const { registerAgentMemoryRoute } = await import('./agent-memory')
  const { errorHandler } = await import('@/lib/errors')
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamRole', role as TeamAuthVariables['teamRole'])
    c.set('teamId', 'team-1' as VerifiedTeamId)
    c.set('userId', 'member-1')
    c.set('userEmail', 'member@example.com')
    await next()
  })
  app.onError(errorHandler)
  registerAgentMemoryRoute(app)

  return app.request('/agent-memory', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('only an administrator can turn agent memory off or on', async () => {
  set.length = 0
  expect((await put('EDITOR', { enabled: false })).status).toBe(403)
  expect((await put('ADMINISTRATOR', { enabled: false })).status).toBe(200)
  expect((await put('ADMINISTRATOR', { enabled: true })).status).toBe(200)
  expect(set).toEqual([false, true])
})

test('the setting must be a boolean', async () => {
  expect((await put('ADMINISTRATOR', { enabled: 'no' })).status).toBe(400)
})
