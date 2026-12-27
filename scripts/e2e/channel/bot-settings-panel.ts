// A Bot's owner edits it in its details, opened with Edit Bot from another Bot's chat, and every
// change is still there after a reload. The captures are for review, in light and dark.
import { artifacts, until } from '../processes.ts'
import { setBotDetails } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

const NAME = 'Panel Bot'
const RENAMED = 'Harbor Bot'
const RULE = 'Answer with the date first.'
const LONG = 'Quarterly Release Readiness and Customer Follow-up Coordinator'

type Row = {
  sessionId: string
  title?: string
  avatar?: string
  avatarBackground?: string
  instructions?: string
}

const TALL = { width: 1400, height: 1400, deviceScaleFactor: 0, mobile: false }
// The chat pane under 600px: the details float over it.
const NARROW = { ...TALL, width: 820 }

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

/** Waits for the backend to hold a change. Desktop writes through its main process, so the page
 *  never sees the request. */
async function stored(stack: Stack, botId: string, what: string, check: (row: Row) => boolean) {
  await until(`the server to hold the ${what}`, async () => {
    const { conversations } = await call<{ conversations: Row[] }>(
      stack,
      'GET',
      `/agent/conversations?teamId=${stack.teamId}&bots=true`,
    )

    return conversations.some((row) => row.sessionId === botId && check(row))
  })
}

async function isPublic(stack: Stack, botId: string) {
  const { members } = await call<{
    members: { bots: { sessionId: string; public?: boolean }[] }[]
  }>(stack, 'GET', `/agent/team-directory?teamId=${stack.teamId}`)

  return members.some((member) => member.bots.some((row) => row.sessionId === botId && row.public))
}

async function triggerPaused(stack: Stack, botId: string) {
  const triggers = await call<{ enabled: boolean }[]>(
    stack,
    'GET',
    `/agent/triggers?teamId=${stack.teamId}&targetSessionId=${botId}`,
  )

  return triggers.length === 1 && !triggers[0]?.enabled
}

async function openChat(page: Page, name: string) {
  await page.getByRole('tab', { name: /^Bots/ }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: name }).first().click()
  await page.locator(`[aria-placeholder="Message ${name}"]`).waitFor()
}

const scenario: Scenario = {
  name: "a Bot's owner edits it in its details, and the changes survive a reload",
  run: async (page, stack, desktop) => {
    if (!desktop) throw new Error('This scenario opens a deep link: run it from the main chain')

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
      const triggers = details(page).getByRole('region', { name: 'Triggers' })

      await card.waitFor()
      await triggers.getByRole('switch').waitFor()
      await shootBothThemes(page, 'docked')

      await card.getByRole('button', { name: 'Edit', exact: true }).click()
      await card.getByRole('textbox', { name: 'Name', exact: true }).fill(RENAMED)
      await shootBothThemes(page, 'renaming')

      await page.keyboard.press('Enter')
      await stored(stack, bot.sessionId, 'new name', (row) => row.title === RENAMED)
      const renamedCard = details(page).getByRole('region', { name: RENAMED })

      await renamedCard.getByRole('button', { name: 'Change avatar' }).click()
      const picker = page.getByRole('dialog', { name: 'Change avatar' })

      await picker.getByRole('button', { name: /^Next:/ }).click()
      await picker.getByRole('radio', { name: 'Sky' }).click()
      await shootBothThemes(page, 'picker')
      const centred = picker.locator('[aria-current="true"]')
      const chosen = await centred.getAttribute('aria-label')

      await page.keyboard.press('Escape')
      await picker.waitFor({ state: 'detached' })
      await stored(
        stack,
        bot.sessionId,
        'chosen face',
        (row) => row.avatar !== '07-ada' && row.avatarBackground === 'sky',
      )
      await setBotDetails(page, true)

      await details(page).getByRole('checkbox', { name: 'Public' }).click()
      await until('the server to hold the Bot as public', () => isPublic(stack, bot.sessionId))

      await details(page).getByRole('combobox', { name: 'Personality' }).click()
      await page.getByRole('option', { name: /Concise/ }).waitFor()
      await shootBothThemes(page, 'personality')
      await page.getByRole('option', { name: /Concise/ }).click()
      await stored(stack, bot.sessionId, 'personality', (row) => Boolean(row.instructions))
      const instructions = details(page).getByRole('textbox', { name: 'Instructions' })

      await instructions.fill(`${RULE}\n\n${await instructions.inputValue()}`)
      await shootBothThemes(page, 'instructions-editing')
      await instructions.blur()
      await stored(stack, bot.sessionId, 'instructions', (row) =>
        Boolean(row.instructions?.startsWith(RULE)),
      )

      await triggers.getByRole('switch').click()
      await until('the server to hold the paused Trigger', () =>
        triggerPaused(stack, bot.sessionId),
      )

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
      await details(page).getByRole('button', { name: 'Change avatar' }).click()
      if ((await centred.getAttribute('aria-label')) !== chosen)
        throw new Error('The chosen face was not kept')
      await page.keyboard.press('Escape')
      await picker.waitFor({ state: 'detached' })

      const reloadedCard = details(page).getByRole('region', { name: RENAMED })

      // From the title menu, which the Bot's own session has when a link opens it.
      await desktop.openDeepLink(`nuphos://open?path=/teams/${stack.teamId}/agent/${bot.sessionId}`)
      await page
        .locator('.workspace-agent-titlebar:visible')
        .getByRole('button', { name: 'More actions' })
        .click()
      await page.getByRole('menuitem', { name: 'Edit Bot' }).click()
      await page.locator(`[aria-placeholder="Message ${RENAMED}"]`).waitFor()
      await reloadedCard.waitFor()

      // A page covers the chat of this same Bot: Edit Bot has to bring the chat back.
      await page.getByRole('button', { name: 'Stats', exact: true }).click()
      await page.locator(`[aria-placeholder="Message ${RENAMED}"]`).waitFor({ state: 'hidden' })
      await page
        .locator('aside [data-sidebar-row]')
        .filter({ hasText: RENAMED })
        .first()
        .click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Edit Bot' }).click()
      await page.locator(`[aria-placeholder="Message ${RENAMED}"]`).waitFor()
      await reloadedCard.waitFor()
      await setBotDetails(page, false)

      await cdp.send('Emulation.setDeviceMetricsOverride', NARROW)
      await setBotDetails(page, true)
      await triggers.getByRole('switch').waitFor()
      await shootBothThemes(page, 'narrow')
      await setBotDetails(page, false)

      // A long name stays on one line, on a Bot that has no Triggers.
      await cdp.send('Emulation.setDeviceMetricsOverride', TALL)
      const long = await call<{ sessionId: string }>(stack, 'POST', '/agent/bots', {
        title: LONG,
        avatar: '07-ada',
        agentRuntime: 'claude-code',
      })

      await openChat(page, LONG)
      await setBotDetails(page, true)
      await details(page).getByRole('region', { name: LONG }).waitFor()
      await triggers.getByText('No triggers yet').waitFor()
      await shootBothThemes(page, 'long-name-no-triggers')
      await setBotDetails(page, false)
      await call(stack, 'PATCH', `/agent/conversations/${long.sessionId}/archive`, {
        archived: true,
      })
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
