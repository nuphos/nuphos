// #6026: a tool call a Task waits on is listed in the Inbox, answered there, and gone once answered.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { client, must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'

import type { Scenario } from './ui.ts'

const marker = 'E2E_DELIVERY:approval-inbox'

export const approvalInboxScenario: Scenario = {
  name: 'a tool approval is listed in the Inbox, where Approve once lets the call run',
  run: async (page, stack) => {
    const as = client(stack.apiUrl, stack.token)
    const listed = await as('GET', `/teams/${stack.teamId}/agent-runtimes`)
    const runtimeId = (listed.body as { runtimes: { id: string; label: string }[] }).runtimes.find(
      (runtime) => runtime.label === 'E2E fixture agent',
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
          prompt: `Run an inbox command. E2E_PERMISSION ${marker}`,
          full_access: false,
          runtime_id: runtimeId,
          wait: false,
        },
      },
    })

    must(asked.status === 200, `the task to start, got ${asked.text}`)
    await page.getByRole('tab', { name: 'Inbox' }).click()
    const row = page.locator('[data-inbox-question^="tool-approval:"]').first()

    await row.waitFor({ state: 'visible', timeout: 60_000 })
    await row.click()
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark')
      document.documentElement.classList.add('light')
    })
    await page
      .getByRole('heading', { name: /^Authorization required/ })
      .first()
      .waitFor()
    await page.screenshot({ path: `${artifacts}/approval-inbox-light.png` })
    await page.getByRole('button', { name: 'Approve once', exact: true }).click()
    await until('the fixture to run the call', async () =>
      readFileSync(stack.acpLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .some((event) => event.marker === marker && event.event === 'permission-allow'),
    )
    await row.waitFor({ state: 'detached' })
  },
}
