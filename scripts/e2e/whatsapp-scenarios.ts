// Scenarios about connecting WhatsApp from the Connectors dialog, against the real backend and
// a stubbed WhatsApp API (whatsapp-stub.ts), so only the Nuphos side is exercised.
import assert from 'node:assert/strict'

import { artifacts } from './processes.ts'
import { WHATSAPP_GOOD_KEY, whatsappKeysSeen } from './whatsapp-stub.ts'

import type { Scenario } from './ui.ts'

export const whatsappScenarios: Scenario[] = [
  {
    name: 'a WhatsApp key is rejected, then connected, shown again on reopen, and disconnected',
    // The refused key is the 400 the backend logs.
    expected: /invalid_whatsapp_key/,
    run: async (page) => {
      const connectors = page.getByRole('dialog', { name: 'Connectors', exact: true })
      const open = async () => {
        // Closing the service dialog can leave the Connectors dialog open behind it.
        if (!(await connectors.isVisible())) {
          await page.getByRole('button', { name: 'Connectors' }).click()
        }
        await page.getByRole('button', { name: 'Add WhatsApp', exact: true }).click()

        return page.getByRole('dialog', { name: 'Connect WhatsApp', exact: true })
      }
      const dialog = await open()
      const status = dialog.getByTestId('whatsapp-status')

      await status.getByText('Not connected', { exact: true }).waitFor()
      await page.screenshot({ path: `${artifacts}/whatsapp-not-connected.png` })

      await dialog.getByLabel('API key').fill('a-key-the-stub-refuses')
      await dialog.getByRole('button', { name: 'Connect', exact: true }).click()
      await page.getByRole('alert').getByText('Could not connect WhatsApp').waitFor()
      await status.getByText('Not connected', { exact: true }).waitFor()
      await page.screenshot({ path: `${artifacts}/whatsapp-key-rejected.png` })

      await dialog.getByLabel('API key').fill(WHATSAPP_GOOD_KEY)
      await dialog.getByRole('button', { name: 'Connect', exact: true }).click()
      await status.getByText('Connected', { exact: true }).waitFor()
      await page.screenshot({ path: `${artifacts}/whatsapp-connected.png` })

      await dialog.getByLabel('Close modal').click()
      const reopened = await open()

      await reopened
        .getByTestId('whatsapp-status')
        .getByText('Connected', { exact: true })
        .waitFor()
      await reopened.getByRole('button', { name: 'Disconnect', exact: true }).click()
      await reopened
        .getByTestId('whatsapp-status')
        .getByText('Not connected', { exact: true })
        .waitFor()
      await reopened.getByLabel('Close modal').click()
      if (await connectors.isVisible()) await connectors.getByLabel('Close modal').click()

      const seen = whatsappKeysSeen()

      assert.ok(seen.includes('a-key-the-stub-refuses'), 'the backend checked the refused key')
      assert.ok(seen.includes(WHATSAPP_GOOD_KEY), 'the backend checked the good key')
    },
  },
]
