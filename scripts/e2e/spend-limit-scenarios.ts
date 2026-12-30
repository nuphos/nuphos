// An Anthropic API workspace at its spend limit is out of usage, not an internal error. It needs
// the Bot created earlier in the chain, and leaves that Bot's last turn failed.
import { artifacts } from './processes.ts'
import { newTask, pickAgent, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const spendLimitScenarios: Scenario[] = [
  {
    name: 'an API spend limit is named as a usage limit, in a Task and in a Bot chat',
    run: async (page) => {
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Spend limit E2E_SPEND_LIMIT E2E_DELIVERY:spend-task')
      await page
        .getByText(/Turn failed\. API Error: 400 You have reached your specified workspace API/)
        .waitFor()
      await page.getByRole('button', { name: 'Set up fallback' }).waitFor()
      await page.screenshot({ path: `${artifacts}/spend-limit-task.png` })
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await page.getByText('Message E2E Bot', { exact: true }).waitFor()
      await send(page, 'Spend limit E2E_SPEND_LIMIT E2E_DELIVERY:spend-bot')
      await page.getByText('Couldn’t reply: Usage limit reached').waitFor()
      await page.screenshot({ path: `${artifacts}/spend-limit-bot-chat.png` })
    },
  },
]
