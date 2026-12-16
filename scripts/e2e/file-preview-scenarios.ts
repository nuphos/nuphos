// #6043: preview up to 750 KiB and offer download above. #7244: Antigravity brain artifacts.
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { joinTeam } from './dashboard-scenarios.ts'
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
