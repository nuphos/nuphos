// A provider of its own for an agent on another computer, set in the app.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { add, install, shot, turn, turns } from './agent-provider-scenarios.ts'
import { anthropicStub } from './agent-provider-stubs.ts'
import { openRuntime } from './runtime-list.ts'
import { agentOnline, startSecondComputer } from './second-computer.ts'
import { escapeRuntimeSettings, openComputers } from './ui.ts'

import type { Scenario } from './ui.ts'

export const serverProviderScenarios: Scenario[] = [
  {
    // `nuphos agent`, as a Box or a server runs it: no window of its own to set a provider in.
    name: 'a Claude Code added on another computer from here runs on a gateway of its own, also after that computer restarts, until it is removed from here',
    run: async (page, stack) => {
      const computer = 'E2E gateway server'
      const label = 'Acme server'
      const gateway = await anthropicStub('Hello from the server’s gateway.')
      const host = await startSecondComputer(stack, computer)
      const keys = join(host.home, '.nuphos-agent', 'provider-keys.json')
      let uninstall = () => {}

      try {
        uninstall = await install('claude', '@anthropic-ai/claude-code@2.1.332', host.home)
        await add(
          page,
          'Claude Code',
          label,
          async () => {
            await page.getByRole('combobox', { name: 'Provider' }).click()
            await page.getByRole('option', { name: 'Custom endpoint' }).click()
            await page.getByLabel('Base URL').fill(gateway.url)
            await page.getByLabel('API key').fill('e2e-fictional-key')
            await page.getByLabel('Model IDs').fill('claude-e2e-model')
            // Tested from that computer, which has no agent yet.
            await page.getByRole('button', { name: 'Test connection' }).click()
            await page.getByText(/^Reached 127\.0\.0\.1/u).waitFor()
            await shot(page, '9-server-new')
          },
          computer,
        )
        await turn(page, computer, label, 'Hello from the server’s gateway.')
        if ((statSync(keys).mode & 0o777) !== 0o600)
          throw new Error('Another account on the computer can read the keys')

        await host.stop()
        await host.start()
        await agentOnline(stack, stack.token, host.deviceId)
        const before = turns(gateway.seen, /^\/v1\/messages(\?|$)/u).length

        await turn(page, computer, label, 'Hello from the server’s gateway.')
        const asked = turns(gateway.seen, /^\/v1\/messages(\?|$)/u)

        if (asked.length === before || asked.some((request) => !request.bearer))
          throw new Error(`Asked after the restart: ${JSON.stringify(asked)}`)

        await openComputers(page)
        await openRuntime(page, label)
        const card = page.getByRole('complementary', { name: new RegExp(label) })

        await card.getByText(/^127\.0\.0\.1:\d+ · claude-e2e-model$/u).waitFor()
        await shot(page, '10-server-details')
        await card.getByRole('button', { name: 'Remove', exact: true }).click()
        await card.getByRole('button', { name: 'Set up', exact: true }).waitFor()
        await shot(page, '11-server-removed')
        if (readFileSync(keys, 'utf8').includes('e2e-fictional-key'))
          throw new Error('The computer kept the key of a removed provider')
        await escapeRuntimeSettings(page)
      } finally {
        await host.stop()
        gateway.server.close()
        uninstall()
      }
    },
  },
]
