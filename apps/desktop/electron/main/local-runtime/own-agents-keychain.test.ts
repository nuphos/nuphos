import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

import type { OwnAgentHost } from './own-agents.ts'

/** The Keychain services `security` was asked to delete. */
const deleted: string[] = []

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
      callback(Object.assign(new Error('not found'), { code: 44 }))
    },
  },
})
const { OwnAgents } = await import('./own-agents.ts')
const { claudeKeychainService } = await import('./claude-keychain.ts')

test("signing out or removing Claude Code deletes its own home's Keychain entry", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-own-keychain-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    rmSync(root, { recursive: true, force: true })
  })
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const home = path.join(root, 'users', 'alice', 'claude-home')
  const own = claudeKeychainService({ CLAUDE_CONFIG_DIR: home })
  const agents = new OwnAgents(
    {
      dataDir: () => root,
      userEnv: async () => ({ HOME: root }),
      prepareAgentHome: () => home,
      probeCli: async () => ({ installed: true, path: 'claude', loggedIn: false }),
    } as unknown as ConstructorParameters<typeof OwnAgents>[0],
    {
      refresh: () => Promise.resolve(),
      whileStopped: async <T>(_provider: unknown, work: () => Promise<T> | T) => work(),
      state: () => ({ agents: {} }),
    } as unknown as OwnAgentHost,
  )

  for (const method of ['reset', 'remove'] as const) {
    deleted.length = 0
    await agents.request(method, 'claude-code', 'alice')
    assert.deepEqual(deleted, [own], method)
  }
})
