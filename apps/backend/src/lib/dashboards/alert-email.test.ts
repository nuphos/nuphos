import { expect, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import { useDb } from '@/lib/test/doubles/db'
import { useEmail } from '@/lib/test/doubles/email'

import type { DashboardPanel, DashboardPanelSnapshot } from '@/models'

const sent: { html?: string; text?: string }[] = []

useDb({
  db: () => ({
    collection: () => ({
      findOne: () =>
        Promise.resolve({
          _id: new ObjectId(),
          enabled: true,
          metric: { extract: 'scalar' },
          condition: { op: 'gt', threshold: 1 },
          channels: [{ type: 'email', to: ['person@example.invalid'] }],
        }),
      updateOne: () => Promise.resolve({ modifiedCount: 1 }),
    }),
  }),
})
useEmail({
  isEmailConfigured: () => true,
  sendEmail: (input) => {
    sent.push(input)

    return Promise.resolve()
  },
})

const { evaluatePanelAlert } = await import('./alert-service')

test('an alert email shows the panel title as plain text in its HTML', async () => {
  await evaluatePanelAlert({
    teamId: new ObjectId(),
    panel: { _id: new ObjectId(), title: 'Cost <b>"A" & B</b>' } as DashboardPanel,
    snapshot: {
      status: 'complete',
      requestedAt: new Date(),
      output: { kind: 'scalar', title: 'Cost', value: 9, unit: 'usd' },
    } as DashboardPanelSnapshot,
  })

  expect(sent[0]?.html).toBe(
    '<p>Panel alert triggered: Cost &lt;b&gt;&quot;A&quot; &amp; B&lt;/b&gt;<br>Current value: 9 (gt 1)</p>',
  )
  expect(sent[0]?.text).toContain('Cost <b>"A" & B</b>')
})
