import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { cliTeamKeys } from './cli-team-keys.ts'

test('the host opens a team with the keys the CLI reads, and refuses in its words', async (t) => {
  if (process.platform === 'win32') return t.skip('needs a shell script')
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-team-key-'))
  const fake = (name: string, body: string) => {
    const file = path.join(root, name)

    writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 })

    return cliTeamKeys(file)
  }
  const key = Buffer.alloc(32, 7)

  t.after(() => rmSync(root, { recursive: true, force: true }))
  const held = await fake(
    'ok',
    `[ "$*" = "vault team keys --team t1" ] && echo '[{"version":2,"key":"${key.toString('base64')}"}]'`,
  )('t1')

  assert.deepEqual([...held], [[2, key]])
  await assert.rejects(
    fake(
      'refused',
      'echo "nuphos: This computer does not hold the team key: ask an administrator to approve it" >&2; exit 1',
    )('t1'),
    { message: 'This computer does not hold the team key: ask an administrator to approve it' },
  )
  // The refusal reaches the backend, so a key the CLI printed is never quoted in it.
  await assert.rejects(fake('garbled', `echo '${key.toString('base64')}'`)('t1'), {
    message: 'The Nuphos CLI could not read the team key',
  })
})
