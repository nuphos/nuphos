import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { useIdentity } from '@/lib/test/doubles/identity'

import type { NuphosTeam } from '@/lib/identity/types'
import type { TeamAuthVariables } from '@/middleware/auth'

useIdentity({
  setTeamBlockedCodexModels: (teamId, models) =>
    Promise.resolve({ id: teamId, blockedCodexModels: models } as NuphosTeam),
})
const { registerBlockedCodexModelsRoutes } = await import('./blocked-codex-models')

const put = (role: TeamAuthVariables['teamRole'], body: unknown) => {
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.onError(errorHandler)
  app.use('*', async (c, next) => {
    c.set('teamId', 'team-1')
    c.set('teamRole', role)
    c.set('userEmail', 'admin@example.com')
    await next()
  })
  registerBlockedCodexModelsRoutes(app)

  return app.request('/blocked-codex-models', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('PUT /blocked-codex-models', () => {
  test('an admin saves the list and gets the team back with it', async () => {
    const res = await put('ADMINISTRATOR', { models: ['gpt-5.2-codex'] })

    expect(res.status).toBe(200)
    expect(((await res.json()) as NuphosTeam).blockedCodexModels).toEqual(['gpt-5.2-codex'])
  })

  test('editors and viewers cannot change it', async () => {
    for (const role of ['EDITOR', 'VIEWER'] as const)
      expect((await put(role, { models: [] })).status).toBe(403)
  })

  test('rejects anything but a list of model ids', async () => {
    expect((await put('ADMINISTRATOR', { models: [''] })).status).toBe(400)
    expect((await put('ADMINISTRATOR', { models: ['a'], extra: 1 })).status).toBe(400)
  })
})
