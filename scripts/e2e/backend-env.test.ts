import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { backendEnv } from './backend-env.ts'

const CORE = resolve(import.meta.dirname, '../../apps/backend/src/config/core.ts')
const apiUrl = 'http://127.0.0.1:3917'

// The base the backend builds uploaded-avatar URLs on, as Bun resolves it when started in `cwd`.
function publicBaseUrl(cwd: string, publicOrigin = true) {
  const print = `const { coreConfig } = await import(${JSON.stringify(CORE)})
console.log(coreConfig().auth.publicBaseUrl)`
  const { status, stdout, stderr } = spawnSync('bun', ['-e', print], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      ...backendEnv(3917, apiUrl, 'mongodb://127.0.0.1:1/', { publicOrigin }),
    },
    encoding: 'utf8',
  })

  assert.equal(status, 0, stderr)

  return stdout.trim()
}

// #7453: Desktop shows an uploaded avatar only from the API origin it talks to.
test('a stack that asks builds uploaded-avatar URLs on the API origin Desktop uses', () => {
  assert.equal(publicBaseUrl(mkdtempSync(join(tmpdir(), 'nuphos-e2e-env-'))), apiUrl)
})

test('a backend .env copied from .env.example does not move them to localhost', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nuphos-e2e-env-'))

  writeFileSync(join(cwd, '.env'), 'NUPHOS_AUTH_BASE_URL=http://localhost:3000\n')
  assert.equal(publicBaseUrl(cwd), apiUrl)
})

// A public base off localhost would offer Boxes, which the stack keeps off unless it asks for them.
test('any other stack keeps the localhost base it had', () => {
  assert.equal(
    publicBaseUrl(mkdtempSync(join(tmpdir(), 'nuphos-e2e-env-')), false),
    'http://localhost:3917',
  )
})
