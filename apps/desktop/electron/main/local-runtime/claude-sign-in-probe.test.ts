import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { mock, test } from 'node:test'

/** What the fake CLI prints for --version, and the one Keychain entry that exists. */
let cli = { version: '', entry: '' }

mock.module('node:child_process', {
  namedExports: {
    ...childProcess,
    execFile: (
      file: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      if (file !== '/usr/bin/security') return callback(null, cli.version, '')
      const found = args[args.indexOf('-s') + 1] === cli.entry
      const credential = JSON.stringify({ claudeAiOauth: { accessToken: 'test-only' } })

      callback(found ? null : new Error('not found'), found ? credential : '', '')
    },
  },
})
const { probeAgentCli } = await import('./agent-cli.ts')
const { claudeKeychainService } = await import('./claude-keychain.ts')

test('the probe reads the Keychain entry this Claude Code version reads', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'nuphos-claude-probe-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor

  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(path.join(dir, 'claude'), '', { mode: 0o700 })
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const home = path.join(dir, 'claude-home')
  const terminal = claudeKeychainService({})
  const own = claudeKeychainService({ CLAUDE_CONFIG_DIR: home })

  for (const [version, entry, loggedIn] of [
    ['2.1.143', terminal, false],
    ['2.1.144', terminal, true],
    ['', terminal, true],
    ['2.1.143', own, true],
  ] as const) {
    cli = { version: version && `${version} (Claude Code)`, entry }
    const status = await probeAgentCli('claude-code', { PATH: dir, HOME: dir }, home)

    assert.equal(status.installed && status.loggedIn, loggedIn, `${version} with ${entry}`)
  }
})
