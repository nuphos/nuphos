// The owner moves a Bot to another runtime in Edit Bot > General; its details then read the new one.
import { randomUUID } from 'node:crypto'

import { computerWithUsage, pickRuntime } from '../channel-helpers.ts'
import { setBotDetails } from '../ui.ts'

import type { Scenario } from '../ui.ts'

export default {
  name: "a Bot's runtime is changed in Edit Bot > General and its details show the new runtime",
  run: async (page, stack) => {
    const computer = 'E2E edit-runtime computer'
    const disconnect = await computerWithUsage(stack, computer, randomUUID())

    try {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await pickRuntime(page, computer, /^Claude Code/)
      await setBotDetails(page, true)
      await page
        .getByRole('complementary', { name: 'Bot details' })
        .getByText(computer)
        .waitFor({ timeout: 60_000 })
      await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)
    } finally {
      disconnect()
    }
  },
} satisfies Scenario
