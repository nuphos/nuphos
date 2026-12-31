import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'

import { runShim } from '../image/acp-shim.mjs'

export const TOOLS_SERVER = {
  type: 'http',
  name: 'nuphos-tools',
  url: 'http://127.0.0.1:1',
  headers: [],
}

/**
 * Opens a session once per list of servers, then prompts with `names`. Answers the permission
 * requests `agent`, the source of a stand-in for the provider's CLI, sent for them.
 */
export async function permissionRequests({ provider, agent }, names, opens = [[TOOLS_SERVER]]) {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-channel-reply-test-'))
  const input = new PassThrough()
  const output = new PassThrough()
  let child
  const replies = new Map()
  const seen = []
  let allSeen
  const asked = new Promise((resolve) => (allSeen = resolve))
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.method === 'session/request_permission') {
      if (seen.push(message.params.toolCall) === names.length) allSeen(seen)
    } else replies.get(message.id)?.(message)
  })
  const request = (id, method, params) =>
    new Promise((resolve) => {
      replies.set(id, resolve)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  runShim({
    provider,
    input,
    output,
    runtimeEnv: { HOME: home, PATH: process.env.PATH },
    spawnAgent: (command, env) =>
      (child = spawn(process.execPath, ['-e', agent], {
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
      })),
    onExit: () => {},
    log: () => {},
  })
  try {
    for (const [index, mcpServers] of opens.entries())
      await request(index, 'session/new', { cwd: home, mcpServers })
    void request('prompt', 'session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: names.join(' ') }],
    })
    return await asked
  } finally {
    child.kill()
    await rm(home, { recursive: true, force: true })
  }
}
