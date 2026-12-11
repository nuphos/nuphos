import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import { BrowserWindow, dialog } from 'electron'

import { accountSignal, signedIn, stillCurrent } from '../account-request.ts'

import { buildAtlasError } from './error.ts'

import type { SignedIn } from '../account-request.ts'
import type { IpcMainInvokeEvent } from 'electron'

// The 120 s budget covers the download too. Before the response, fetch
// rejects with a TimeoutError; a body already streaming ends with an AbortError
// instead, so the signal's reason is the one to read. Neither has a backend
// code, so the export toast would drop it; give it one.
function timedOut(account: SignedIn, signal: AbortSignal, error: unknown) {
  const cause: unknown = signal.aborted ? signal.reason : error

  if (cause instanceof Error && cause.name === 'TimeoutError' && !account.signal.aborted)
    return buildAtlasError('The export timed out after 2 minutes', 'migration_timeout')

  return error
}

export async function saveTeamExport(event: IpcMainInvokeEvent, teamId: string): Promise<boolean> {
  if (!/^[a-f0-9]{24}$/.test(teamId)) throw new Error('Invalid team ID')
  const account = await signedIn()
  const parent = BrowserWindow.fromWebContents(event.sender)
  const chosen = await dialog.showSaveDialog(parent ?? (undefined as never), {
    title: 'Export team data',
    defaultPath: 'nuphos-team.zip',
    filters: [{ name: 'Team ZIP archive', extensions: ['zip'] }],
  })

  stillCurrent(account)
  if (chosen.canceled || !chosen.filePath) return false
  const signal = accountSignal(account, 120_000)
  const response = await fetch(`${account.api}/teams/${teamId}/migration/export`, {
    method: 'POST',
    headers: { authorization: `Bearer ${account.token}` },
    signal,
  }).catch((error: unknown) => {
    throw timedOut(account, signal, error)
  })

  stillCurrent(account)
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as {
      error?: { message?: string; code?: string }
    } | null

    throw buildAtlasError(
      failure?.error?.message ?? 'Could not export team data',
      failure?.error?.code,
    )
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('application/zip'))
    throw buildAtlasError(
      'The server did not return a team ZIP archive',
      'invalid_migration_archive',
    )
  const temporary = `${chosen.filePath}.${crypto.randomUUID()}.partial`
  let bytes = 0
  const bound = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      try {
        stillCurrent(account)
        bytes += chunk.byteLength
        if (bytes > 100_000_000) throw buildAtlasError('Team ZIP exceeds 100 MB', 'migration_limit')
        callback(null, chunk)
      } catch (error) {
        callback(error as Error)
      }
    },
  })

  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      bound,
      createWriteStream(temporary, { flags: 'wx', mode: 0o600 }),
    )
    stillCurrent(account)
    await rename(temporary, chosen.filePath)

    return true
  } catch (error) {
    throw timedOut(account, signal, error)
  } finally {
    await rm(temporary, { force: true })
  }
}
