import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { antigravityStatus } from '../../../../runtime/image/antigravity-status.mjs'
import { runAntigravityLogin } from '../../../../runtime/image/antigravity-login.mjs'
import { agentCliEnv } from './config.ts'

const WHERE = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']

/** A stand-in `agy` that records where it was told to keep its files, then exits 0. */
function fakeAgy(directory: string, dump: string) {
  const script = path.join(directory, 'agy-fake.mjs')

  writeFileSync(
    script,
    `import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(dump)}, JSON.stringify(Object.fromEntries(${JSON.stringify(WHERE)}.map((key) => [key, process.env[key] ?? null]))) + '\\n')\n`,
  )
  if (process.platform === 'win32') {
    const file = path.join(directory, 'agy.cmd')

    writeFileSync(file, `@"${process.execPath}" "${script}" %*\r\n`)

    return file
  }
  const file = path.join(directory, 'agy')

  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
  chmodSync(file, 0o755)

  return file
}

test('the Antigravity sign-in and the host check look for the token in the same place', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'nuphos-agy-env-'))

  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const dump = path.join(directory, 'seen.jsonl')
  const executable = fakeAgy(directory, dump)
  const agentHome = path.join(directory, 'antigravity-home')
  // The host's own Windows user, whose profile is not the agent's home.
  const host = {
    PATH: process.env.PATH ?? '',
    HOME: path.join(directory, 'host-home'),
    USERPROFILE: 'C:\\Users\\someone',
    APPDATA: 'C:\\Users\\someone\\AppData\\Roaming',
    LOCALAPPDATA: 'C:\\Users\\someone\\AppData\\Local',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
  }
  const env = agentCliEnv({ provider: 'antigravity', env: host, agentHome, cliPath: executable })

  // The sign-in runs under openab, whose own HOME is isolated (openabEnv).
  const input = new PassThrough()
  const frames: unknown[] = []

  await runAntigravityLogin({
    executable,
    env: {
      ...env,
      HOME: path.join(directory, 'openab'),
      USERPROFILE: path.join(directory, 'openab'),
    },
    input,
    emit: (frame: { type: string }) => {
      frames.push(frame)
      if (frame.type === 'choose') input.write('google\n')
    },
  })
  assert.deepEqual(frames.at(-1), { type: 'authenticated' })
  // What `commit` asks afterwards.
  await antigravityStatus(executable, env)

  const [signIn, status] = readFileSync(dump, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, string | null>)

  assert.deepEqual(
    Object.fromEntries(WHERE.map((key) => [key, status?.[key]])),
    Object.fromEntries(WHERE.map((key) => [key, signIn?.[key]])),
  )
})
