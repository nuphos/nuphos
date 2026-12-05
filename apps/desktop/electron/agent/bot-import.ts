import { open, writeFile } from 'node:fs/promises'

import { dialog } from 'electron'
import { strToU8, zipSync } from 'fflate'

import { accountSignal, stillCurrent } from '../account-request.ts'

import { botTemplateBundle } from './bot-templates.ts'
import { agentAccount, callJson } from './http.ts'
import nubie from './nubie-onboarding.json' with { type: 'json' }
import { starterGreeting } from './starter-greeting.ts'
import { starterInstructions } from './starter-instructions.ts'

import type {
  BotImportPreview,
  BotImportSelection,
  BotImportTarget,
  StarterBotOptions,
} from '../../src/api/bot-import-types.ts'

const limit = 100 * 1024 * 1024
const query = (target: BotImportTarget) => `?${new URLSearchParams(target).toString()}`

/** The ZIP a person picks, read whole; null when they cancel. Previewed once its runtime is up. */
export async function pickBotImport() {
  const chosen = await dialog.showOpenDialog({
    title: 'Choose a Grok Bot export',
    properties: ['openFile'],
    filters: [{ name: 'Nuphos Bot bundle', extensions: ['zip'] }],
  })
  const path = chosen.filePaths[0]

  if (chosen.canceled || !path) return null
  const handle = await open(path, 'r')

  try {
    const stat = await handle.stat()

    if (!stat.isFile() || stat.size > limit) throw new Error('Choose a ZIP smaller than 100 MiB')
    const stream = handle.createReadStream({ start: 0, end: limit, autoClose: false })
    const chunks: Buffer[] = []
    let bytes = 0

    for await (const chunk of stream) {
      const data = Buffer.from(chunk as Uint8Array)

      bytes += data.length
      if (bytes > limit) throw new Error('Choose a ZIP smaller than 100 MiB')
      chunks.push(data)
    }

    return Buffer.concat(chunks)
  } finally {
    await handle.close()
  }
}

export async function chooseBotImport(
  target: BotImportTarget,
  newCopy: boolean | string,
  template: { id: string; version: string },
): Promise<BotImportPreview> {
  // A template is always imported as it is now in the catalog, whichever version linked to it.
  return previewBotImport(target, await botTemplateBundle(template.id), newCopy)
}

export function previewStarterBot(target: BotImportTarget, options: StarterBotOptions) {
  const [template] = nubie.bots
  const manifest = {
    ...nubie,
    bots: [
      {
        ...template,
        name: options.name,
        greeting: starterGreeting(options.locale, options.connectorNames, target.agentRuntime),
        // Decided by where it was actually placed; the screen never says.
        instructions: starterInstructions({
          locale: options.locale,
          connectorNames: options.connectorNames,
          agentRuntime: target.agentRuntime,
          template: template.instructions,
        }),
      },
    ],
  }
  const bytes = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)) })

  return previewBotImport(target, bytes, false)
}

export async function previewBotImport(
  target: BotImportTarget,
  bytes: Uint8Array,
  newCopy: boolean | string,
) {
  const account = await agentAccount()
  const copyId = typeof newCopy === 'string' ? newCopy : crypto.randomUUID()
  const copyQuery = newCopy ? `&copyId=${encodeURIComponent(copyId)}` : ''
  const route = `/agent/bot-imports/preview${query(target)}${copyQuery}`
  const response = await fetch(`${account.api}${route}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${account.token}`, 'content-type': 'application/zip' },
    signal: accountSignal(account, 120_000),
    body: Uint8Array.from(bytes),
  })

  stillCurrent(account)
  if (!response.ok) {
    if (response.status === 404)
      throw new Error(
        'This Nuphos server does not support Bot imports. Update it before importing.',
      )
    const failure = (await response.json().catch(() => null)) as {
      error?: { message?: string }
    } | null

    // A proxy in front of the server (an ingress body limit, a gateway) answers without the
    // backend's JSON, so name what it refused instead of blaming the export.
    throw new Error(
      failure?.error?.message ??
        (response.status === 413
          ? 'This Nuphos server does not accept a ZIP this large. Remove large files from the export, or ask its admin to raise the upload limit.'
          : `The Nuphos server did not accept the export (HTTP ${String(response.status)}).`),
    )
  }

  return (await response.json()) as BotImportPreview
}

export function applyBotImport(target: BotImportTarget, id: string, selection: BotImportSelection) {
  return callJson<BotImportPreview>(
    'POST',
    `/agent/bot-imports/${encodeURIComponent(id)}/apply${query(target)}`,
    selection,
    120_000,
  )
}

export function getBotImportStatus(target: BotImportTarget, id: string) {
  return callJson<BotImportPreview>(
    'GET',
    `/agent/bot-imports/${encodeURIComponent(id)}${query(target)}`,
  )
}

export async function saveGrokExportSkill() {
  const account = await agentAccount()
  const response = await fetch(`${account.api}/agent/bot-imports/export-skill`, {
    headers: { authorization: `Bearer ${account.token}` },
    signal: accountSignal(account, 30_000),
  })

  stillCurrent(account)
  if (!response.ok) throw new Error('Could not load export instructions')
  const text = await response.text()
  const selected = await dialog.showSaveDialog({
    title: 'Save Grok Bot export skill',
    defaultPath: 'SKILL.md',
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  })

  if (selected.canceled || !selected.filePath) return
  await writeFile(selected.filePath, text, { mode: 0o600 })
}
