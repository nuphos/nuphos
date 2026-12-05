// #5926: the Grok Bot import lists a computer that is offline as such and never takes it, so a
// pick always sticks and "Choose ZIP and preview" never greys out without a reason.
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
    name: 'the Grok Bot import marks an offline computer and keeps a runtime that can run',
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
        await page.getByRole('menuitem', { name: 'New Bot' }).click()
        await page.getByRole('button', { name: 'Import from Grok Bot…' }).click()
        const dialog = page.getByRole('dialog', { name: 'Import from Grok Bot' })
        const choose = dialog.getByRole('button', { name: 'Choose ZIP and preview' })
        const runtime = dialog.getByRole('button', { name: /^Runtime: / })
        const picked = await runtime.getAttribute('aria-label')

        must(
          picked !== 'Runtime: Choose a runtime',
          'the import to start on a runtime that can run',
        )
        must(await choose.isEnabled(), 'Choose ZIP to be enabled on a runtime that can run')

        await runtime.click()
        const row = page.getByRole('menu').getByRole('menuitem').filter({ hasText: OFFLINE })

        await row.waitFor()
        must((await row.innerText()).includes('Offline'), 'the offline computer to say so')
        must(
          (await row.getAttribute('aria-haspopup')) === null,
          'the offline computer to offer no agent to pick',
        )
        await page.emulateMedia({ colorScheme: 'light' })
        await page.screenshot({ path: `${artifacts}/bot-import-offline-computer-light.png` })
        await page.emulateMedia({ colorScheme: null })
        await page.keyboard.press('Escape')
        await page.getByRole('menu').first().waitFor({ state: 'hidden' })
        must(
          (await runtime.getAttribute('aria-label')) === picked && (await choose.isEnabled()),
          'the runtime that can run to stay picked',
        )
        await dialog.getByRole('button', { name: 'Close modal' }).click()
        await dialog.waitFor({ state: 'hidden' })
      } finally {
        boxRow(stack.mongoUri, { remove: deviceId })
      }
    },
  },
]
