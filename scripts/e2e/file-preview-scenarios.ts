// #7256: the Files panel previews text files up to 5 MiB, and offers a download for one a byte over.
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const filePreviewScenarios: Scenario[] = [
  {
    name: 'Files previews a 900 KiB text file and offers a download for one over 5 MiB',
    run: async (page) => {
      await newTask(page)
      await send(page, 'Open them E2E_FILE_PREVIEW E2E_DELIVERY:file-preview')
      await page.getByText('ACK E2E_DELIVERY:file-preview').waitFor()

      await page.getByRole('link', { name: 'fits.txt' }).last().click()
      await page.getByText('fits-first-line').first().waitFor()
      await page.getByRole('button', { name: 'Close tab Files' }).click()

      await page.getByRole('link', { name: 'archive.bin' }).last().click()
      await page.getByText('This file could not be previewed.').waitFor()
      await page.getByRole('button', { name: 'Download', exact: true }).waitFor()
      await page.getByRole('button', { name: 'Close tab Files' }).click()

      await page.getByRole('link', { name: 'over.txt' }).last().click()
      await page.getByText('Files over 5 MB can be downloaded instead.').waitFor()
      await page.getByRole('button', { name: 'Close tab Files' }).click()
    },
  },
]
