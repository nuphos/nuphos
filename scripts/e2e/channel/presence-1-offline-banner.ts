// Named to run after bot-settings: it moves the Bot between runtimes, which clears its model.
// #3308: a Bot whose computer is offline says so with the strip a Task shows above its composer,
// in its own chat. A group chat it is in says nothing of it there: its Members card does.
import assert from 'node:assert/strict'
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
import type { UUID } from 'node:crypto'
import type { Locator, Page } from 'playwright-core'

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

// #6843: the computer back, the Bot's strip clears within a presence poll, with nobody posting.
// Returns the computer's new disconnect.
async function clearsWhenBack(stack: Stack, strip: Locator, computer: string, deviceId: UUID) {
  const disconnect = await computerWithUsage(stack, computer, deviceId)

  await until('the Bot to read as online again', async () => {
    const presence = (await botPresence(stack)) as { state?: string } | undefined

    return presence?.state === 'online'
  })
  const back = Date.now()

  await strip.waitFor({ state: 'hidden', timeout: 15_000 })
  console.log(`The Bot's offline strip cleared ${String(Date.now() - back)} ms after online`)
  await strip.page().screenshot({ path: `${artifacts}/presence-online-bot-chat-light.png` })

  return disconnect
}

export default {
  name: "a Bot whose computer is offline says so above its chat's composer, not a group's",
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
      // A group chat it is in says nothing of it above the composer.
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
      const note = 'The computer this Bot runs on is asleep or disconnected.'

      // The Members card's people list gives the Bot the backend's sentence (#7214), so the chat
      // has read the Bot as offline by the time its composer is checked.
      await page.getByRole('button', { name: 'Members' }).first().click()
      await page.getByText(note, { exact: true }).waitFor({ timeout: 30_000 })
      await shootBothThemes(page, 'presence-offline-share')
      await page.keyboard.press('Escape')
      await page.getByText(note, { exact: true }).waitFor({ state: 'hidden', timeout: 30_000 })
      // A page opened before may stay mounted, hidden: only a status strip one can see counts.
      const shown = page
        .locator('[data-composer-overlay][role=status]:not([aria-hidden=true])')
        .filter({ visible: true })

      assert.equal(await shown.count(), 0)
      assert.equal(await page.getByText(`E2E Bot: ${note}`, { exact: true }).count(), 0)
      await shootBothThemes(page, 'presence-offline-group')
      // The Bot's own chat still says so: there, its owner is the one who can bring it back.
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await strip.filter({ visible: true }).waitFor({ timeout: 30_000 })
      assert.equal(await shown.filter({ hasText: `${computer} is offline.` }).count(), 1)
      await shootBothThemes(page, 'presence-offline-bot-chat')
      // A strip that closed stays mounted, see-through, for its exit: only a shown one counts.
      disconnect = await clearsWhenBack(
        stack,
        shown.filter({ hasText: `${computer} is offline.` }),
        computer,
        deviceId,
      )
    } finally {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)
      disconnect()
    }
  },
} satisfies Scenario
