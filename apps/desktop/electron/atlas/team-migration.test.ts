import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, mock, test } from 'node:test'

import { decideErrorToast } from '../../src/api/errors.ts'

import type { IpcMainInvokeEvent } from 'electron'

let previewTeamImport: typeof import('./team-import.ts').previewTeamImport
let saveTeamExport: typeof import('./team-migration.ts').saveTeamExport
const event = { sender: { id: 1 } } as unknown as IpcMainInvokeEvent
const team = '000000000000000000000001'
let dir = ''
let picked = ''

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'team-migration-'))
  picked = join(dir, 'team.zip')
  mock.module('electron', {
    namedExports: {
      BrowserWindow: { fromWebContents: () => null },
      dialog: {
        showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [picked] }),
        showSaveDialog: () => Promise.resolve({ canceled: false, filePath: picked }),
      },
    },
  })
  mock.module('../account-request.ts', {
    namedExports: {
      signedIn: () =>
        Promise.resolve({
          api: 'https://api.test',
          token: 'token',
          signal: new AbortController().signal,
        }),
      accountSignal: () => {},
      stillCurrent: () => {},
    },
  })
  ;({ previewTeamImport } = await import('./team-import.ts'))
  ;({ saveTeamExport } = await import('./team-migration.ts'))
})

afterEach(() => mock.restoreAll())
after(() => rm(dir, { recursive: true, force: true }))

const answer = (response: () => Response) =>
  mock.method(globalThis, 'fetch', () => Promise.resolve(response()))

function zip(size: number) {
  const chunk = new Uint8Array(1024 * 1024)
  let left = size

  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left === 0) return controller.close()
        const next = chunk.subarray(0, Math.min(left, chunk.byteLength))

        left -= next.byteLength
        controller.enqueue(next)
      },
    }),
    { headers: { 'content-type': 'application/zip' } },
  )
}

test('a picked team ZIP over 100 MB is refused, and one of exactly 100 MB is sent', async () => {
  answer(() => Response.json({ error: { message: 'sent' } }, { status: 400 }))
  await writeFile(picked, '')
  await truncate(picked, 100_000_001)
  await assert.rejects(() => previewTeamImport(event), /Team ZIP exceeds 100 MB/u)
  await truncate(picked, 100_000_000)
  await assert.rejects(() => previewTeamImport(event), /sent/u)
})

test('a picked team ZIP over 100 MB reports an error the toast shows', async () => {
  await writeFile(picked, '')
  await truncate(picked, 100_000_001)
  const error = await previewTeamImport(event).catch((e: unknown) => e)

  assert.deepEqual(decideErrorToast(error), {
    action: 'show',
    description: 'Team ZIP exceeds 100 MB',
  })
})

test('a team ZIP upload that times out reports an error the toast shows', async () => {
  await writeFile(picked, 'zip')
  mock.method(globalThis, 'fetch', () =>
    Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
  )
  const error = await previewTeamImport(event).catch((e: unknown) => e)

  assert.deepEqual(decideErrorToast(error), {
    action: 'show',
    description: 'The upload timed out after 2 minutes',
  })
})

test('an exported team ZIP over 100 MB is not saved, and one of exactly 100 MB is', async () => {
  await rm(picked, { force: true })
  answer(() => zip(100_000_001))
  await assert.rejects(() => saveTeamExport(event, team), /Team ZIP exceeds 100 MB/u)
  await assert.rejects(() => stat(picked), { code: 'ENOENT' })
  answer(() => zip(100_000_000))
  assert.equal(await saveTeamExport(event, team), true)
  assert.equal((await stat(picked)).size, 100_000_000)
})
