import { afterEach, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'

import type { DashboardPanel, DashboardPanelSnapshot } from '@/models'

const key = `AKIA${'A1B2'.repeat(4)}`

useDb({
  db: () => ({
    collection: () => ({
      findOne: () =>
        Promise.resolve({
          _id: new ObjectId(),
          enabled: true,
          metric: { extract: 'scalar' },
          condition: { op: 'gt', threshold: 1 },
          channels: [{ type: 'discord', webhookUrl: 'https://example.invalid/hook' }],
        }),
      updateOne: () => Promise.resolve({ modifiedCount: 1 }),
    }),
  }),
})

const { evaluatePanelAlert } = await import('./alert-service')

const sent = spyOn(globalThis, 'fetch')

afterEach(() => sent.mockRestore())

test('a notification shows the panel title as the transcript shows text', async () => {
  sent.mockResolvedValue(new Response(null, { status: 204 }))

  await evaluatePanelAlert({
    teamId: new ObjectId(),
    panel: { _id: new ObjectId(), title: `Cost for ${key}` } as DashboardPanel,
    snapshot: {
      status: 'complete',
      requestedAt: new Date(),
      output: { kind: 'scalar', title: 'Cost', value: 9, unit: 'usd' },
    } as DashboardPanelSnapshot,
  })

  const body = sent.mock.calls[0]?.[1]?.body as string

  expect(body).toContain('Panel alert triggered: Cost for ')
  expect(body).not.toContain(key)
})
