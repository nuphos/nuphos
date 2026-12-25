// Google Meet managed connector E2E verification against a real backend (#7571).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')

function inDatabase(stack: Stack, script: string, ...args: string[]): string {
  const run = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const db = client.db('nuphos_e2e')
    ${script}
    await client.close()`

  return execFileSync('bun', ['-e', run, stack.mongoUri, ...args], {
    cwd: BACKEND_DIR,
    timeout: 10_000,
  })
    .toString()
    .trim()
}

export const googleMeetScenarios: Scenario[] = [
  {
    name: 'Google Meet managed connector shows monthly meeting minutes and detail view',
    run: async (page, stack) => {
      const meetingSessionId = 'e2e-google-meet-usage-session'

      try {
        inDatabase(
          stack,
          `const now = new Date()
          await db.collection('agent_conversations').updateOne(
            { sessionId: process.argv[3] },
            {
              $set: {
                sessionId: process.argv[3],
                teamId: process.argv[2],
                userId: 'e2e-synthetic-user',
                title: 'Meeting weekly-sync',
                createdAt: now,
                lastActiveAt: now,
                updatedAt: now,
                meeting: {
                  botId: 'e2e-bot-1',
                  botName: 'Ada',
                  url: 'https://meet.google.com/abc-defg-hij',
                  joinedAt: new Date(now.getTime() - 42 * 60_000),
                  endedAt: now,
                  durationSeconds: 42 * 60,
                },
              },
            },
            { upsert: true },
          )`,
          stack.teamId,
          meetingSessionId,
        )

        await page.reload()
        await page.getByRole('button', { name: 'Connectors', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Connectors', exact: true })

        await dialog.getByRole('combobox').fill('google meet')
        await dialog.getByText('Communication', { exact: true }).waitFor()
        await dialog.getByText('No API key needed · 42 min used this month').waitFor()
        await page.getByRole('option', { name: /Google Meet/ }).click()

        await page.getByText('42 min used this month', { exact: true }).waitFor()
        await page.getByText('Included · no API key needed', { exact: true }).waitFor()
        await page.getByText('Auto-join from calendar', { exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Disconnect', exact: true }).count(), 0)

        await page.keyboard.press('Escape')
        await page
          .getByRole('dialog', { name: 'Google Meet', exact: true })
          .waitFor({ state: 'detached' })
      } finally {
        inDatabase(
          stack,
          `await db.collection('agent_conversations').deleteOne({ sessionId: process.argv[2] })`,
          meetingSessionId,
        )
      }
    },
  },
]
