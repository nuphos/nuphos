// #5926: the Grok Bot import asks for no runtime, so "Choose ZIP…" never greys out
// because no computer can run, whatever computers the person has.
import { randomUUID } from 'node:crypto'

import { boxRow, me } from './box-scenarios.ts'
import { artifacts } from './processes.ts'

import type { Scenario } from './ui.ts'

const OFFLINE = 'E2E Import Offline Mac'

function must(ok: boolean, message: string) {
  if (!ok) throw new Error(message)
}

export const botImportRuntimeScenarios: Scenario[] = [
  {
    name: 'the Grok Bot import asks for no runtime and always offers the ZIP',
    run: async (page, stack) => {
      // One of the person's own computers that has not connected: no presence, so offline.
      const deviceId = randomUUID()

      boxRow(stack.mongoUri, {
        userId: await me(stack),
        deviceId,
        label: OFFLINE,
        platform: 'darwin',
        allowLocalExec: true,
        agents: [{ provider: 'claude-code', signedIn: true }],
        access: [{ teamId: stack.teamId, everyone: false, userIds: [], managerIds: [] }],
      })
      try {
        await page.evaluate(() =>
          window.dispatchEvent(new Event('nuphos:runtime-instances-changed')),
        )
        await page.getByRole('tab', { name: /^Bots/ }).click()
        await page.getByRole('button', { name: 'New', exact: true }).click()
        await page.getByRole('menuitem', { name: 'Import from another app…' }).click()
        await page
          .getByRole('dialog', { name: 'Import from another app' })
          .getByRole('button', { name: /^Grok Bot/ })
          .click()
        const dialog = page.getByRole('dialog', { name: 'Import from Grok Bot' })
        const choose = dialog.getByRole('button', { name: 'Choose ZIP…' })

        must(
          (await dialog.getByRole('button', { name: /^Runtime: / }).count()) === 0,
          'the import to ask for no runtime',
        )
        must(await choose.isEnabled(), 'Choose ZIP to be enabled with an offline computer around')
        await page.emulateMedia({ colorScheme: 'light' })
        await page.screenshot({ path: `${artifacts}/bot-import-no-runtime-light.png` })
        await page.emulateMedia({ colorScheme: null })
        await dialog.getByRole('button', { name: 'Close modal' }).click()
        await dialog.waitFor({ state: 'hidden' })
      } finally {
        boxRow(stack.mongoUri, { remove: deviceId })
      }
    },
  },
]
