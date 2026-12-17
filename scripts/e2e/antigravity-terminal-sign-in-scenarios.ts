// An Antigravity that is not signed in signs in with the CLI's own wizard, in a terminal in its sign-in dialog.
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'

import { artifacts, home } from './processes.ts'
import { openComputers } from './ui.ts'

import type { Scenario } from './ui.ts'

export const antigravityTerminalSignInScenarios: Scenario[] = [
  {
    name: 'an Antigravity that is not signed in signs in with its own wizard in a terminal of the sign-in dialog',
    run: async (page, stack) => {
      const agy = join(home, '.local', 'bin', 'agy')
      const label = 'E2E wizard'
      let deviceId: string | undefined

      mkdirSync(dirname(agy), { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-agy-wizard.mjs'), agy)
      chmodSync(agy, 0o755)
      try {
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        ;({ deviceId } = await page.evaluate(() => window.api.localRuntimeRefresh()))
        await openComputers(page)
        await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
        await page.getByRole('menuitem', { name: 'Antigravity', exact: true }).click()
        await page.getByLabel('Runtime name').fill(label)
        await page.getByRole('button', { name: 'Continue' }).click()
        await page.getByRole('button', { name: 'Sign in in a terminal' }).click()

        // The wizard runs with the runtime's own home and file token storage, as main prepared it.
        await page.getByText('Press Enter to sign in with your business account').first().waitFor()
        await page.getByText('file storage 1').first().waitFor()
        await page.getByRole('button', { name: 'Check sign-in' }).click()
        await page.getByRole('alert').getByText('Not signed in yet').waitFor()
        await page.screenshot({ path: join(artifacts, 'antigravity-terminal-1-wizard.png') })

        // An error toast stays until dismissed; take it away so the ready state is shot without it.
        await page.evaluate(() => {
          const region = document.querySelector('[aria-label="Notifications"]')

          region?.replaceChildren()
        })
        await page.locator('.xterm').click()
        await page.keyboard.press('Enter')
        await page.getByText('Signed in. You can close this terminal.').first().waitFor()
        await page.getByRole('button', { name: 'Check sign-in' }).click()
        await page.getByText(/ is ready on /).waitFor({ timeout: 60_000 })
        await page.screenshot({ path: join(artifacts, 'antigravity-terminal-2-ready.png') })
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        await page.evaluate(
          async ({ teamId, deviceId, label }) => {
            const found = (await window.api.atlasListRuntimeInstances(teamId)).find(
              (instance) => instance.label === label,
            )

            if (found) await window.api.boxRemoveAgent(deviceId, teamId, found.id)
          },
          { teamId: stack.teamId, deviceId: deviceId ?? '', label },
        )
        rmSync(agy, { force: true })
        await page.evaluate(() => window.api.localRuntimeRefresh())
      }
    },
  },
]
