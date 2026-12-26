// A Bot's owner edits it in its details, opened with Edit Bot from another Bot's chat, and every
// change is still there after a reload. The captures are for review, in light and dark.
import { artifacts, until } from '../processes.ts'
import { setBotDetails } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page, Response } from 'playwright-core'

const NAME = 'Panel Bot'
const RENAMED = 'Harbor Bot'
const RULE = 'Answer with the date first.'
const TALL = { width: 1400, height: 1400, deviceScaleFactor: 0, mobile: false }

const details = (page: Page) => page.getByRole('complementary', { name: 'Bot details' })

async function call<T>(stack: Stack, method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(stack.apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify({ teamId: stack.teamId, ...body }) } : {}),
  })

  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

  return (await response.json()) as T
}

async function shootBothThemes(page: Page, name: string) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((next) => {
      document.documentElement.classList.remove('dark', 'light')
      document.documentElement.classList.add(next)
    }, theme)
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${artifacts}/bot-panel-${name}-${theme}.png` })
  }
}

/** Resolves when the backend has accepted a write. */
const saved = (page: Page) =>
  page.waitForResponse(
    (response: Response) =>
      !['GET', 'OPTIONS', 'HEAD'].includes(response.request().method()) && response.ok(),
  )

async function openChat(page: Page, name: string) {
  await page.getByRole('tab', { name: /^Bots/ }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: name }).first().click()
  await page.locator(`[aria-placeholder="Message ${name}"]`).waitFor()
}

const scenario: Scenario = {
  name: "a Bot's owner edits it in its details, and the changes survive a reload",
  run: async (page, stack) => {
    const bot = await call<{ sessionId: string }>(stack, 'POST', '/agent/bots', {
      title: NAME,
      avatar: '07-ada',
      agentRuntime: 'claude-code',
    })

    await call(stack, 'POST', '/agent/triggers', {
      targetSessionId: bot.sessionId,
      name: 'Morning summary',
      triggerType: 'cron',
      cronExpression: '0 9 * * *',
      messageTemplate: 'Summarise yesterday',
    })
    const cdp = await page.context().newCDPSession(page)

    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', TALL)
      // From another Bot's chat, its sidebar menu opens this one with the details beside it.
      await openChat(page, 'E2E Bot')
      await page
        .locator('aside [data-sidebar-row]')
        .filter({ hasText: NAME })
        .first()
        .click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Edit Bot' }).click()
      await page.locator(`[aria-placeholder="Message ${NAME}"]`).waitFor()
      const card = details(page).getByRole('region', { name: NAME })
      const triggers = details(page).getByRole('group', { name: 'Triggers' })

      await card.waitFor()
      await triggers.getByRole('switch').waitFor()
      await shootBothThemes(page, 'docked')

      await card.getByRole('button', { name: 'Edit', exact: true }).click()
      await card.getByRole('textbox', { name: 'Name', exact: true }).fill(RENAMED)
      await shootBothThemes(page, 'renaming')
      const renamed = saved(page)

      await page.keyboard.press('Enter')
      await renamed
      const renamedCard = details(page).getByRole('region', { name: RENAMED })

      await renamedCard.getByRole('button', { name: 'Change avatar' }).click()
      const picker = page.getByRole('dialog', { name: 'Change avatar' })

      await picker.getByRole('button', { name: /^Next:/ }).click()
      await picker.getByRole('radio', { name: 'Sky' }).click()
      await shootBothThemes(page, 'picker')
      const faced = saved(page)

      await page.keyboard.press('Escape')
      await picker.waitFor({ state: 'detached' })
      await faced
      await setBotDetails(page, true)

      const published = saved(page)

      await details(page).getByRole('checkbox', { name: 'Public' }).click()
      await published

      await details(page).getByRole('combobox', { name: 'Personality' }).click()
      await page.getByRole('option', { name: /Concise/ }).waitFor()
      await shootBothThemes(page, 'personality')
      const styled = saved(page)

      await page.getByRole('option', { name: /Concise/ }).click()
      await styled
      const instructions = details(page).getByRole('textbox', { name: 'Instructions' })

      await instructions.fill(`${RULE}\n\n${await instructions.inputValue()}`)
      await shootBothThemes(page, 'instructions-editing')
      const written = saved(page)

      await instructions.blur()
      await written

      const toggled = saved(page)

      await triggers.getByRole('switch').click()
      await toggled
      await until('the server to hold the new name', async () => {
        const bots = await call<{ conversations: { sessionId: string; title?: string }[] }>(
          stack,
          'GET',
          `/agent/conversations?teamId=${stack.teamId}&bots=true`,
        )

        return bots.conversations.some(
          (row) => row.sessionId === bot.sessionId && row.title === RENAMED,
        )
      })

      await page.reload()
      await openChat(page, RENAMED)
      await setBotDetails(page, true)
      await details(page).getByRole('region', { name: RENAMED }).waitFor()
      await page
        .locator('aside [data-sidebar-row]')
        .filter({ hasText: RENAMED })
        .locator('[data-avatar-background="sky"]')
        .first()
        .waitFor()
      await details(page).getByRole('checkbox', { name: 'Public', checked: true }).waitFor()
      await details(page)
        .getByRole('combobox', { name: 'Personality' })
        .getByText('Concise')
        .waitFor()
      if (!(await instructions.inputValue()).startsWith(RULE))
        throw new Error('The instructions were not kept')
      await triggers.getByRole('switch', { checked: false }).waitFor()
      await shootBothThemes(page, 'reloaded')
      await setBotDetails(page, false)
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride')
      await cdp.detach()
    }
    // Out of the lists the scenarios after this one read.
    await call(stack, 'PATCH', `/agent/conversations/${bot.sessionId}/archive`, { archived: true })
    await openChat(page, 'E2E Bot')
  },
}

export default scenario
