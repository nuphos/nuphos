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
  const windows = process.platform === 'win32'
  // npm and pnpm leave a .cmd on Windows, which only cmd.exe starts.
  const claude = path.join(root, windows ? 'claude.cmd' : 'claude')
  const { PATH } = process.env
  const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')

  writeFileSync(claude, windows ? `@echo %* > "${ran}"\r\n` : `#!/bin/sh\necho "$@" > '${ran}'\n`)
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
  const requests: unknown[] = []
  const controller = {
    state: () => ({ agents: { 'claude-code': { cli } } }),
    refresh: () => Promise.resolve(),
    instanceRequest: (request: unknown) => {
      requests.push(request)

      return Promise.resolve({})
    },
  } as unknown as LocalRuntimeController
  const prepareHome = ((_provider: string, dir: string) => dir) as typeof prepareAgentHome

  return signInClaude(controller, root, 'user', prepareHome).then(() => ({
    ran: existsSync(ran) ? readFileSync(ran, 'utf8').replaceAll('"', '').trim() : null,
    requests,
  }))
}

test('an unknown sign-in, such as a failed Vault read, starts no login', async (t) => {
  assert.equal((await signIn(t, null)).ran, null)
})

test('a signed-out Claude Code is still signed in from the terminal', async (t) => {
  const { ran, requests } = await signIn(t, false)

  assert.equal(ran, 'auth login --claudeai')
  // Signed in from the terminal: listed again, also after someone removed it.
  assert.deepEqual(requests, [{ method: 'adopt', provider: 'claude-code' }])
})
