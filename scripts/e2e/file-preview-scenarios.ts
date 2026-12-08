// #6043: the Files panel previews a text file up to 750 KiB, and offers a download for one a byte over.
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const filePreviewScenarios: Scenario[] = [
  {
    name: 'Files previews a 600 KiB text file and offers a download for one over 750 KiB',
    run: async (page) => {
      await newTask(page)
      await send(page, 'Open them E2E_FILE_PREVIEW E2E_DELIVERY:file-preview')
      await page.getByText('ACK E2E_DELIVERY:file-preview').waitFor()

      await page.getByRole('link', { name: 'fits.txt' }).last().click()
      await page.getByText('fits-first-line').first().waitFor()
      await page.getByRole('button', { name: 'Close tab Files' }).click()

      await page.getByRole('link', { name: 'over.txt' }).last().click()
      await page.getByText('Files over 750 KiB can be downloaded instead.').waitFor()
      await page.getByRole('button', { name: 'Close tab Files' }).click()
    },
  },
]
