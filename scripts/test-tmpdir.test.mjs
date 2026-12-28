import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const preload = new URL('test-tmpdir.mjs', import.meta.url).href

// Root can delete from a read-only directory, so there is nothing to fail there.
test('a temp directory that cannot be removed does not fail the process', () => {
  const base = mkdtempSync(join(tmpdir(), 'b-'))
  const env = { ...process.env, TMPDIR: base }

  delete env.NUPHOS_TEST_TMPDIR

  const child = `
    const fs = require('node:fs')
    const dir = fs.mkdtempSync(require('node:os').tmpdir() + '/ro-')
    fs.writeFileSync(dir + '/file', '')
    fs.chmodSync(dir, 0o500)
  `

  try {
    const run = spawnSync(process.execPath, ['--import', preload, '-e', child], { env })

    assert.equal(run.status, 0, String(run.stderr))
  } finally {
    for (const entry of readdirSync(base, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 0o700)
    }
    rmSync(base, { recursive: true, force: true })
  }
})
