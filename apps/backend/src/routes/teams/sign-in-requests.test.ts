import { expect, spyOn, test } from 'bun:test'

import { localRuntimeId } from '@/lib/agent/devices/local-runtime/address'
import * as signInSettle from '@/lib/agent/sign-in-settle'
import { useDb } from '@/lib/test/doubles/db'

import type { TeamAuthVariables, VerifiedTeamId } from '@/middleware/auth'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

// No computer of that id is shared with the team.
useDb({ db: () => ({ collection: () => ({ findOne: async () => null }) }) })

test('a sign-in settles only for an agent of this team', async () => {
  const { Hono } = await import('hono')
  const { registerSignInRequestRoutes } = await import('./sign-in-requests')
  const settle = spyOn(signInSettle, 'settleSignInRequests').mockResolvedValue(0)
  const app = new Hono<{ Variables: TeamAuthVariables }>()

  app.use('*', async (c, next) => {
    c.set('teamRole', 'ADMINISTRATOR')
    c.set('teamId', 'team-1' as VerifiedTeamId)
    c.set('userId', 'admin')
    await next()
  })
  app.onError((error, c) =>
    c.body(null, (error as { status?: ContentfulStatusCode }).status ?? 500),
  )
  registerSignInRequestRoutes(app)
  const elsewhere = localRuntimeId({ userId: 'someone', deviceId: 'their-mac', provider: 'codex' })
  const response = await app.request(`/agent-runtimes/${elsewhere}/sign-in-requests`, {
    method: 'DELETE',
  })

  expect(response.status).toBe(404)
  expect(settle).not.toHaveBeenCalled()
  settle.mockRestore()
})
