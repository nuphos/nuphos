import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { newerRelease } from '../auto-update.ts'

import {
  autoInstallFiles,
  checkCliUpdate,
  cliAutoUpdate,
  readCliAutoInstall,
  runCliUpdate,
  tickCliUpdate,
  withAutoInstallRequest,
  writeCliAutoInstall,
} from './cli-auto-update.ts'

import type { CliAutoUpdateDeps } from './cli-auto-update.ts'

// Run with: cd apps/desktop && node --experimental-strip-types --test electron/main/local-runtime/cli-auto-update.test.ts

function deps(overrides: Partial<CliAutoUpdateDeps> = {}) {
  const calls = { update: 0 }
  const value: CliAutoUpdateDeps = {
    version: '0.22.0',
    home: mkdtempSync(path.join(tmpdir(), 'cli-auto-update-')),
    latest: async () => '0.23.0',
    busy: async () => false,
    update: async () => {
      calls.update++

      return true
    },
    ...overrides,
  }

  return { value, calls }
}

test('a computer with a newer CLI out and no task running updates itself, once', async () => {
  const { value, calls } = deps()

  assert.equal(await checkCliUpdate(value), '0.23.0')
  assert.equal(calls.update, 1)
  // The host came back on the old release: the same release is not tried again on its own.
  assert.equal(await checkCliUpdate(value), null)
  assert.equal(calls.update, 1)
  assert.equal(readFileSync(autoInstallFiles(value.home).tried, 'utf8'), '0.23.0')
  // A newer release is.
  assert.equal(await checkCliUpdate({ ...value, latest: async () => '0.24.0' }), '0.24.0')
  assert.equal(calls.update, 2)
})

test('it waits while a task runs, and updates at the first check between turns (#4210)', async () => {
  let running = true
  const { value, calls } = deps({ busy: async () => running })

  assert.equal(await checkCliUpdate(value), null)
  assert.equal(calls.update, 0)
  // The turn ended a moment ago: no idle minutes are waited for.
  running = false
  assert.equal(await checkCliUpdate(value), '0.23.0')
  assert.equal(calls.update, 1)
})

test('agent CLIs update with the same switch, unless this host is updating itself', async () => {
  let updates = 0
  const updateAgents = async () => {
    updates++
  }
  const { value } = deps({ updateAgents })

  // The host restarts on its own new release first.
  await tickCliUpdate(value)
  assert.equal(updates, 0)
  await tickCliUpdate(value)
  assert.equal(updates, 1)
  // An unreadable Nuphos release does not hold the CLIs back.
  await tickCliUpdate({ ...value, latest: async () => null })
  assert.equal(updates, 2)
  writeCliAutoInstall(value.home, { enabled: false })
  await tickCliUpdate(value)
  assert.equal(updates, 2)
})

test('it does nothing when switched off, current, or the release cannot be read', async () => {
  const off = deps()

  writeCliAutoInstall(off.value.home, { enabled: false })
  for (const { value, calls } of [
    off,
    deps({ latest: async () => '0.22.0' }),
    deps({ latest: async () => null }),
    deps({ latest: () => Promise.reject(new Error('offline')) }),
  ]) {
    assert.equal(await checkCliUpdate(value), null)
    assert.equal(calls.update, 0)
  }
})

test('the switch is on until the card turns it off, and other requests pass through', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'cli-auto-update-'))
  const passed: unknown[] = []
  let sent = 0
  const handle = withAutoInstallRequest(
    async (request) => {
      passed.push(request)

      return 'handled'
    },
    (value) => writeCliAutoInstall(home, value),
    () => {
      sent++
    },
  )

  assert.equal(readCliAutoInstall(home).enabled, true)
  assert.deepEqual(await handle({ method: 'autoInstall', enabled: false }), { enabled: false })
  assert.equal(readCliAutoInstall(home).enabled, false)
  // The status goes out at once, so the card shows it.
  assert.equal(sent, 1)
  await assert.rejects(handle({ method: 'autoInstall', enabled: 'no' }))
  assert.equal(await handle({ method: 'update' }), 'handled')
  assert.deepEqual(passed, [{ method: 'update' }])
  // A broken file reads as the default, on.
  writeFileSync(autoInstallFiles(home).preferences, '{')
  assert.equal(readCliAutoInstall(home).enabled, true)
})

test('only a host that updates itself reports the switch, not one in the foreground (#4792)', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'cli-auto-update-'))
  const status = (env: NodeJS.ProcessEnv) =>
    cliAutoUpdate(
      () => 'http://127.0.0.1:1',
      () => {},
      undefined,
      env,
    ).wrap(() => ({}))[0]()

  assert.deepEqual(status({ NUPHOS_AGENT_HOME: home, NUPHOS_CLI_VERSION: '0.22.0' }), {})
  assert.deepEqual(
    status({
      NUPHOS_AGENT_HOME: home,
      NUPHOS_CLI_VERSION: '0.22.0',
      NUPHOS_CLI_EXE: '/bin/nuphos',
    }),
    { autoInstall: true, app: { version: '0.22.0' } },
  )
})

test('Update from the card installs the newest release at once, and says when there is none', async () => {
  const started: string[] = []
  const host = (release: string) => {
    const home = mkdtempSync(path.join(tmpdir(), 'cli-auto-update-'))
    const [status, handle] = cliAutoUpdate(
      () => 'http://127.0.0.1:1',
      () => {},
      undefined,
      { NUPHOS_AGENT_HOME: home, NUPHOS_CLI_VERSION: '0.22.0', NUPHOS_CLI_EXE: '/bin/nuphos' },
      {
        latest: async () => release,
        update: async (exe) => {
          started.push(exe)

          return true
        },
      },
    ).wrap(() => ({}))

    return { home, status, handle: handle! }
  }
  // The answer reaches the backend before `nuphos update` starts.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 1_100))
  const current = host('0.22.0')
  const behind = host('0.23.0')

  await settle()
  assert.deepEqual(current.status(), { autoInstall: true, app: { version: '0.22.0' } })
  await assert.rejects(current.handle({ method: 'update' }), /No update is downloaded/u)
  assert.deepEqual(behind.status().app, {
    version: '0.22.0',
    update: { version: '0.23.0', ready: true },
  })
  assert.deepEqual(await behind.handle({ method: 'update' }), {})
  await settle()
  assert.deepEqual(started, ['/bin/nuphos'])
  // Noted as tried, so an Update of the same release once more says it came back old.
  assert.equal(readFileSync(autoInstallFiles(behind.home).tried, 'utf8'), '0.23.0')
  await assert.rejects(behind.handle({ method: 'update' }), /did not install/u)
})

test('releases compare by number', () => {
  assert.equal(newerRelease('0.22.0', '0.13.0'), true)
  assert.equal(newerRelease('0.13.0', '0.22.0'), false)
  assert.equal(newerRelease('0.22.0', '0.22.0'), false)
  assert.equal(newerRelease('1.0.0', '0.99.9'), true)
  assert.equal(newerRelease('0.22.0-dev', '0.13.0'), false)
})

test('an update that could not start is not noted as tried, and is tried again', async () => {
  let started = false
  const { value, calls } = deps({
    update: async () => {
      calls.update++

      return started
    },
  })

  assert.equal(await checkCliUpdate(value), null)
  assert.equal(readCliAutoInstall(value.home).enabled, true)
  started = true
  assert.equal(await checkCliUpdate(value), '0.23.0')
  assert.equal(calls.update, 2)
})

test('a check that fails is logged, never thrown at the host', async () => {
  // An agent home that is a file: the note of the tried release cannot be written.
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'cli-auto-update-')), 'home')

  writeFileSync(file, '')
  const { value } = deps({ home: file })

  await assert.rejects(checkCliUpdate(value))
  assert.equal(await tickCliUpdate(value), null)
})

test('nuphos update that cannot start says so instead of crashing the host', async () => {
  assert.equal(await runCliUpdate(path.join(tmpdir(), 'no-such-nuphos')), false)
  // Node itself starts on every platform (macOS has no /bin/true).
  assert.equal(await runCliUpdate(process.execPath), true)
})
