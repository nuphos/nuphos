import { expect, test } from 'bun:test'
import { Hono } from 'hono'

import { AppError } from '@/lib/errors'

import { registerRetiredDashboardRoutes } from './dashboards-retired'

const app = new Hono()

registerRetiredDashboardRoutes(app)
app.onError((error, c) =>
  error instanceof AppError ? c.json({ code: error.code }, 410) : c.text('', 500),
)

test('answers every retired Dashboard path with an update notice', async () => {
  for (const path of ['/dashboards', '/dashboards/a/panels/b', '/cost-dashboards/a']) {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = await app.request(path, { method })

      expect(res.status).toBe(410)
      expect(await res.json()).toEqual({ code: 'dashboards_retired' })
    }
  }
})
