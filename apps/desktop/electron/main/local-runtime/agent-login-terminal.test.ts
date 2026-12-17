import assert from 'node:assert/strict'
import { test } from 'node:test'

import { antigravityLoginFor, antigravityLoginLaunch } from './agent-login-terminal.ts'

test('Antigravity signs in under the runtime’s own home, its token in a file there', () => {
  const launch = antigravityLoginLaunch('/data/users/u1', '/usr/local/bin/agy', 'linux')

  assert.equal(launch.cwd, '/data/users/u1/antigravity-home')
  assert.equal(launch.env.HOME, '/data/users/u1/antigravity-home')
  assert.equal(launch.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1')
  assert.equal(launch.input, "'/usr/local/bin/agy'\r")
})

test('the CLI path is quoted for the shell it is typed into', () => {
  assert.equal(
    antigravityLoginLaunch('/u', "/Users/o'neil/bin/agy", 'darwin').input,
    "'/Users/o'\\''neil/bin/agy'\r",
  )
  assert.equal(
    antigravityLoginLaunch('C:\\u', "C:\\Users\\o'neil\\agy.exe", 'win32').input,
    "& 'C:\\Users\\o''neil\\agy.exe'\r",
  )
})

const state = (cli: unknown, instance?: unknown) =>
  ({
    userId: 'u1',
    agents: { antigravity: { cli } },
    instances: instance ? [instance] : [],
  }) as never

test('an added runtime signs in under its own directory, the own agent under the account’s', () => {
  const own = state({ installed: true, path: '/bin/agy' })
  const added = state(null, {
    instanceId: 'i2',
    provider: 'antigravity',
    cli: { installed: true, path: '/opt/agy' },
  })

  assert.equal(antigravityLoginFor(own, '/d').cwd, '/d/users/u1/antigravity-home')
  assert.equal(
    antigravityLoginFor(added, '/d', 'i2').cwd,
    '/d/instances/i2/users/u1/antigravity-home',
  )
  assert.throws(() => antigravityLoginFor(state({ installed: false }), '/d'), /not installed/)
  assert.throws(() => antigravityLoginFor(added, '/d', 'other'), /not installed/)
})
