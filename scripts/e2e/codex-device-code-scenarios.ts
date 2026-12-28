// Codex's device sign-in keeps its Copy button inside the dialog, however long the code is.
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'

import { shots } from './custom-provider-scenarios.ts'
import { home } from './processes.ts'
import { openComputers } from './ui.ts'

import type { Scenario } from './ui.ts'

export const codexDeviceCodeScenarios: Scenario[] = [
  {
    name: 'the Copy button of a nine-character Codex sign-in code stays inside the dialog',
    run: async (page, stack) => {
      const codex = join(home, '.local', 'bin', 'codex')
      const label = 'E2E device code'
      const theme = await page.evaluate(() => document.documentElement.className)
      let deviceId: string | undefined

      mkdirSync(dirname(codex), { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-codex-device.mjs'), codex)
      chmodSync(codex, 0o755)
      try {
        ;({ deviceId } = await page.evaluate(() => window.api.localRuntimeRefresh()))
        await openComputers(page)
        await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
        await page.getByRole('menuitem', { name: 'Codex', exact: true }).click()
        await page.getByLabel('Runtime name').fill(label)
        await page.getByRole('button', { name: 'Continue' }).click()
        const copy = page.getByRole('button', { name: 'Copy sign-in code' })

        await copy
          .or(page.getByRole('button', { name: /^ChatGPT account/u }))
          .first()
          .waitFor({
            timeout: 60_000,
          })
        // Codex may offer its account or an API key first.
        if (!(await copy.isVisible()))
          await page.getByRole('button', { name: /^ChatGPT account/u }).click()
        await copy.waitFor({ timeout: 60_000 })
        await page.getByLabel('WXYZ-MW8QG').waitFor()
        await shots(page, 'codex-device-code')
        // The paragraph above the code spans the dialog's content.
        const { right, edge } = await copy.evaluate((button) => {
          const text = button.parentElement?.previousElementSibling

          return {
            right: button.getBoundingClientRect().right,
            edge: text?.getBoundingClientRect().right ?? 0,
          }
        })

        if (right > edge + 0.5)
          throw new Error(
            `Copy ends at ${String(right)}px, past the dialog's content at ${String(edge)}px`,
          )
      } finally {
        await page.evaluate((theme) => {
          document.documentElement.className = theme
        }, theme)
        await page.keyboard.press('Escape')
        await page.evaluate(
          async ({ teamId, deviceId, label }) => {
            const found = (await window.api.atlasListRuntimeInstances(teamId)).find(
              (instance) => instance.label === label,
            )

            if (found) await window.api.boxRemoveAgent(deviceId, teamId, found.id)
          },
          { teamId: stack.teamId, deviceId: deviceId ?? '', label },
        )
        rmSync(codex, { force: true })
        await page.evaluate(() => window.api.localRuntimeRefresh())
        const back = page.getByText('Back to app', { exact: true })

        if (await back.isVisible()) await back.click()
      }
    },
  },
]
