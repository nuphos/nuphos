// #7414 / #6222: the sidebar header's buttons stay inside the sidebar across zoom
// levels (90%, 100%, 125%), and history navigates into and out of a Bot's Task mode.
import { BACK_KEY, FORWARD_KEY, openBotTask, setBotDetails } from './ui.ts'

import type { Scenario } from './ui.ts'

export const sidebarNavScenarios: Scenario[] = [
  {
    name: 'sidebar header buttons stay inside the sidebar, and history navigates Bot chat to Task',
    run: async (page) => {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await page.getByText('Message E2E Bot', { exact: true }).waitFor()

      for (const zoom of [1, 0.9, 1.25]) {
        const result = await page.evaluate((factor) => {
          document.documentElement.style.setProperty('--zoom-factor', String(factor))
          const aside = document.querySelector<HTMLElement>('aside[data-focus-region="sidebar"]')
          const search = aside?.querySelector<HTMLElement>('button[aria-label="Search"]')
          const add = aside?.querySelector<HTMLElement>('button[aria-label="New"]')

          if (!aside || !search || !add) return { ok: false, reason: 'missing elements' }
          const a = aside.getBoundingClientRect()
          const b = search.getBoundingClientRect()
          const f = add.getBoundingClientRect()

          return {
            ok: b.left >= a.left - 0.5 && f.right <= a.right + 0.5 && f.width >= 20,
            asideRight: a.right,
            addRight: f.right,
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
      // Back and forward are the keyboard's.
      await page.keyboard.press(BACK_KEY)
      await task.waitFor({ state: 'detached' })
      await page.keyboard.press(FORWARD_KEY)
      await task.getByRole('button', { name: 'Back to chat' }).waitFor()
      await task.getByRole('button', { name: 'Back to chat' }).click()
      await task.waitFor({ state: 'detached' })
      await setBotDetails(page, false)
    },
  },
]
