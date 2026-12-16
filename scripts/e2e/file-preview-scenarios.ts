// #7256: the Files panel previews text files up to 5 MiB (locally and via runtime transfer),
// preserves Download on unpreviewable binaries, and rejects files over 5 MiB before upload.
import assert from 'node:assert/strict'

import { backendLines, backendLog } from './backend-log.ts'
import { artifacts } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const filePreviewScenarios: Scenario[] = [
  {
    name: 'Files previews 1 MiB text and offers Download for binaries locally and via runtime transfer',
    expected:
      /"(?:provider_error_code|error_code)":"file_too_large"|\/files\/(?:content|transfer).*"status":413/,
    run: async (page) => {
      await newTask(page)
      await send(page, 'Open them E2E_FILE_PREVIEW E2E_DELIVERY:file-preview')
      await page.getByText('ACK E2E_DELIVERY:file-preview').waitFor()

      // Linked files on this computer (read inline up to 5 MiB).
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

      // Browse the runtime workspace so path !== linkedPath (never readThisComputerFile).
      const from = backendLines()
      const prevTheme = await page.evaluate(() => document.documentElement.className)

      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      try {
        await page.getByRole('link', { name: 'workspace-anchor.txt' }).last().click()
        await page.getByText('anchor', { exact: true }).waitFor()

        await page.getByRole('button', { name: 'Workspace', exact: true }).click()
        await page.getByRole('button', { name: 'remote-fits.txt', exact: true }).click()
        await page.getByText('remote-fits-first-line').first().waitFor()
        await page.waitForTimeout(300)
        await page.screenshot({ path: `${artifacts}/files-remote-text-1mb.png` })

        await page.getByRole('button', { name: 'Workspace', exact: true }).click()
        await page.getByRole('button', { name: 'remote-archive.bin', exact: true }).click()
        await page.getByText('This file could not be previewed.').waitFor()
        await page.getByRole('button', { name: 'Download', exact: true }).waitFor()
        await page.waitForTimeout(300)
        await page.screenshot({ path: `${artifacts}/files-remote-binary-unavailable.png` })

        await page.getByRole('button', { name: 'Workspace', exact: true }).click()
        await page.getByRole('button', { name: 'remote-over.txt', exact: true }).click()
        await page.getByText('Files over 5 MB can be downloaded instead.').waitFor()
        await page.getByRole('button', { name: 'Download', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Close tab Files' }).click()
      } finally {
        await page.evaluate((theme) => {
          document.documentElement.className = theme
        }, prevTheme)
      }

      const lines = backendLog(from)
      const content413 = lines.filter((line) => /\/files\/content.*"status":413/.test(line))
      const transfer201 = lines.filter((line) => /\/files\/transfer.*"status":201/.test(line))
      const transfer413 = lines.filter((line) => /\/files\/transfer.*"status":413/.test(line))

      assert.ok(
        content413.length >= 3,
        `expected >=3 /files/content 413, got ${String(content413.length)}`,
      )
      assert.ok(
        transfer201.length >= 2,
        `expected >=2 /files/transfer 201, got ${String(transfer201.length)}`,
      )
      assert.ok(
        transfer413.length >= 1,
        `expected >=1 /files/transfer 413, got ${String(transfer413.length)}`,
      )
    },
  },
]
