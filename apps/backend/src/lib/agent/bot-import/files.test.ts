import { afterEach, expect, test } from 'bun:test'
import { strToU8, zipSync } from 'fflate'

import { useFileTransferService } from '@/lib/test/doubles/file-transfer-service'

import { readBotBundle } from './archive'
import { importBotFiles } from './files'

import type { ImportBatch, ImportItem } from './batch'

const realFetch = globalThis.fetch

useFileTransferService({
  createTransfer: () =>
    Promise.resolve({ groupId: 'group', files: [{ uploadUrl: 'https://storage.test/put' }] }),
})

afterEach(() => {
  globalThis.fetch = realFetch
})

test('a stored ZIP entry uploads only its own bytes', async () => {
  const data = Uint8Array.from({ length: 4096 }, (_, index) => (index * 7) % 251)
  const manifest = {
    format: 'nuphos-bot-bundle',
    version: 1,
    source: { application: 'grok-bot', exportedAt: '2026-11-11T00:00:00Z' },
    bots: [
      {
        key: 'research',
        name: 'Research',
        instructions: 'Write cited briefs.',
        files: [{ path: 'files/data.bin', destination: 'data.bin' }],
      },
    ],
  }
  // Level 0 stores the entry, so the reader hands back a view into the whole ZIP.
  const archive = await readBotBundle(
    zipSync(
      { 'manifest.json': strToU8(JSON.stringify(manifest)), 'files/data.bin': data },
      { level: 0 },
    ),
  )
  const uploaded: number[] = []

  // The presigned URL signs the declared size; stop after recording what was sent.
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    uploaded.push((await new Response(init?.body).arrayBuffer()).byteLength)

    return new Response(null, { status: 403 })
  }) as typeof fetch

  await expect(
    importBotFiles(
      { userId: 'user', teamId: '6b10e7127e98aca579aba265', runtimeId: 'runtime' } as ImportBatch,
      { sessionId: 'session' } as ImportItem,
      archive.manifest.bots[0]!,
      archive,
      () => Promise.resolve(),
    ),
  ).rejects.toThrow('Could not stage import file')
  expect(uploaded).toEqual([data.length])
})
