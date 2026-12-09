import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { homeLogin, LOGIN_FILE } from './providers.ts'

test('MiniMax Code counts as signed in only once mcode stored a login, not while it waits', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'minimax-home-'))
  const file = path.join(home, LOGIN_FILE.minimax ?? '')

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
