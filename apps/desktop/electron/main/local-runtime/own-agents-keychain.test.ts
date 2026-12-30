import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

import type { OwnAgentHost } from './own-agents.ts'
import type { TestContext } from 'node:test'

/** The Keychain services `security` was asked to delete, and the exit code it answers with:
 *  44 is "not found", anything else a failure. */
const deleted: string[] = []
let exitCode = 44
/** How many of the next calls fail first. */
let failures = 0

mock.module('node:child_process', {
  namedExports: {
    ...childProcess,
    execFile: (
      _file: string,
      args: string[],
      _options: unknown,
      callback: (error: (Error & { code: number }) | null) => void,
    ) => {
      deleted.push(args[args.indexOf('-s') + 1] ?? '')
      callback(Object.assign(new Error('security failed'), { code: failures-- > 0 ? 1 : exitCode }))
    },
  },
})
const { OwnAgents } = await import('./own-agents.ts')
const { claudeKeychainService } = await import('./claude-keychain.ts')
const { readOwnAgents, writeOwnAgents } = await import('./own-agents.ts')

function setup(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-own-keychain-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    rmSync(root, { recursive: true, force: true })
  })
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const dir = path.join(root, 'users', 'alice')
  const home = path.join(dir, 'claude-home')
  let refreshes = 0
  let refreshError: Error | undefined
  let held: Promise<void> | undefined
  let stopped: Promise<unknown> = Promise.resolve()
  const agents = new OwnAgents(
    {
      dataDir: () => root,
      userEnv: async () => ({ HOME: root }),
      prepareAgentHome: () => home,
      probeCli: async () => ({ installed: true, path: 'claude', loggedIn: false }),
    } as unknown as ConstructorParameters<typeof OwnAgents>[0],
    {
      refresh: () => {
        refreshes += 1

        if (refreshError) return Promise.reject(refreshError)

        return held ?? Promise.resolve()
      },
      // One at a time, as the controller runs them.
      whileStopped: <T>(_provider: unknown, work: () => Promise<T> | T) => {
        const run = stopped.then(work)

        stopped = run.catch(() => null)

        return run
      },
      state: () => ({ agents: { 'claude-code': { cli: { installed: true, loggedIn: true } } } }),
    } as unknown as OwnAgentHost,
  )

  return {
    agents,
    dir,
    home,
    own: claudeKeychainService({ CLAUDE_CONFIG_DIR: home }),
    refreshes: () => refreshes,
    root,
    /** Keeps the refreshes called from now on pending until released. */
    holdRefresh: () => {
      let release = () => {}

      held = new Promise((resolve) => {
        release = resolve
      })

      return release
    },
    /** Keeps the work of a stop asked for from now on waiting until released. */
    holdStop: () => {
      let release = () => {}

      stopped = new Promise<void>((resolve) => {
        release = resolve
      })

      return release
    },
    failRefresh: () => {
      refreshError = new Error('refresh failed')
    },
  }
}

test("signing out or removing Claude Code deletes its own home's Keychain entry", async (t) => {
  const { agents, own } = setup(t)

  exitCode = 44
  for (const method of ['reset', 'remove'] as const) {
    deleted.length = 0
    await agents.request(method, 'claude-code', 'alice')
    assert.deepEqual(deleted, [own], method)
  }
})

test('a failed Keychain delete changes nothing and starts the agent again', async (t) => {
  const { agents, dir, home, refreshes } = setup(t)
  const login = path.join(home, '.credentials.json')

  mkdirSync(home, { recursive: true })
  writeFileSync(login, '{}')
  writeOwnAgents(dir, ['claude-code'])
  await agents.load('alice')
  exitCode = 1
  for (const [index, method] of (['reset', 'remove'] as const).entries()) {
    await assert.rejects(agents.request(method, 'claude-code', 'alice'), /Keychain/u, method)
    assert.ok(existsSync(login), method)
    assert.deepEqual(readOwnAgents(dir), { agents: ['claude-code'], removed: [] }, method)
    assert.equal(refreshes(), index + 1, method)
  }
})

test('a refresh that fails too does not replace the Keychain error', async (t) => {
  const { agents, failRefresh } = setup(t)

  failRefresh()
  for (const method of ['reset', 'remove'] as const) {
    exitCode = 1
    await assert.rejects(agents.request(method, 'claude-code', 'alice'), /Keychain/u, method)
    exitCode = 44
    await assert.rejects(agents.request(method, 'claude-code', 'alice'), /refresh failed/u, method)
  }
})

test('a second removal requested while one is failing does not report success', async (t) => {
  const { agents, dir } = setup(t)
  const remove = () => agents.request('remove', 'claude-code', 'alice')

  writeOwnAgents(dir, ['claude-code'])
  await agents.load('alice')
  exitCode = 44
  failures = 1
  const results = await Promise.allSettled([remove(), remove()])

  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'rejected'],
  )
  assert.deepEqual(readOwnAgents(dir), { agents: ['claude-code'], removed: [] })
  await remove()
  assert.deepEqual(readOwnAgents(dir), { agents: [], removed: ['claude-code'] })
})

test('a removal still running for one person does not answer for the next', async (t) => {
  const { agents, root, holdRefresh, refreshes } = setup(t)
  const bob = path.join(root, 'users', 'bob')

  for (const user of ['alice', 'bob'])
    writeOwnAgents(path.join(root, 'users', user), ['claude-code'])
  await agents.load('alice')
  exitCode = 44
  const release = holdRefresh()
  const first = agents.request('remove', 'claude-code', 'alice')

  while (refreshes() === 0) await new Promise((resolve) => setImmediate(resolve))
  await agents.load('bob')
  const second = agents.request('remove', 'claude-code', 'bob')

  release()
  await Promise.all([first, second])
  assert.deepEqual(readOwnAgents(bob), { agents: [], removed: ['claude-code'] })
})

test('a removal that fails does not list the agent again over a later one', async (t) => {
  const { agents, dir, holdStop } = setup(t)

  writeOwnAgents(dir, ['claude-code'])
  await agents.load('alice')
  exitCode = 44
  failures = 1
  const release = holdStop()
  const first = agents.request('remove', 'claude-code', 'alice')
  const added = agents.request('adopt', 'claude-code', 'alice')

  while (!agents.has('claude-code')) await new Promise((resolve) => setImmediate(resolve))
  const second = agents.request('remove', 'claude-code', 'alice')

  release()
  const results = await Promise.allSettled([first, added, second])

  assert.deepEqual(
    results.map((result) => result.status),
    ['rejected', 'fulfilled', 'fulfilled'],
  )
  assert.deepEqual(readOwnAgents(dir), { agents: [], removed: ['claude-code'] })
  assert.equal(agents.has('claude-code'), false)
})
