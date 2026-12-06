// #6026: a tool call a Bot's turn waits on is listed in the Inbox, answered there, and gone once answered.
import { readFileSync } from 'node:fs'

import { client, must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { send } from './ui.ts'

import type { Scenario } from './ui.ts'

const NAME = 'E2E Approval Bot'
const marker = 'E2E_DELIVERY:approval-inbox'
const denied = 'E2E_DELIVERY:approval-inbox-deny'

const ran = (log: string, mark: string, what: string) =>
  readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .some((event) => event.marker === mark && event.event === what)

export const approvalInboxScenario: Scenario = {
  name: "a Bot's tool approval is listed in the Inbox, where Approve once lets the call run and Deny stops it",
  run: async (page, stack) => {
    const api = client(stack.apiUrl, stack.token)
    const made = await api('POST', '/agent/bots', {
      teamId: stack.teamId,
      title: NAME,
      avatar: '07-ada',
      agentRuntime: 'claude-code',
    })

    must(made.status === 201, `the Bot, got ${made.status} ${made.text}`)
    const sessionId = (made.body as { sessionId: string }).sessionId
    const asking = await api('PUT', '/agent/auto-mode/bypass', { sessionId, bypass: false })

    must(asking.status === 200, `Full Access off, got ${asking.status} ${asking.text}`)
    await page.getByRole('tab', { name: /^Bots/ }).click()
    await page.locator('[data-sidebar-row]').filter({ hasText: NAME }).first().click()
    await page.locator(`[aria-placeholder="Message ${NAME}"]`).waitFor()
    await send(page, `Run a command. E2E_PERMISSION_TITLED ${marker}`)
    await page.getByRole('tab', { name: 'Inbox' }).click()
    const row = page.locator('[data-inbox-question^="tool-approval:"]').first()

    await row.waitFor({ state: 'visible', timeout: 60_000 })
    await row.click()
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark')
      document.documentElement.classList.add('light')
    })
    await page.getByRole('heading', { name: /^Authorization required/ }).waitFor()
    const card = await page.locator('article[data-tool-approval]').innerText()

    must(card.includes('mcp__e2e__clear_build'), `the call's title on the card, got ${card}`)
    must(card.includes('Clear the build cache'), `the call's description on the card, got ${card}`)
    must(
      card.includes('/srv/app/build') && card.includes('recursive'),
      `the call's input on the card, got ${card}`,
    )
    await page.screenshot({ path: `${artifacts}/approval-inbox-light.png` })
    await page.getByRole('button', { name: 'Approve once', exact: true }).click()
    await until('the fixture to run the call', async () =>
      ran(stack.acpLog, marker, 'permission-allow'),
    )
    await row.waitFor({ state: 'detached' })
    await page.getByRole('tab', { name: /^Bots/ }).click()
    await page.locator('[data-sidebar-row]').filter({ hasText: NAME }).first().click()
    await page.locator(`[aria-placeholder="Message ${NAME}"]`).waitFor()
    await send(page, `Run it again. E2E_PERMISSION_TITLED ${denied}`)
    await page.getByRole('tab', { name: 'Inbox' }).click()
    await row.waitFor({ state: 'visible', timeout: 60_000 })
    await row.click()
    await page.getByRole('button', { name: 'Deny', exact: true }).click()
    await until('the fixture to see the call denied', async () =>
      ran(stack.acpLog, denied, 'permission-reject'),
    )
    await row.waitFor({ state: 'detached' })
  },
}
