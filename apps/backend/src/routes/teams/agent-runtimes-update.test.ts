import { expect, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import { useComputerUpdate } from '@/lib/test/doubles/computer-update'
import { useRuntimeCatalog } from '@/lib/test/doubles/runtime-catalog'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'

// Run with: cd apps/backend && bun test src/routes/teams/agent-runtimes-update.test.ts

const runtime = localRuntimeId({ userId: 'u1', deviceId: 'mac-1', provider: 'claude-code' })
const asked: (string | undefined)[] = []

useRuntimeCatalog({
  // Agents on a computer are listed only for a user, so the route must pass the actor.
  requireRuntimeInstance: async (_teamId, runtimeId, userId) => {
    asked.push(userId)
    if (!userId) throw new Error('not found')

    return {
      id: runtimeId,
      provider: 'claude-code',
      label: 'Mac 1',
      status: 'active',
      kind: 'local',
      createdAt: '',
    }
  },
})
useComputerUpdate({
  requestComputerUpdate: async (_teamId, actorId, { deviceId }, target) => {
    asked.push(`update:${actorId}:${deviceId}:${target ?? 'none'}`)

    return { version: '0.5.0' }
  },
})

async function post(role: string, body?: string) {
  const { Hono } = await import('hono')
  const { registerAgentRuntimeRoutes } = await import('./agent-runtimes')
  const { errorHandler } = await import('@/lib/errors')
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamRole', role as TeamAuthVariables['teamRole'])
    c.set('teamId', 'team-1' as VerifiedTeamId)
    c.set('userId', 'member-1')
    await next()
  })
  app.onError(errorHandler)
  registerAgentRuntimeRoutes(app)

  return app.request(`/agent-runtimes/${runtime}/update`, { method: 'POST', body })
}

test("an agent's computer updates as the person who asked", async () => {
  asked.length = 0
  const response = await post('ADMINISTRATOR')

  expect(response.status).toBe(202)
  expect(await response.json()).toEqual({ version: '0.5.0' })
  // No body, as every client before `target` sends it.
  expect(asked).toEqual(['member-1', 'update:member-1:mac-1:all'])
})

test('an Update names one agent CLI or Nuphos alone, and nothing outside the list', async () => {
  asked.length = 0
  expect((await post('ADMINISTRATOR', JSON.stringify({ target: 'codex' }))).status).toBe(202)
  expect((await post('ADMINISTRATOR', JSON.stringify({ target: 'runtime' }))).status).toBe(202)
  expect(asked).toEqual([
    'member-1',
    'update:member-1:mac-1:codex',
    'member-1',
    'update:member-1:mac-1:runtime',
  ])
  asked.length = 0
  for (const target of ['grok', '@openai/codex', 'codex; reboot', 'constructor']) {
    const response = await post('ADMINISTRATOR', JSON.stringify({ target }))

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: 'validation_error' } })
  }
  expect(asked.filter((entry) => entry?.startsWith('update:'))).toEqual([])
})

test('the team role does not decide: whoever manages the computer may, which the update checks', async () => {
  asked.length = 0
  const response = await post('EDITOR')

  expect(response.status).toBe(202)
  expect(asked).toEqual(['member-1', 'update:member-1:mac-1:all'])
})
