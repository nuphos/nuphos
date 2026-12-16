import { expect, test } from 'bun:test'

import { markResourceLinksMoved } from '@/lib/lifecycle'
import { useDb } from '@/lib/test/doubles/db'

import { health } from './health'

useDb({ db: () => ({ command: () => Promise.resolve({ ok: 1 }) }) as never })

test('a replica is not ready until the embedded resource links are moved', async () => {
  const before = await health.request('/ready')

  expect(before.status).toBe(503)
  expect(await before.json()).toEqual({ status: 'migrating' })
  markResourceLinksMoved()
  const after = await health.request('/ready')

  expect(after.status).toBe(200)
  expect(await after.json()).toEqual({ status: 'ok' })
})
