// The owner moves a Bot to another runtime in its details, and the row then names it.
import { randomUUID } from 'node:crypto'

import { computerWithUsage, pickRuntime } from '../channel-helpers.ts'
import { pickInRow, settingButton } from '../ui.ts'

import type { Scenario } from '../ui.ts'

export default {
  name: "a Bot's runtime is changed in its details, and the row names it",
  run: async (page, stack) => {
    const computer = 'E2E edit-runtime computer'
    const disconnect = await computerWithUsage(stack, computer, randomUUID())

    try {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await (await settingButton(page, /^Runtime:/)).click()
      await pickInRow(page, computer, /^Claude Code/)
      await (
        await settingButton(page, new RegExp(`^Runtime: .*${computer}`))
      ).waitFor({ timeout: 60_000 })
      await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)
      await (await settingButton(page, /^Runtime: .*E2E fixture agent/)).waitFor()
    } finally {
      disconnect()
    }
  },
} satisfies Scenario
