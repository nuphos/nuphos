// #7414 / #6222: sidebar header Back/Forward buttons stay inside the sidebar across
// zoom levels (90%, 100%, 125%) and navigate into and out of a Bot's Task mode.
import { openBotTask, setBotDetails } from './ui.ts'

import type { Scenario } from './ui.ts'

export const sidebarNavScenarios: Scenario[] = [
  {
    name: 'sidebar Back/Forward buttons stay inside the sidebar and navigate Bot chat to Task',
    run: async (page) => {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await page.getByText('Message E2E Bot', { exact: true }).waitFor()

      for (const zoom of [1, 0.9, 1.25]) {
        const result = await page.evaluate((factor) => {
          document.documentElement.style.setProperty('--zoom-factor', String(factor))
          const aside = document.querySelector<HTMLElement>('aside[data-focus-region="sidebar"]')
          const back = document.querySelector<HTMLElement>('button[aria-label="Back"]')
          const forward = document.querySelector<HTMLElement>('button[aria-label="Forward"]')

          if (!aside || !back || !forward) return { ok: false, reason: 'missing elements' }
          const a = aside.getBoundingClientRect()
          const b = back.getBoundingClientRect()
          const f = forward.getBoundingClientRect()

          return {
            ok: b.left >= a.left - 0.5 && f.right <= a.right + 0.5 && f.width >= 20,
            asideRight: a.right,
            forwardRight: f.right,
            forwardWidth: f.width,
          }
        }, zoom)

        if (!result.ok)
          throw new Error(
            `Sidebar header overflow at zoom ${String(zoom)}: ${JSON.stringify(result)}`,
          )
      }
      await page.evaluate(() => document.documentElement.style.setProperty('--zoom-factor', '1'))

      await openBotTask(page)
      const task = page.locator('.t-bot-task-mode:visible')

      await task.getByRole('button', { name: 'Back to chat' }).waitFor()
      const back = page.getByRole('button', { name: 'Back', exact: true })
      const forward = page.getByRole('button', { name: 'Forward', exact: true })

      if (await back.isDisabled())
        throw new Error('Back button stayed disabled after opening Bot Task')
      await back.click()
      await task.waitFor({ state: 'detached' })
      if (await forward.isDisabled())
        throw new Error('Forward button stayed disabled after stepping back to Bot chat')
      await forward.click()
      await task.getByRole('button', { name: 'Back to chat' }).waitFor()
      await task.getByRole('button', { name: 'Back to chat' }).click()
      await task.waitFor({ state: 'detached' })
      if (await forward.isDisabled())
        throw new Error('Forward button stayed disabled after clicking Back to chat')
      await setBotDetails(page, false)
    },
  },
]
