// #7256: Files previews text up to 5 MiB (local & runtime transfer), preserves Download,
// and rejects >5 MiB before upload. #7244: Antigravity brain artifacts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { backendLines, backendLog } from './backend-log.ts'
import { joinTeam } from './dashboard-scenarios.ts'
import { artifacts } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

const ARTIFACT_PATH_RECORD = join(tmpdir(), 'nuphos-e2e-antigravity-artifact.txt')

async function findTask(stack: Stack, marker: string) {
  const search = encodeURIComponent(`E2E_DELIVERY:${marker}`)
  const response = await fetch(
    `${stack.apiUrl}/agent/conversations?teamId=${stack.teamId}&search=${search}`,
    { headers: { authorization: `Bearer ${stack.token}` } },
  )

  if (!response.ok) throw new Error(`conversations search answered ${String(response.status)}`)
  const { conversations } = (await response.json()) as {
    conversations: { sessionId: string; runtimeId?: string }[]
  }
  const task = conversations[0]

  if (!task?.sessionId || !task.runtimeId)
    throw new Error(`No conversation with runtimeId found for ${marker}`)

  return { sessionId: task.sessionId, runtimeId: task.runtimeId }
}

async function fetchRuntimeFile(
  stack: Stack,
  token: string,
  target: { runtimeId: string; sessionId: string; path: string },
) {
  const query = new URLSearchParams({ sessionId: target.sessionId, path: target.path })
  const url = `${stack.apiUrl}/teams/${stack.teamId}/agent-runtimes/${target.runtimeId}/files/content`
  const response = await fetch(`${url}?${query.toString()}`, {
    headers: { authorization: `Bearer ${token}` },
  })
  const body = (await response.json()) as {
    name?: string
    data?: string
    error?: { code?: string; message?: string }
  }

  return { status: response.status, body }
}

function assertArtifactRead(label: string, result: Awaited<ReturnType<typeof fetchRuntimeFile>>) {
  if (result.status !== 200)
    throw new Error(`${label}: got ${String(result.status)} (${result.body.error?.code ?? ''})`)
  if (result.body.name !== 'artifact-report.md')
    throw new Error(`${label}: unexpected filename ${result.body.name ?? ''}`)
  const decoded = Buffer.from(result.body.data ?? '', 'base64').toString('utf8')

  if (!decoded.includes('Artifact body from source task.'))
    throw new Error(`${label}: unexpected artifact content`)
}

export const filePreviewScenarios: Scenario[] = [
  {
    name: 'Files previews 1 MiB text and offers Download for binaries locally and via runtime transfer',
    expected:
      /"(?:provider_error_code|error_code)":"file_too_large"|\/files\/(?:content|transfer).*"status":413/,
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

      await page.getByRole('link', { name: 'linked-brief.docx' }).last().click()
      await page
        .getByRole('heading', { name: 'Northstar Q4 Operations Brief', exact: true })
        .waitFor()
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

        await page.getByRole('button', { name: 'Workspace', exact: true }).click()
        await page.getByRole('button', { name: 'remote-small.docx', exact: true }).click()
        await page.getByRole('heading', { name: 'Northstar Quick Notes', exact: true }).waitFor()

        await page.getByRole('button', { name: 'Workspace', exact: true }).click()
        await page.getByRole('button', { name: 'remote-large.docx', exact: true }).click()
        await page
          .getByRole('heading', { name: 'Northstar Q4 Operations Brief', exact: true })
          .waitFor()
        await page.locator('img[alt="Fictional regional throughput bar chart"]').waitFor()
        await page.waitForTimeout(300)
        await page.screenshot({ path: `${artifacts}/files-docx-light.png` })

        await page.evaluate(() => {
          document.documentElement.classList.remove('light')
          document.documentElement.classList.add('dark')
        })
        await page.waitForTimeout(300)
        await page.screenshot({ path: `${artifacts}/files-docx-dark.png` })

        await page.getByRole('button', { name: 'Workspace', exact: true }).click()
        await page.getByRole('button', { name: 'remote-huge.docx', exact: true }).click()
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
        content413.length >= 5,
        `expected >=5 /files/content 413, got ${String(content413.length)}`,
      )
      assert.ok(
        transfer201.length >= 3,
        `expected >=3 /files/transfer 201, got ${String(transfer201.length)}`,
      )
      assert.ok(
        transfer413.length >= 2,
        `expected >=2 /files/transfer 413, got ${String(transfer413.length)}`,
      )
    },
  },
  {
    name: 'Files previews an Antigravity artifact across same-owner Tasks and refuses tokens, dot-entries and non-owners',
    expected: /"(?:provider_error_code|error_code)":"(?:forbidden_path|not_found)"/,
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Write artifact E2E_ANTIGRAVITY_ARTIFACT E2E_DELIVERY:agy-artifact-own')
      await page.getByText('ACK E2E_DELIVERY:agy-artifact-own').waitFor()

      const artifactPath = readFileSync(ARTIFACT_PATH_RECORD, 'utf8').trim()
      const brainDir = dirname(artifactPath)
      const dotSecretPath = join(brainDir, '.system_generated', 'internal.txt')
      const tokenPath = join(dirname(dirname(brainDir)), 'antigravity-oauth-token')
      const task1 = await findTask(stack, 'agy-artifact-own')

      assertArtifactRead(
        'own artifact',
        await fetchRuntimeFile(stack, stack.token, { ...task1, path: artifactPath }),
      )
      for (const [label, blocked] of [
        ['dot-entry', dotSecretPath],
        ['oauth-token', tokenPath],
      ] as const) {
        const res = await fetchRuntimeFile(stack, stack.token, { ...task1, path: blocked })

        if (res.status !== 403 || res.body.error?.code !== 'forbidden_path')
          throw new Error(`${label}: got ${String(res.status)} (${res.body.error?.code ?? ''})`)
      }

      await newTask(page)
      await send(page, 'Cross task E2E_DELIVERY:agy-artifact-cross')
      await page.getByText('ACK E2E_DELIVERY:agy-artifact-cross').waitFor()
      const task2 = await findTask(stack, 'agy-artifact-cross')

      if (task2.sessionId === task1.sessionId)
        throw new Error('Cross-conversation test did not create a distinct Task')
      assertArtifactRead(
        'cross-conversation artifact',
        await fetchRuntimeFile(stack, stack.token, { ...task2, path: artifactPath }),
      )

      const viewer = await joinTeam(stack, 'file-viewer')
      const viewerResult = await fetchRuntimeFile(stack, viewer.token, {
        ...task1,
        path: artifactPath,
      })

      if (viewerResult.status !== 404)
        throw new Error(`non-owner: got ${String(viewerResult.status)}`)
    },
  },
]
