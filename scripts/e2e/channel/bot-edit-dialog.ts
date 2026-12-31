// A Bot's owner edits it in Edit Bot, and one Save puts the name, face, background and Public on
// the server, where they stay after a reload.
import { artifacts, until } from '../processes.ts'
import { setBotDetails } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

const NAME = 'Dialog Bot'
const RENAMED = 'Harbor Bot'

type Row = { sessionId: string; title?: string; avatar?: string; avatarBackground?: string }

async function call<T>(stack: Stack, method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(stack.apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify({ teamId: stack.teamId, ...body }) } : {}),
  })

  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

  return (await response.json()) as T
}

async function saved(stack: Stack, botId: string) {
  const { conversations } = await call<{ conversations: Row[] }>(
    stack,
    'GET',
    `/agent/conversations?teamId=${stack.teamId}&bots=true`,
  )

  return conversations.find((row) => row.sessionId === botId)
}

async function isPublic(stack: Stack, botId: string) {
  const { members } = await call<{
    members: { bots: { sessionId: string; public?: boolean }[] }[]
  }>(stack, 'GET', `/agent/team-directory?teamId=${stack.teamId}`)

  return members.some((member) => member.bots.some((row) => row.sessionId === botId && row.public))
}

async function openChat(page: Page, name: string) {
  await page.getByRole('tab', { name: /^Bots/ }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: name }).first().click()
  await page.locator(`[aria-placeholder="Message ${name}"]`).waitFor()
}

async function openEditBot(page: Page) {
  await setBotDetails(page, true)
  await page
    .getByRole('complementary', { name: 'Bot details' })
    .getByRole('button', { name: 'Edit Bot' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Edit Bot' })

  await dialog.waitFor()

  return dialog
}

const scenario: Scenario = {
  name: 'Edit Bot saves the name, face and Public, and they survive a reload',
  run: async (page, stack) => {
    const bot = await call<{ sessionId: string }>(stack, 'POST', '/agent/bots', {
      title: NAME,
      avatar: '07-ada',
      agentRuntime: 'claude-code',
    })

    await openChat(page, NAME)
    const dialog = await openEditBot(page)

    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(RENAMED)
    await dialog
      .getByRole('radiogroup', { name: 'Avatar' })
      .getByRole('radio', { checked: false })
      .first()
      .click()
    await dialog.getByRole('radio', { name: 'Sky' }).click()
    await dialog.getByRole('checkbox', { name: /^Public/ }).check()
    // A draft until Save.
    if (await isPublic(stack, bot.sessionId)) throw new Error('Public was saved before Save')
    await page.screenshot({ path: `${artifacts}/bot-edit-dialog.png` })
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    await until('the server to hold the name, face and background', async () => {
      const row = await saved(stack, bot.sessionId)

      return row?.title === RENAMED && row.avatar !== '07-ada' && row.avatarBackground === 'sky'
    })
    await until('the server to hold the Bot as public', () => isPublic(stack, bot.sessionId))
    const face = (await saved(stack, bot.sessionId))?.avatar

    await page.reload()
    await openChat(page, RENAMED)
    await page
      .locator('aside [data-sidebar-row]')
      .filter({ hasText: RENAMED })
      .locator('[data-avatar-background="sky"]')
      .first()
      .waitFor()
    const reopened = await openEditBot(page)

    await reopened.getByRole('checkbox', { name: /^Public/, checked: true }).waitFor()
    if ((await saved(stack, bot.sessionId))?.avatar !== face)
      throw new Error('The chosen face was not kept')
    await page.keyboard.press('Escape')
    await reopened.waitFor({ state: 'detached' })
    await setBotDetails(page, false)
    // Out of the lists the scenarios after this one read.
    await call(stack, 'PATCH', `/agent/conversations/${bot.sessionId}/archive`, { archived: true })
    await openChat(page, 'E2E Bot')
  },
}

export default scenario
