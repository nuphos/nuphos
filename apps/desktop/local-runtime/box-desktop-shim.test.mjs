import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { patchDesktopShim } from './adapter-patches.mjs'

// An agent that answers each request and reports the servers its session opened with.
const AGENT = `
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const result = m.method === 'session/new'
    ? { sessionId: 's1', configOptions: [], servers: m.params.mcpServers.map((s) => s.name) }
    : {}
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
})
`

/** The server names the agent is given, through the shim as a host builds it. */
async function openedWith(provider, desktopEnv) {
  const root = mkdtempSync(join(tmpdir(), 'nuphos-desktop-shim-'))
  const children = []

  try {
    cpSync(fileURLToPath(new URL('../../runtime/image', import.meta.url)), root, {
      recursive: true,
    })
    const file = join(root, 'acp-shim.mjs')

    writeFileSync(file, patchDesktopShim(readFileSync(file, 'utf8')))
    const { runShim } = await import(pathToFileURL(file))
    const input = new PassThrough()
    const output = new PassThrough()
    const replies = new Map()

    createInterface({ input: output }).on('line', (line) => {
      const message = JSON.parse(line)

      replies.get(message.id)?.(message)
    })
    runShim({
      provider,
      input,
      output,
      runtimeEnv: { HOME: root, PATH: process.env.PATH, ...desktopEnv },
      spawnAgent: (command, env) => {
        const child = spawn(process.execPath, ['-e', AGENT], {
          env,
          stdio: ['pipe', 'pipe', 'inherit'],
        })

        children.push(child)

        return child
      },
      onExit: () => {},
      settleMs: 20,
      log: () => {},
    })
    let id = 0
    const call = (method, params) =>
      new Promise((resolve) => {
        replies.set(++id, resolve)
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })

    await call('initialize', { protocolVersion: 1 })
    const reply = await call('session/new', {
      cwd: root,
      mcpServers: [{ type: 'http', name: 'tools', url: 'http://127.0.0.1:9/mcp', headers: [] }],
      _meta: { 'ai.nuphos/session': { env: { NUPHOS_SESSION_ID: 's1' } } },
    })

    return reply.result.servers
  } finally {
    for (const child of children) child.kill()
    rmSync(root, { recursive: true, force: true })
  }
}

const DESKTOP_HOST = {
  NUPHOS_DESKTOP_SESSION: '/bundle/desktop-session.mjs',
  NUPHOS_DESKTOP_POOL: '/agent/desktops',
}

test('OpenCode on a desktop host is given nuphos-desktop', { timeout: 20_000 }, async () => {
  assert.deepEqual(await openedWith('opencode', DESKTOP_HOST), ['tools', 'nuphos-desktop'])
})

test('another shim runtime on a desktop host is not', { timeout: 20_000 }, async () => {
  assert.deepEqual(await openedWith('grok', DESKTOP_HOST), ['tools'])
})

test('without a desktop host it is given only its own servers', { timeout: 20_000 }, async () => {
  assert.deepEqual(await openedWith('opencode', {}), ['tools'])
})
