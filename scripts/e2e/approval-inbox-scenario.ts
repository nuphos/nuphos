// #6026: a tool call a Bot's turn waits on is listed in the Inbox, answered there, and gone once answered.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { fixtureRuntimeId } from './backend-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const NAME = 'E2E Approval Bot'
const marker = 'E2E_DELIVERY:approval-inbox'
const denied = 'E2E_DELIVERY:approval-inbox-deny'
const inTask = 'E2E_DELIVERY:approval-inbox-task'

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
      runtimeId: await fixtureRuntimeId(stack),
    })

    must(made.status === 201, `the Bot, got ${made.status} ${made.text}`)
    const sessionId = (made.body as { sessionId: string }).sessionId
    const asking = await api('PUT', '/agent/auto-mode/bypass', { sessionId, bypass: false })

    must(asking.status === 200, `Full Access off, got ${asking.status} ${asking.text}`)
    await page.getByRole('tab', { name: /^Bots/ }).click()
    await page.locator('[data-sidebar-row]').filter({ hasText: NAME }).first().click()
    await page.locator(`[aria-placeholder="Message ${NAME}"]`).waitFor()
    await send(page, `Run a command. E2E_PERMISSION_TITLED ${marker}`)
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark')
      document.documentElement.classList.add('light')
    })
    const chatCard = page.locator('[data-decision-card][data-tool-approval]')

    await chatCard.waitFor({ state: 'visible', timeout: 60_000 })
    must((await chatCard.innerText()).includes('/srv/app/build'), "the call's input in the chat")
    await page.screenshot({ path: `${artifacts}/approval-bot-chat-light.png` })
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
    await askInATask(page, stack)
  },
}

/** The same call as a Task's own panel shows it, to hold the Inbox card against. */
async function askInATask(page: Page, stack: Stack) {
  const as = client(stack.apiUrl, stack.token)
  const listed = await as('GET', `/teams/${stack.teamId}/agent-runtimes`)
  const runtimeId = (listed.body as { runtimes: { id: string; label: string }[] }).runtimes.find(
    (runtime) => runtime.label.endsWith(' in E2E fixture agent'),
  )?.id

  must(typeof runtimeId === 'string', `the fixture agent, got ${listed.status}`)
  const asked = await as('POST', '/mcp', {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'nuphos_ask',
      arguments: {
        team_id: stack.teamId,
        session_id: randomUUID(),
        prompt: `Clear the build. E2E_PERMISSION_TITLED ${inTask}`,
        full_access: false,
        runtime_id: runtimeId,
        wait: false,
      },
    },
  })

  must(asked.status === 200, `the task to start, got ${asked.text}`)
  await page.getByRole('tab', { name: 'Tasks' }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: 'Clear the build' }).first().click()
  const approve = page.getByRole('button', { name: 'Approve once', exact: true }).last()

  await approve.waitFor({ state: 'visible', timeout: 60_000 })
  await page.screenshot({ path: `${artifacts}/approval-task-light.png` })
  await page.getByRole('button', { name: 'Deny', exact: true }).last().click()
  await until('the fixture to see the Task call denied', async () =>
    ran(stack.acpLog, inTask, 'permission-reject'),
  )
}
