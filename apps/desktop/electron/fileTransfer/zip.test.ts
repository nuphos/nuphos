import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { zipEntries } from './zip.ts'

test('zipEntries stops at the size cap', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zip-test-'))
  const path = join(dir, 'a.bin')

  writeFileSync(path, randomBytes(300_000))
  const entries = [
    { path, relPath: 'p/a.bin', fileName: 'a.bin', size: 300_000, contentType: null },
  ]

  try {
    assert.equal((await zipEntries(entries, 1024 * 1024)).subarray(0, 2).toString(), 'PK')
    await assert.rejects(zipEntries(entries, 100_000), /add the folder as a project/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
