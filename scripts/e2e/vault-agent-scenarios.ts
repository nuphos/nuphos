// An agent reads a Vault item shared with the computer the app runs on: the app opens it with
// its own key into a file, and the value reaches neither the agent nor the backend.
import { randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

import { agentLog } from './agent-log.ts'
import { appDeviceId, backendLog } from './backend-log.ts'
import { calledTool } from './computer-scenarios.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

/** A tool's JSON answer, out of the MCP result the fixture logged. */
const answerOf = <T>(raw: string) => {
  const result = JSON.parse(raw) as { content?: { text?: string }[] }

  return JSON.parse(result.content?.[0]?.text ?? raw) as T
}

export const vaultAgentScenarios: Scenario[] = [
  {
    name: 'an agent lists the Vault items shared with this computer and opens one there',
    run: async (page, stack) => {
      const value = `fictional-e2e-${randomUUID()}`

      // This app joins the Vault and saves an item, which goes to this computer.
      await page
        .getByRole('button', { name: /^Search/ })
        .first()
        .click()
      await page.getByPlaceholder(/^Search Bots/).fill('User settings')
      await page.getByRole('option', { name: 'User settings' }).first().click()
      await page.getByRole('button', { name: 'Vault', exact: true }).click()
      await page.getByRole('button', { name: 'Add this computer' }).click()
      await page.getByRole('textbox', { name: 'Name' }).fill('agent-token')
      await page.getByRole('textbox', { name: 'Value' }).fill(value)
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByText('Saved agent-token').waitFor()
      await page.keyboard.press('Escape')

      await newTask(page)
      const device = appDeviceId(stack)

      await send(
        page,
        `List it E2E_CALL vault_list ${JSON.stringify({ label: 'List', device })} E2E_DELIVERY:vault-listed`,
      )
      await page.getByText('ACK E2E_DELIVERY:vault-listed').waitFor()
      const listed = answerOf<{ items?: { userId: string; item: string }[] }>(
        await calledTool(stack, 'vault_list'),
      )
      const owner = listed.items?.find((entry) => entry.item === 'agent-token')?.userId

      if (!owner) throw new Error(`vault_list did not list the item: ${JSON.stringify(listed)}`)
      const args = JSON.stringify({ label: 'Open', owner, item: 'agent-token', device })

      await send(page, `Open it E2E_CALL vault_get ${args} E2E_DELIVERY:vault-opened`)
      await page.getByText('ACK E2E_DELIVERY:vault-opened').waitFor()
      const answer = await calledTool(stack, 'vault_get')
      const { path } = answerOf<{ path?: string }>(answer)

      if (!path) throw new Error(`vault_get answered without a path: ${answer}`)
      if (readFileSync(path, 'utf8') !== value) throw new Error('The file holds another value')
      if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('Others may read the file')
      if (JSON.stringify(agentLog(stack)).includes(value) || backendLog().join().includes(value))
        throw new Error('The value reached the agent or the backend')
    },
  },
]
