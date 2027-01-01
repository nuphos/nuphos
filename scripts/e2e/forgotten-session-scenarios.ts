// #9467: a turn that makes the backend forget the session still says why after a reload.
import { rmSync, writeFileSync } from 'node:fs'

import { agentEvents } from './agent-log.ts'
import { inDatabase } from './agent-sign-in-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { send, transcriptPost } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright'

const BOT = 'Forgetful Bot'
const BANNER = 'Couldn’t reply: Something went wrong'

async function openChat(page: Page) {
  await page.getByRole('tab', { name: /^Bots/ }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: BOT }).first().click()
  await page.getByText(`Message ${BOT}`, { exact: true }).waitFor()
}

export const forgottenSessionScenarios: Scenario[] = [
  {
    name: 'a Bot chat keeps the failure reason of a forgotten session across a reload',
    // The fixture fails these turns on purpose; the backend still logs the agent's error.
    expected: /Resource not found: e2e-session/,
    run: async (page, stack) => {
      const forgetting = `${stack.acpLog}.session-forgotten`
      // A banner that is leaving keeps its words, out of the accessibility tree.
      const banner = page.getByRole('status').filter({ hasText: BANNER })
      const introductions = () =>
        agentEvents(stack).filter((event) => event === 'finish E2E_DELIVERY:missing').length
      const before = introductions()

      await page.getByRole('tab', { name: /^Bots/ }).click()
      await page.getByRole('button', { name: 'New', exact: true }).click()
      await page.getByRole('menuitem', { name: 'New Bot', exact: true }).click()
      await page.getByRole('textbox', { name: 'Bot name' }).fill(BOT)
      await page.getByRole('button', { name: 'Create', exact: true }).click()
      await until('the new Bot to introduce itself', async () => introductions() > before)

      writeFileSync(forgetting, '')
      try {
        await send(page, 'Lose it E2E_SESSION_FORGOTTEN E2E_DELIVERY:session-forgotten')
        // The wake is queued and tried again: wait until the queue gives up.
        await until(
          'the Bot’s wake to be given up',
          async () =>
            inDatabase(
              stack.mongoUri,
              `const bot = await db.collection('agent_conversations').findOne({ title: '${BOT}' })
              const row = bot && await db.collection('agent_conversations').findOne({ timelineEvents: { $elemMatch: { kind: 'agent_reply_failed', agentId: bot.sessionId } } })
              console.log(row && !bot.claudeCodePreview ? 'yes' : 'no')`,
            ) === 'yes',
          120_000,
        )
        await banner.waitFor()
        await page.reload()
        await openChat(page)
        await banner.waitFor()
        await page.screenshot({ path: `${artifacts}/forgotten-session-reloaded.png` })
      } finally {
        rmSync(forgetting, { force: true })
      }
      await send(page, 'Once more E2E_DELIVERY:session-found')
      await transcriptPost(page, 'POSTED E2E_DELIVERY:session-found').waitFor()
      await banner.waitFor({ state: 'hidden' })
      await page.screenshot({ path: `${artifacts}/forgotten-session-recovered.png` })
    },
  },
]
