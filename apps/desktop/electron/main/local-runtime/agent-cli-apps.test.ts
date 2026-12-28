import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  appManagedCli,
  claudeDesktopClis,
  findFile,
  forgetWindowsStorePackages,
} from './agent-cli-apps.ts'
import { findAgentCli, locateAgentCli, probeAgentCli } from './agent-cli.ts'

import type { TestContext } from 'node:test'

/** Lays out what the Claude desktop app downloads for its Code tab on this platform. */
function desktopClaude(home: string, version: string): string {
  const executable =
    process.platform === 'darwin'
      ? path.join(
          home,
          'Library',
          'Application Support',
          'Claude',
          'claude-code',
          version,
          '4fa9694b7975',
          'claude.app',
          'Contents',
          'MacOS',
          'claude',
        )
      : path.join(home, '.config', 'Claude', 'claude-code', version, 'claude')

  mkdirSync(path.dirname(executable), { recursive: true })
  writeFileSync(executable, '#!/bin/sh\necho "$1" >/dev/null\necho "2.1.326 (Claude Code)"\n', {
    mode: 0o700,
  })

  return executable
}

/** A Claude Code in a fixed install location (e.g. /usr/local/bin) would win over the app copy. */
const systemClaude = findAgentCli('claude-code', { HOME: os.tmpdir(), PATH: '' })

test(
  'the Claude desktop app copy of Claude Code is listed newest first and is app-managed',
  { skip: process.platform === 'win32' },
  (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-claude-desktop-'))

    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { HOME: home, PATH: '' }

    assert.deepEqual(claudeDesktopClis(env), [])
    const older = desktopClaude(home, '2.1.99')
    const newest = desktopClaude(home, '2.1.299')

    assert.deepEqual(claudeDesktopClis(env), [newest, older])
    assert.equal(appManagedCli(newest, env), true)
    assert.equal(appManagedCli(path.join(home, '.local', 'bin', 'claude'), env), false)
  },
)

test(
  'without any other install, the probe runs the desktop app copy',
  { skip: process.platform === 'win32' || systemClaude !== null },
  async (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-claude-probe-'))

    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { HOME: home, PATH: path.join(home, 'empty') }

    assert.equal(findAgentCli('claude-code', env), null)
    const newest = desktopClaude(home, '2.1.299')

    assert.equal(findAgentCli('claude-code', env), newest)
    // Not null: a Codex installed on the machine, as the ChatGPT app's, is found anyway.
    assert.notEqual(findAgentCli('codex', env), newest)
    const status = await probeAgentCli('claude-code', env, undefined)

    assert.equal(status.installed && status.path, newest)
    assert.equal(status.installed && status.bundled, true)
  },
)

test(
  'a CLI on PATH wins over the desktop app copy and is not app-managed',
  { skip: process.platform === 'win32' },
  (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-claude-path-'))

    t.after(() => rmSync(home, { recursive: true, force: true }))
    const bin = path.join(home, 'bin')

    mkdirSync(bin)
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o700 })
    desktopClaude(home, '2.1.299')
    const env = { HOME: home, PATH: bin }

    assert.equal(findAgentCli('claude-code', env), path.join(bin, 'claude'))
    assert.equal(appManagedCli(path.join(bin, 'claude'), env), false)
  },
)

test('findFile skips an app executable that differs only in case from the CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'store-app-'))

  try {
    // The Codex Store app: its own Codex.exe at app\, the codex.exe CLI in app\resources\.
    mkdirSync(path.join(root, 'app', 'resources'), { recursive: true })
    writeFileSync(path.join(root, 'app', 'Codex.exe'), '')
    writeFileSync(path.join(root, 'app', 'resources', 'codex.exe'), '', { mode: 0o755 })

    assert.equal(findFile(root, 'codex.exe', 4), path.join(root, 'app', 'resources', 'codex.exe'))
    assert.equal(findFile(root, 'codex.exe', 1), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test(
  "OpenCode's own installer location is found without it on PATH",
  {
    skip:
      process.platform === 'win32' ||
      findAgentCli('opencode', { HOME: os.tmpdir(), PATH: '' }) !== null,
  },
  (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-opencode-'))

    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { HOME: home, PATH: '' }
    const cli = path.join(home, '.opencode', 'bin', 'opencode')

    assert.equal(findAgentCli('opencode', env), null)
    mkdirSync(path.dirname(cli), { recursive: true })
    writeFileSync(cli, '#!/bin/sh\n', { mode: 0o700 })
    assert.equal(findAgentCli('opencode', env), cli)
  },
)

test(
  "Grok Build's own installer location is found without it on PATH",
  {
    skip:
      process.platform === 'win32' ||
      findAgentCli('grok', { HOME: os.tmpdir(), PATH: '' }) !== null,
  },
  (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-grok-'))

    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { HOME: home, PATH: '' }
    const cli = path.join(home, '.grok', 'bin', 'grok')

    assert.equal(findAgentCli('grok', env), null)
    mkdirSync(path.dirname(cli), { recursive: true })
    writeFileSync(cli, '#!/bin/sh\n', { mode: 0o700 })
    assert.equal(findAgentCli('grok', env), cli)
  },
)

test(
  "the OpenCode desktop app's own CLI is found without one on PATH",
  {
    skip:
      process.platform !== 'darwin' ||
      findAgentCli('opencode', { HOME: os.tmpdir(), PATH: '' }) !== null,
  },
  (t) => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-opencode-app-'))

    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { HOME: home, PATH: '' }
    const cli = path.join(
      home,
      'Applications',
      'OpenCode.app',
      'Contents',
      'Resources',
      'opencode-cli',
    )

    assert.equal(findAgentCli('opencode', env), null)
    mkdirSync(path.dirname(cli), { recursive: true })
    writeFileSync(cli, '#!/bin/sh\n', { mode: 0o700 })
    assert.equal(findAgentCli('opencode', env), cli)
  },
)

/** A Windows profile, with the platform faked for this test. */
function windowsProfile(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-claude-win-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const local = path.join(root, 'AppData', 'Local')

  Object.defineProperty(process, 'platform', { value: 'win32' })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    rmSync(root, { recursive: true, force: true })
  })
  const file = (...parts: string[]) => {
    const target = path.join(root, ...parts)

    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, '', { mode: 0o755 })

    return target
  }

  return { root, file, env: { USERPROFILE: root, LOCALAPPDATA: local, PATH: '' } }
}

test('on Windows, the Claude Store package is not searched: its claude.exe is the app', async (t) => {
  if (process.platform === 'win32') return t.skip('fakes PowerShell with a shell script')
  const { root, file, env } = windowsProfile(t)
  const app = file('WindowsApps', 'Claude_1.0_x64__id', 'app', 'claude.exe')
  // Stands in for Get-AppxPackage, listing only the Claude desktop app.
  const powershell = file('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const systemRoot = process.env.SystemRoot

  writeFileSync(powershell, `#!/bin/sh\necho 'Claude|${path.dirname(path.dirname(app))}'\n`)
  process.env.SystemRoot = root
  forgetWindowsStorePackages()
  t.after(() => {
    if (systemRoot === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = systemRoot
    forgetWindowsStorePackages()
  })

  assert.equal(await locateAgentCli('claude-code', env), null)
})

test("on Windows, an older Claude Desktop's alias is not taken for Claude Code", (t) => {
  const { file, env } = windowsProfile(t)
  const alias = file('AppData', 'Local', 'Microsoft', 'WindowsApps', 'claude.exe')
  const aliased = { ...env, PATH: path.dirname(alias) }

  assert.equal(findAgentCli('claude-code', aliased), null)
  const cli = file('.local', 'bin', 'claude.exe')

  assert.equal(findAgentCli('claude-code', aliased), cli)
})

test("on Windows, the desktop app's Claude Code is found in Claude-Data", (t) => {
  const { file, env } = windowsProfile(t)
  const cli = file('AppData', 'Local', 'Claude-Data', 'claude-code', '2.1.128', 'claude.exe')

  assert.equal(findAgentCli('claude-code', env), cli)
  assert.equal(appManagedCli(cli, env), true)
})

test("on Windows, Claude-Data kept inside the Store package's LocalCache is searched too", (t) => {
  const { file, env } = windowsProfile(t)
  const cache = ['AppData', 'Local', 'Packages', 'Claude_id', 'LocalCache', 'Local', 'Claude-Data']
  const cli = file(...cache, 'claude-code', '2.1.128', 'claude.exe')

  assert.equal(findAgentCli('claude-code', env), cli)
})
