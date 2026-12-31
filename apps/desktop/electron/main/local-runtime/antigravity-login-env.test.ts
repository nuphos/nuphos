import assert from 'node:assert/strict'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'

import { antigravityStatus } from '../../../../runtime/image/antigravity-status.mjs'
import { runAntigravityLogin } from '../../../../runtime/image/antigravity-login.mjs'
import { agentCliEnv } from './config.ts'

const WHERE = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']
const RECORD = [...WHERE, 'SSH_CLIENT']

/**
 * A stand-in `agy` that records where it was told to keep its files, then exits 0. It is a copy
 * of Node run in `directory`, where files named `acp` and `models` (the arguments the sign-in and
 * the check pass) are the recorder: a `.cmd` cannot be spawned directly on Windows.
 */
function fakeAgy(directory: string, dump: string) {
  const recorder = `require('node:fs').appendFileSync(${JSON.stringify(dump)}, JSON.stringify(Object.fromEntries(${JSON.stringify(RECORD)}.map((key) => [key, process.env[key] ?? null]))) + '\\n')\n`

  for (const name of ['acp', 'models']) writeFileSync(path.join(directory, name), recorder)
  const file = path.join(directory, process.platform === 'win32' ? 'agy.exe' : 'agy')

  copyFileSync(process.execPath, file)
  process.chdir(directory)

  return file
}

test('the Antigravity sign-in and the host check look for the token in the same place', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'nuphos-agy-env-'))

  const cwd = process.cwd()

  t.after(() => {
    process.chdir(cwd)
    // Windows can refuse to delete agy.exe for a moment after it exits.
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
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
  // The sign-in tells agy not to open its own browser under the runtime's isolated USERPROFILE.
  assert.equal(signIn?.SSH_CLIENT, 'nuphos')
  assert.equal(status?.SSH_CLIENT, null)
})
