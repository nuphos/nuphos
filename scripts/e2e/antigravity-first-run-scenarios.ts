// #7482: an Antigravity with no runtime yet takes its Gemini key in the new runtime dialog.
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'

import { shots } from './custom-provider-scenarios.ts'
import { home } from './processes.ts'
import { openComputers } from './ui.ts'

import type { Scenario } from './ui.ts'

export const antigravityFirstRunScenarios: Scenario[] = [
  {
    // #7482: an Antigravity with no runtime yet takes its Gemini key in the new runtime dialog.
    name: 'a first Antigravity on this computer is added with a Gemini API key from the new runtime dialog',
    run: async (page, stack) => {
      const agy = join(home, '.local', 'bin', 'agy')
      const label = 'E2E Gemini key'
      let deviceId: string | undefined

      mkdirSync(dirname(agy), { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-agy.mjs'), agy)
      chmodSync(agy, 0o755)
      try {
        ;({ deviceId } = await page.evaluate(() => window.api.localRuntimeRefresh()))
        await openComputers(page)
        await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
        await page.getByRole('menuitem', { name: 'Antigravity', exact: true }).click()
        await page.getByLabel('Runtime name').fill(label)
        await page.getByRole('combobox', { name: 'Provider' }).click()
        const options = await page.getByRole('option').allTextContents()

        if (!options.some((name) => /Custom endpoint/u.test(name)) || options.length !== 3)
          throw new Error(`Provider choices: ${JSON.stringify(options)}`)
        await shots(page, 'antigravity-first-1-dialog')
        await page.getByRole('option', { name: 'Custom endpoint' }).click()
        await page.getByLabel('Base URL').fill('http://127.0.0.1:9/gemini')
        await page.getByLabel('API key').fill('gm-e2e-fictional')
        await shots(page, 'antigravity-first-2-key')
        await page.getByRole('button', { name: 'Continue' }).click()
        await page.getByText(/ is ready on /).waitFor({ timeout: 60_000 })
        await shots(page, 'antigravity-first-3-ready')
        await page.getByRole('button', { name: 'Done', exact: true }).click()
        await page.getByText('Back to app', { exact: true }).click()

        await openComputers(page)
        await page.getByRole('button', { name: `Open ${label} details` }).click()
        const card = page.getByRole('complementary', { name: new RegExp(label) })

        await card.getByRole('button', { name: 'Edit', exact: true }).click()
        await card.getByText('•••• saved').waitFor()
        await shots(page, 'antigravity-first-4-saved')
        await card.getByRole('button', { name: 'Cancel', exact: true }).click()
        await page.keyboard.press('Escape')
        await page.getByText('Back to app', { exact: true }).waitFor({ state: 'detached' })
      } finally {
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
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
