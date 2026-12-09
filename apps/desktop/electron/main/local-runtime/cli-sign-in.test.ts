import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { signInClaude } from './cli-sign-in.ts'

import type { AgentCliStatus } from './agent-cli.ts'
import type { prepareAgentHome } from './agent-home.ts'
import type { LocalRuntimeController } from './controller.ts'

// `nuphos agent` started in a terminal, with a `claude` on PATH that only records that it ran.
function signIn(t: { after: (fn: () => void) => void }, loggedIn: boolean | null) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'nuphos-cli-sign-in-'))
  const ran = path.join(root, 'ran')
  const claude = path.join(root, 'claude')
  const { PATH } = process.env
  const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

  writeFileSync(claude, `#!/bin/sh\necho "$@" > '${ran}'\n`)
  chmodSync(claude, 0o755)
  process.env.PATH = `${root}${path.delimiter}${PATH ?? ''}`
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
  t.after(() => {
    process.env.PATH = PATH
    if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
    else delete (process.stdin as { isTTY?: boolean }).isTTY
    rmSync(root, { recursive: true, force: true })
  })
  const cli = { installed: true, loggedIn, path: claude } as AgentCliStatus
  const controller = {
    state: () => ({ agents: { 'claude-code': { cli } } }),
    refresh: () => Promise.resolve(),
  } as unknown as LocalRuntimeController
  const prepareHome = ((_provider: string, dir: string) => dir) as typeof prepareAgentHome

  return signInClaude(controller, root, 'user', prepareHome).then(() =>
    existsSync(ran) ? readFileSync(ran, 'utf8').trim() : null,
  )
}

const posix = { skip: process.platform === 'win32' }

test('an unknown sign-in, such as a failed Vault read, starts no login', posix, async (t) => {
  assert.equal(await signIn(t, null), null)
})

test('a signed-out Claude Code is still signed in from the terminal', posix, async (t) => {
  assert.equal(await signIn(t, false), 'auth login --claudeai')
})
