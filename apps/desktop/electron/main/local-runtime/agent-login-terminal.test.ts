import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { antigravityLoginFor, antigravityLoginLaunch } from './agent-login-terminal.ts'

const env = { PATH: '/bin', HOME: '/real', SECRET: 'x', ELECTRON_RUN_AS_NODE: '1' }

test('Antigravity signs in under the runtime’s home with only the environment it runs with', () => {
  const launch = antigravityLoginLaunch('/usr/local/bin/agy', '/u/antigravity-home', env, 'linux')

  assert.equal(launch.cwd, '/u/antigravity-home')
  assert.equal(launch.env.HOME, '/u/antigravity-home')
  assert.equal(launch.env.PATH, '/bin')
  assert.equal('SECRET' in launch.env, false)
  assert.equal('ELECTRON_RUN_AS_NODE' in launch.env, false)
  assert.equal(launch.input, "'/usr/local/bin/agy'\r")
})

test('the CLI path is quoted for the shell it is typed into', () => {
  assert.equal(
    antigravityLoginLaunch("/Users/o'neil/bin/agy", '/h', env, 'darwin').input,
    "'/Users/o'\\''neil/bin/agy'\r",
  )
  assert.equal(
    antigravityLoginLaunch("C:\\Users\\o'neil\\agy.exe", 'C:\\h', env, 'win32').input,
    "& 'C:\\Users\\o''neil\\agy.exe'\r",
  )
})

const DATA = mkdtempSync(path.join(os.tmpdir(), 'agy-login-'))
const deps = {
  dataDir: () => DATA,
  userEnv: () => Promise.resolve({ PATH: '/bin' }),
  prepareAgentHome: (provider: string, userDir: string) => `${userDir}/${provider}-home`,
} as never
const state = (instance?: unknown) =>
  ({
    userId: 'u1',
    agents: { antigravity: { cli: { installed: true, path: '/bin/agy' } } },
    instances: instance ? [instance] : [],
  }) as never

test('the own Antigravity signs in as its status is probed: the OS keyring, no token file', async () => {
  const launch = await antigravityLoginFor(deps, state())

  assert.equal(launch.cwd, `${DATA}/users/u1/antigravity-home`)
  assert.equal('AGY_CLI_FORCE_FILE_TOKEN_STORAGE' in launch.env, false)
})

test('an added runtime signs in as its status is probed: its own directory, token in a file', async () => {
  const added = {
    instanceId: 'i2',
    provider: 'antigravity',
    cli: { installed: true, path: '/opt/agy' },
  }
  const launch = await antigravityLoginFor(deps, state(added), 'i2')

  assert.equal(launch.cwd, `${DATA}/instances/i2/users/u1/antigravity-home`)
  assert.equal(launch.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  assert.equal(launch.input, "'/opt/agy'\r")
  await assert.rejects(antigravityLoginFor(deps, state(added), 'gone'), /not installed/)
})
