import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { homeLogin } from './home-login.ts'
import { LOGIN_FILE } from './providers.ts'

for (const region of ['en', 'cn']) {
  test(`MiniMax Code counts as signed in only once mcode stored a ${region} login, not while it waits`, async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'minimax-home-'))
    const file = path.join(home, `.minimax/auth/prod/${region}/mcode-public/auth-state.json`)

    try {
      assert.equal(await homeLogin('minimax', home), false)
      mkdirSync(path.dirname(file), { recursive: true })
      // What `mcode login` writes while it waits, and leaves behind when cancelled or timed out.
      writeFileSync(file, '{"status":"authorizing"}')
      assert.equal(await homeLogin('minimax', home), false)
      writeFileSync(file, '{"status":"authenticated"}')
      assert.equal(await homeLogin('minimax', home), true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}

test('GitHub Copilot counts as signed in only once its config names an account', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'copilot-home-'))
  const file = path.join(home, LOGIN_FILE.copilot ?? '')

  try {
    assert.equal(await homeLogin('copilot', home), false)
    mkdirSync(path.dirname(file), { recursive: true })
    // Trusted folders and plugins are kept in the same file before any sign-in.
    writeFileSync(file, '// header\n{"trustedFolders":["/work"]}')
    assert.equal(await homeLogin('copilot', home), false)
    writeFileSync(file, '{"loggedInUsers":[{"host":"https://github.com","login":"octocat"}]}')
    assert.equal(await homeLogin('copilot', home), true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('nothing the CLI host bundles imports a login wrapper, which starts a login when it is run', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url))

  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.includes('.test.')))
    assert.doesNotMatch(
      readFileSync(path.join(dir, file), 'utf8'),
      /image\/[\w-]+-login\.mjs/u,
      file,
    )
})
