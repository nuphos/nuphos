// Named to run after bot-settings: it moves the Bot between runtimes, which clears its model.
// #3308: a Bot whose computer is offline says so with the strip a Task shows above its composer:
// in its own chat, and, naming it, in a group chat it is in, until the computer comes back.
import { randomUUID } from 'node:crypto'

import {
  botPresence,
  computerWithUsage,
  isBotRow,
  listedConversations,
  pickRuntime,
} from '../channel-helpers.ts'
import { artifacts, until } from '../processes.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

async function post(stack: Stack, path: string, body: object) {
  const response = await fetch(`${stack.apiUrl}${path}?teamId=${stack.teamId}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ teamId: stack.teamId, ...body }),
  })

  if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`)

  return (await response.json()) as { sessionId?: string }
}

/** For review: the window in light and then dark, left in light. */
async function shootBothThemes(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((on) => {
      document.documentElement.classList.remove('light', 'dark')
      document.documentElement.classList.add(on)
    }, theme)
    await page.screenshot({ path: `${artifacts}/${name}-${theme}.png` })
  }
  await page.evaluate(() => document.documentElement.classList.replace('dark', 'light'))
}

export default {
  name: "a Bot whose computer is offline says so above the composer, in its chat and a group's",
  run: async (page, stack) => {
    const computer = 'E2E away computer'
    const deviceId = randomUUID()
    let disconnect = await computerWithUsage(stack, computer, deviceId)

    try {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await pickRuntime(page, computer, /^Claude Code/)
      disconnect(false)
      await until('the Bot to read as offline', async () => {
        const presence = (await botPresence(stack)) as { reason?: string } | undefined

        return presence?.reason === 'computer_offline'
      })
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      // The strip names the computer, as it does for a Task on it.
      const strip = page.getByText(`${computer} is offline.`, { exact: true })

      await strip.waitFor({ timeout: 60_000 })
      await page.screenshot({ path: `${artifacts}/presence-offline-banner-light.png` })
      // In a group chat the strip names the Bot whose computer is offline.
      const bot = (await listedConversations(stack)).find(
        (row) => row.title === 'E2E Bot' && isBotRow(row),
      ) as { sessionId?: string } | undefined
      const group = await post(stack, '/agent/channels', {
        title: 'E2E offline group',
        group: true,
      })

      await post(stack, `/agent/conversations/${group.sessionId ?? ''}/agents`, {
        sessionId: bot?.sessionId,
      })
      await page.getByText('E2E offline group').filter({ visible: true }).first().click()
      const groupStrip = page.getByText(
        'E2E Bot: The computer this Bot runs on is asleep or disconnected. Wake or reconnect the computer, or reopen Nuphos after an update. You can also switch this Bot to a Box or another runtime.',
        { exact: true },
      )

      await groupStrip.waitFor({ timeout: 60_000 })
      await shootBothThemes(page, 'presence-offline-group')
      // The Members card's people list gives the Bot the same reason and next step.
      await page.getByRole('button', { name: 'Members' }).first().click()
      await page
        .getByText(
          'The computer this Bot runs on is asleep or disconnected. Wake or reconnect the computer, or reopen Nuphos after an update. You can also switch this Bot to a Box or another runtime.',
          { exact: true },
        )
        .waitFor({ timeout: 30_000 })
      await shootBothThemes(page, 'presence-offline-share')
      await page.keyboard.press('Escape')
      // Its owner's fix opens the Bot's details, where its runtime is changed.
      await page.getByRole('button', { name: 'Switch runtime', exact: true }).click()
      await page
        .getByRole('complementary', { name: 'Bot details' })
        .getByText(computer)
        .first()
        .waitFor({ timeout: 30_000 })
      await shootBothThemes(page, 'presence-offline-group-details')
      // #6843: the computer back, the strip clears within a presence poll, with nobody posting.
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page
        .locator('[data-sidebar-row]')
        .filter({ hasText: 'E2E offline group' })
        .first()
        .click()
      await groupStrip.waitFor({ timeout: 30_000 })
      disconnect = await computerWithUsage(stack, computer, deviceId)
      await until('the Bot to read as online again', async () => {
        const presence = (await botPresence(stack)) as { state?: string } | undefined

        return presence?.state === 'online'
      })
      const back = Date.now()

      await groupStrip.waitFor({ state: 'hidden', timeout: 15_000 })
      console.log(`The group's offline strip cleared ${String(Date.now() - back)} ms after online`)
      await page.screenshot({ path: `${artifacts}/presence-online-group-light.png` })
    } finally {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)
      disconnect()
    }
  },
} satisfies Scenario
