// #6043: the Files panel previews a text file up to 750 KiB, and offers a download for one a byte over.
// #7244: Antigravity brain artifacts preview in their own Task and in another Task of the same
// owner, while dot-entries and non-owners stay refused and error/breadcrumb states stay clean.
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { joinTeam } from './dashboard-scenarios.ts'
import { artifacts } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

const ARTIFACT_PATH_RECORD = join(tmpdir(), 'nuphos-e2e-antigravity-artifact.txt')
const CLOSE_FILES = 'Close tab Files'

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
    name: 'Files previews a 600 KiB text file and offers a download for one over 750 KiB',
    run: async (page) => {
      await newTask(page)
      await send(page, 'Open them E2E_FILE_PREVIEW E2E_DELIVERY:file-preview')
      await page.getByText('ACK E2E_DELIVERY:file-preview').waitFor()

      await page.getByRole('link', { name: 'fits.txt' }).last().click()
      await page.getByText('fits-first-line').first().waitFor()
      await page.getByRole('button', { name: CLOSE_FILES }).click()

      await page.getByRole('link', { name: 'over.txt' }).last().click()
      await page.getByText('Files over 750 KiB can be downloaded instead.').waitFor()
      await page.getByRole('button', { name: CLOSE_FILES }).click()
    },
  },
  {
    name: 'Files previews an Antigravity artifact across same-owner Tasks and refuses dot-entries and non-owners',
    expected: /"(?:provider_error_code|error_code)":"(?:forbidden_path|file_not_found|not_found)"/,
    run: async (page, stack) => {
      await newTask(page)
      await page.evaluate(() => document.documentElement.classList.replace('dark', 'light'))
      await send(page, 'Write artifact E2E_ANTIGRAVITY_ARTIFACT E2E_DELIVERY:agy-artifact-own')
      await page.getByText('ACK E2E_DELIVERY:agy-artifact-own').waitFor()

      const artifactPath = readFileSync(ARTIFACT_PATH_RECORD, 'utf8').trim()
      const dotSecretPath = join(dirname(artifactPath), '.system_generated', 'internal.txt')
      const task1 = await findTask(stack, 'agy-artifact-own')

      // Own-conversation Antigravity brain artifact succeeds through the real backend and tunnel.
      assertArtifactRead(
        'own artifact',
        await fetchRuntimeFile(stack, stack.token, { ...task1, path: artifactPath }),
      )

      // Dot-entries inside the same Antigravity brain directory stay forbidden.
      const dotResult = await fetchRuntimeFile(stack, stack.token, {
        ...task1,
        path: dotSecretPath,
      })

      if (dotResult.status !== 403 || dotResult.body.error?.code !== 'forbidden_path')
        throw new Error(
          `dot-entry: got ${String(dotResult.status)} (${dotResult.body.error?.code ?? ''})`,
        )

      // /workspace preview goes through the real backend and shows the "Project" breadcrumb root.
      await page.getByRole('link', { name: 'project-note.md' }).last().click()
      await page.getByText('Inside project workspace.').first().waitFor()
      await page.getByRole('button', { name: 'Project', exact: true }).first().waitFor()
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(artifacts, 'files-workspace-project-breadcrumb.png') })
      await page.getByRole('button', { name: CLOSE_FILES }).click()

      // Missing /workspace file shows the "This file is gone" state with no Retry button.
      await page.getByRole('link', { name: 'gone-note.md' }).last().click()
      await page.getByText('This file is gone').waitFor()
      await page.getByText('It was moved or deleted on the computer.').waitFor()
      if ((await page.getByRole('button', { name: /^(?:Try again|Retry)$/ }).count()) !== 0)
        throw new Error('Missing file error should not show a Retry button')
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(artifacts, 'files-error-not-found.png') })
      await page.getByRole('button', { name: CLOSE_FILES }).click()

      // A second Task of the same owner opens Task 1's Antigravity artifact via cross-conversation resolution.
      await newTask(page)
      await page.evaluate(() => document.documentElement.classList.replace('dark', 'light'))
      await send(page, 'Open artifact E2E_CROSS_CONV_ARTIFACT E2E_DELIVERY:agy-artifact-cross')
      await page.getByText('ACK E2E_DELIVERY:agy-artifact-cross').waitFor()

      const task2 = await findTask(stack, 'agy-artifact-cross')

      if (task2.sessionId === task1.sessionId)
        throw new Error('Cross-conversation test did not create a distinct Task')
      assertArtifactRead(
        'cross-conversation artifact',
        await fetchRuntimeFile(stack, stack.token, { ...task2, path: artifactPath }),
      )

      // Clicking the artifact link in Task 2 renders the file with a filename-only breadcrumb.
      await page.getByRole('link', { name: 'artifact-report.md' }).last().click()
      await page.getByText('Artifact body from source task.').first().waitFor()
      if ((await page.getByText('antigravity-home').count()) !== 0)
        throw new Error('Artifact preview leaked internal antigravity-home path')
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(artifacts, 'files-antigravity-artifact-cross-conv.png') })
      await page.getByRole('button', { name: CLOSE_FILES }).click()

      // A non-owner teammate cannot read the owner's Antigravity artifact.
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
