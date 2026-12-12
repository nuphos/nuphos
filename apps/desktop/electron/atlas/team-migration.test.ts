import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, mock, test } from 'node:test'

import { decideErrorToast } from '../../src/api/errors.ts'

import type { IpcMainInvokeEvent } from 'electron'
import type { AddressInfo } from 'node:net'

let previewTeamImport: typeof import('./team-import.ts').previewTeamImport
let saveTeamExport: typeof import('./team-migration.ts').saveTeamExport
const event = { sender: { id: 1 } } as unknown as IpcMainInvokeEvent
const team = '000000000000000000000001'
let dir = ''
let picked = ''
let api = 'https://api.test'
let exportSignal: AbortSignal | undefined
// An earlier test replaces fetch twice, and restoreAll leaves the first mock in
// place, so a test that needs the network puts this one back itself.
const realFetch = globalThis.fetch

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
          api,
          token: 'token',
          signal: new AbortController().signal,
        }),
      accountSignal: () => exportSignal ?? new AbortController().signal,
      stillCurrent: () => {},
    },
  })
  ;({ previewTeamImport } = await import('./team-import.ts'))
  ;({ saveTeamExport } = await import('./team-migration.ts'))
})

afterEach(() => {
  mock.restoreAll()
  api = 'https://api.test'
  exportSignal = undefined
})
after(() => rm(dir, { recursive: true, force: true }))

const answer = (response: () => Response) =>
  mock.method(globalThis, 'fetch', () => Promise.resolve(response()))
const timeout = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')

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

test('an export that is not a team ZIP reports an error the toast shows', async () => {
  answer(() => Response.json({ ok: true }))
  const error = await saveTeamExport(event, team).catch((e: unknown) => e)

  assert.deepEqual(decideErrorToast(error), {
    action: 'show',
    description: 'The server did not return a team ZIP archive',
  })
})

test('an exported team ZIP over 100 MB reports an error the toast shows', async () => {
  answer(() => zip(100_000_001))
  const error = await saveTeamExport(event, team).catch((e: unknown) => e)

  assert.deepEqual(decideErrorToast(error), {
    action: 'show',
    description: 'Team ZIP exceeds 100 MB',
  })
})

test('a team ZIP export that times out before the response reports an error the toast shows', async () => {
  mock.method(globalThis, 'fetch', () => Promise.reject(timeout()))
  const error = await saveTeamExport(event, team).catch((e: unknown) => e)

  assert.deepEqual(decideErrorToast(error), {
    action: 'show',
    description: 'The export timed out after 2 minutes',
  })
})

test('a team ZIP export whose download runs out of time reports an error the toast shows', async () => {
  // A real server starts the ZIP and stalls, and the real fetch reads it: the
  // body ends with an AbortError while the signal's reason is the TimeoutError.
  let requests = 0
  const server = createServer((_request, response) => {
    requests += 1
    response.writeHead(200, { 'content-type': 'application/zip' })
    response.write(new Uint8Array(1024))
  })

  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
  api = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  exportSignal = AbortSignal.timeout(500)
  mock.method(globalThis, 'fetch', realFetch)
  const error = await saveTeamExport(event, team).catch((e: unknown) => e)

  server.closeAllConnections()
  server.close()
  assert.equal(requests, 1)
  assert.deepEqual(decideErrorToast(error), {
    action: 'show',
    description: 'The export timed out after 2 minutes',
  })
})
