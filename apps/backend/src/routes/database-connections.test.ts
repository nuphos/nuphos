import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { errorHandler } from '@/lib/errors'
import { databaseConnectionsRoutes } from '@/routes/database-connections'

function testApp() {
  const app = new Hono()

  app.onError(errorHandler)
  app.route('/teams/:teamId/database-connections', databaseConnectionsRoutes)

  return app
}

describe('retired database-connections compatibility shim', () => {
  test('GET list returns an empty list so older Desktop builds do not toast on launch', async () => {
    const res = await testApp().request('/teams/64b5f1c2e4b0a1d2c3e4f501/database-connections')

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ connections: [] })
  })

  test.each([
    ['POST', '/teams/64b5f1c2e4b0a1d2c3e4f501/database-connections'],
    ['GET', '/teams/64b5f1c2e4b0a1d2c3e4f501/database-connections/64b5f1c2e4b0a1d2c3e4f502'],
    [
      'POST',
      '/teams/64b5f1c2e4b0a1d2c3e4f501/database-connections/64b5f1c2e4b0a1d2c3e4f502/query/mongodb',
    ],
    ['DELETE', '/teams/64b5f1c2e4b0a1d2c3e4f501/database-connections/64b5f1c2e4b0a1d2c3e4f502'],
  ] as const)('%s %s answers 410 database_connections_retired', async (method, path) => {
    const res = await testApp().request(path, { method })

    expect(res.status).toBe(410)
    expect(await res.json()).toMatchObject({
      error: { code: 'database_connections_retired' },
    })
  })
})
