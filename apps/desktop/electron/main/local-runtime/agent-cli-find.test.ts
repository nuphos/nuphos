import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  claudeCodeScript,
  copilotNativeBinary,
  findAgentCli,
  npmShimTarget,
} from './agent-cli-find.ts'

/** The .cmd shim npm's cmd-shim writes on Windows around a package's executable bin. */
const exeShim = (bin: string) =>
  '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n' +
  `"%dp0%\\node_modules\\${bin.split('/').join('\\')}"   %*\r\n`

/** What `npm install -g <package>` leaves in %APPDATA%\npm on Windows, for a package whose bin
 *  `bin` (relative to node_modules) is an executable. */
function npmGlobal(
  command: string,
  bin: string,
  withExe: boolean,
): { root: string; shim: string; exe: string; done: () => void } {
  const root = mkdtempSync(path.join(os.tmpdir(), `nuphos-npm-${command}-`))
  const npm = path.join(root, 'AppData', 'Roaming', 'npm')
  const exe = path.join(npm, 'node_modules', ...bin.split('/'))
  const shim = path.join(npm, `${command}.cmd`)

  mkdirSync(path.dirname(exe), { recursive: true })
  writeFileSync(shim, exeShim(bin))
  if (withExe) writeFileSync(exe, '', { mode: 0o755 })

  return { root, shim, exe, done: () => rmSync(root, { recursive: true, force: true }) }
}

for (const [provider, command, bin] of [
  ['claude-code', 'claude', '@anthropic-ai/claude-code/bin/claude.exe'],
  ['opencode', 'opencode', 'opencode-ai/bin/opencode.exe'],
] as const)
  test(`on Windows, npm's ${command}.cmd shim resolves to the ${command}.exe it runs`, (t) => {
    const { root, exe, done } = npmGlobal(command, bin, true)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

    // Agents spawn this path without a shell, and Node refuses a .cmd that way (EINVAL).
    Object.defineProperty(process, 'platform', { value: 'win32' })
    t.after(() => {
      Object.defineProperty(process, 'platform', platform)
      done()
    })
    const env = {
      USERPROFILE: root,
      APPDATA: path.join(root, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(root, 'AppData', 'Local'),
      PATH: '',
    }

    assert.equal(findAgentCli(provider, env), exe)
  })

test("on Windows, Antigravity's own installer location is found without it on PATH", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-agy-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  // Where antigravity.google/cli/install.ps1 puts it, leaving PATH alone.
  const exe = path.join(root, 'AppData', 'Local', 'agy', 'bin', 'agy.exe')

  Object.defineProperty(process, 'platform', { value: 'win32' })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    rmSync(root, { recursive: true, force: true })
  })
  const env = { USERPROFILE: root, LOCALAPPDATA: path.join(root, 'AppData', 'Local'), PATH: '' }

  assert.equal(findAgentCli('antigravity', env), null)
  mkdirSync(path.dirname(exe), { recursive: true })
  writeFileSync(exe, '', { mode: 0o755 })
  assert.equal(findAgentCli('antigravity', env), exe)
})

test(
  "on macOS and Linux, Antigravity's own installer location is found without it on PATH",
  { skip: process.platform === 'win32' },
  (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-agy-'))
    // Where antigravity.google/cli/install.sh puts it, leaving PATH alone.
    const exe = path.join(root, '.local', 'bin', 'agy')

    t.after(() => rmSync(root, { recursive: true, force: true }))
    const env = { HOME: root, PATH: '' }

    assert.equal(findAgentCli('antigravity', env), null)
    mkdirSync(path.dirname(exe), { recursive: true })
    writeFileSync(exe, '', { mode: 0o755 })
    assert.equal(findAgentCli('antigravity', env), exe)
  },
)

test("pnpm's .cmd shim resolves to the executable in its global store", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-pnpm-'))
  const bin =
    'global/5/.pnpm/@anthropic-ai+claude-code@2.1.358/node_modules/@anthropic-ai/claude-code/bin/claude.exe'
  const exe = path.join(root, ...bin.split('/'))
  const shim = path.join(root, 'claude.cmd')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.dirname(exe), { recursive: true })
  writeFileSync(exe, '', { mode: 0o755 })
  writeFileSync(shim, `@SETLOCAL\r\n@"%~dp0\\${bin.split('/').join('\\')}"   %*\r\n`)
  assert.equal(npmShimTarget(shim), exe)
})

for (const [entry, resolve] of [
  ['bin/claude.exe', npmShimTarget],
  ['cli.js', (file: string) => claudeCodeScript(npmShimTarget(file))],
] as const)
  test(`Yarn's global .cmd shim resolves through its second shim to ${entry}`, (t) => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-yarn-'))
    const modules = path.join(root, 'global', 'node_modules')
    const file = path.join(modules, '@anthropic-ai', 'claude-code', ...entry.split('/'))
    const shim = path.join(root, 'bin', 'claude.cmd')

    t.after(() => rmSync(root, { recursive: true, force: true }))
    for (const dir of [path.dirname(file), path.join(modules, '.bin'), path.dirname(shim)])
      mkdirSync(dir, { recursive: true })
    writeFileSync(file, '', { mode: 0o755 })
    writeFileSync(shim, '@"%~dp0\\..\\global\\node_modules\\.bin\\claude.cmd"   %*\r\n', {
      mode: 0o755,
    })
    writeFileSync(
      path.join(modules, '.bin', 'claude.cmd'),
      `@"%~dp0\\..\\@anthropic-ai\\claude-code\\${entry.replace('/', '\\')}"   %*\r\n`,
      { mode: 0o755 },
    )
    assert.equal(resolve(shim), file)
  })

for (const [entry, resolve] of [
  ['bin/claude.exe', npmShimTarget],
  ['cli.js', claudeCodeScript],
] as const)
  test(`Volta's .cmd shim resolves through the package's own shim to ${entry}`, (t) => {
    const volta = mkdtempSync(path.join(os.tmpdir(), 'nuphos-volta-'))

    t.after(() => rmSync(volta, { recursive: true, force: true }))
    const shim = path.join(volta, 'bin', 'claude.cmd')
    const bins = path.join(volta, 'tools', 'user', 'bins')
    const image = path.join(volta, 'tools', 'image', 'packages', '@anthropic-ai', 'claude-code')
    const target = path.join(image, 'node_modules', '@anthropic-ai', 'claude-code', entry)

    mkdirSync(path.dirname(shim))
    mkdirSync(bins, { recursive: true })
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(shim, '@echo off\r\nvolta run %~n0 %*\r\n')
    writeFileSync(
      path.join(bins, 'claude.json'),
      JSON.stringify({ name: 'claude', package: '@anthropic-ai/claude-code' }),
    )
    writeFileSync(path.join(image, 'claude.cmd'), exeShim(`@anthropic-ai/claude-code/${entry}`), {
      mode: 0o755,
    })
    writeFileSync(target, '', { mode: 0o755 })

    assert.equal(resolve(shim), target)

    // The same files, named by a path rather than a package name.
    writeFileSync(
      path.join(bins, 'claude.json'),
      JSON.stringify({ package: '../packages/@anthropic-ai/claude-code' }),
    )
    assert.equal(resolve(shim), shim)
  })

test('a .cmd shim that forwards to itself is kept as found', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-loop-'))
  const shim = path.join(root, 'claude.cmd')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(shim, '@"%~dp0\\claude.cmd"   %*\r\n', { mode: 0o755 })
  assert.equal(npmShimTarget(shim), shim)
})

test('a .cmd shim whose executable is missing is kept as found', (t) => {
  const { shim, done } = npmGlobal('opencode', 'opencode-ai/bin/opencode.exe', false)

  t.after(done)
  assert.equal(npmShimTarget(shim), shim)
})

test('a .cmd shim around a Node script is kept as found, even beside node.exe', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-npm-codex-'))
  const shim = path.join(root, 'codex.cmd')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(path.join(root, 'node.exe'), '', { mode: 0o755 })
  writeFileSync(
    shim,
    '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\n' +
      'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\n\r\n' +
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
  )
  assert.equal(npmShimTarget(shim), shim)
})

test('a CLI that is not a .cmd is kept as found', () => {
  const file = path.join('C:', 'Users', 'u', '.local', 'bin', 'claude.exe')

  assert.equal(npmShimTarget(file), file)
})

for (const [provider, command] of [
  ['claude-code', 'claude'],
  ['codex', 'codex'],
] as const)
  test(
    `on macOS and Linux, ${command} installed with \`bun install -g\` is found without bun's bin on PATH`,
    { skip: process.platform === 'win32' },
    (t) => {
      const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-bun-'))

      t.after(() => rmSync(root, { recursive: true, force: true }))
      // Bun's default global bin, which its installer adds to PATH only in a shell rc file.
      const own = path.join(root, '.bun', 'bin', command)
      const env = { HOME: root, PATH: '' }

      // A copy in a system folder such as /usr/local/bin may be found first; never bun's own path.
      assert.notEqual(findAgentCli(provider, env), own)
      mkdirSync(path.dirname(own), { recursive: true })
      writeFileSync(own, '', { mode: 0o755 })
      assert.equal(findAgentCli(provider, env), own)

      // A custom BUN_INSTALL comes first.
      const custom = path.join(root, 'bun-elsewhere', 'bin', command)

      mkdirSync(path.dirname(custom), { recursive: true })
      writeFileSync(custom, '', { mode: 0o755 })
      assert.equal(
        findAgentCli(provider, { ...env, BUN_INSTALL: path.join(root, 'bun-elsewhere') }),
        custom,
      )
    },
  )

test("on Windows, Claude Code installed with `bun install -g` is found without bun's bin on PATH", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-bun-win-'))
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const exe = path.join(root, '.bun', 'bin', 'claude.exe')

  Object.defineProperty(process, 'platform', { value: 'win32' })
  t.after(() => {
    Object.defineProperty(process, 'platform', platform)
    rmSync(root, { recursive: true, force: true })
  })
  const env = { USERPROFILE: root, LOCALAPPDATA: path.join(root, 'AppData', 'Local'), PATH: '' }

  assert.equal(findAgentCli('claude-code', env), null)
  mkdirSync(path.dirname(exe), { recursive: true })
  writeFileSync(exe, '', { mode: 0o755 })
  assert.equal(findAgentCli('claude-code', env), exe)
})

/** `npm install -g @github/copilot` under a Unix prefix: bin/copilot links to the Node loader, and
 *  the platform package sits in the package's node_modules, or beside it when npm hoists it. */
function copilotGlobal(platformPackage: 'nested' | 'hoisted' | 'none') {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'nuphos-npm-copilot-')))
  const pkg = path.join(root, 'lib', 'node_modules', '@github', 'copilot')
  const bin = path.join(root, 'bin', 'copilot')
  const name = `copilot-${process.platform === 'linux' ? 'linux' : process.platform}-${process.arch}`
  const platformDir =
    platformPackage === 'nested'
      ? path.join(pkg, 'node_modules', '@github', name)
      : path.join(pkg, '..', name)

  mkdirSync(pkg, { recursive: true })
  mkdirSync(path.dirname(bin), { recursive: true })
  writeFileSync(path.join(pkg, 'npm-loader.js'), '#!/usr/bin/env node\n', { mode: 0o755 })
  symlinkSync(path.join(pkg, 'npm-loader.js'), bin)
  if (platformPackage !== 'none') {
    mkdirSync(platformDir, { recursive: true })
    writeFileSync(
      path.join(platformDir, 'package.json'),
      JSON.stringify({ exports: { '.': './copilot' } }),
    )
    writeFileSync(path.join(platformDir, 'copilot'), '', { mode: 0o755 })
  }

  return { root, bin, native: path.join(platformDir, 'copilot') }
}

for (const layout of ['nested', 'hoisted'] as const)
  test(
    `npm's copilot loader resolves to the native binary of its ${layout} platform package`,
    {
      skip: process.platform === 'win32',
    },
    (t) => {
      const { root, bin, native } = copilotGlobal(layout)

      t.after(() => rmSync(root, { recursive: true, force: true }))
      assert.equal(copilotNativeBinary(bin), native)
      assert.equal(findAgentCli('copilot', { HOME: root, PATH: path.dirname(bin) }), native)
    },
  )

test(
  'the copilot loader is kept when its platform package is missing',
  {
    skip: process.platform === 'win32',
  },
  (t) => {
    const { root, bin } = copilotGlobal('none')

    t.after(() => rmSync(root, { recursive: true, force: true }))
    assert.equal(copilotNativeBinary(bin), bin)
  },
)

test("a copilot that is not npm's loader is kept as found", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-copilot-'))
  const file = path.join(root, 'copilot')

  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(file, '', { mode: 0o755 })
  assert.equal(copilotNativeBinary(file), file)
})
