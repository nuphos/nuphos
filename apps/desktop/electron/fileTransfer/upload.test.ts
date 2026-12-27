import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock, test } from 'node:test'

const requests: string[] = []

mock.module('../atlas.ts', {
  namedExports: {
    postFileTransfer: (_team: string, _session: string | undefined, path: string) => {
      requests.push(path)

      return Promise.resolve(
        path ? {} : { groupId: 'g', files: [{ uploadUrl: 'https://storage.invalid/a' }] },
      )
    },
  },
})

const { uploadFiles } = await import('./upload.ts')

const temporaryZips = () =>
  readdirSync(tmpdir()).filter((name) => name.startsWith('nuphos-upload-'))

// Uploads a one-file folder and returns the temporary ZIPs that existed while it was being sent.
async function attachFolder(bytes: number) {
  const root = mkdtempSync(join(tmpdir(), 'upload-test-'))
  const folder = join(root, 'project')
  const block = randomBytes(1024 * 1024)

  mkdirSync(folder)
  writeFileSync(join(folder, 'a.bin'), Buffer.alloc(bytes, block))
  requests.length = 0
  const before = new Set(temporaryZips())
  const tempFiles: string[] = []

  mock.method(globalThis, 'fetch', () => {
    tempFiles.push(...temporaryZips().filter((name) => !before.has(name)))

    return Promise.resolve(new Response())
  })
  try {
    await uploadFiles({ teamId: 't', filePaths: [folder] })

    return tempFiles
  } finally {
    mock.restoreAll()
    rmSync(root, { recursive: true, force: true })
  }
}

test('a folder is uploaded without a temporary ZIP on disk', async () => {
  assert.deepEqual(await attachFolder(1024), [])
  assert.equal(requests.length, 2)
})

test('a folder over the size limit is refused before the server is asked', async () => {
  await assert.rejects(attachFolder(101 * 1024 * 1024), /over 100 MB/)
  assert.deepEqual(requests, [])
})
