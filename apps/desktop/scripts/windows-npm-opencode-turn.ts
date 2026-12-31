// Runs a first turn on the OpenCode that findAgentCli picks, through the runtime's ACP shim, as
// Desktop does: the shim spawns the CLI without a shell. It must not pick npm's opencode.cmd, which
// Node refuses to spawn that way (EINVAL). The turn is a teammate's in Desktop's own directory
// layout, whose database link is longer than the path Windows allows by default (#8349), and the
// conversation last ran on a runtime that was since removed, so its links lead nowhere.
// The model is a stub on this computer: a live free model fails the check once its quota is used up.
// Usage: node windows-npm-opencode-turn.ts <agent-cli-find module> <acp-shim.mjs>
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'

import type { AddressInfo } from 'node:net'

const [modulePath, shimPath] = process.argv.slice(2)

if (!modulePath || !shimPath)
  throw new Error('usage: windows-npm-opencode-turn.ts <agent-cli-find module> <acp-shim.mjs>')
const { findAgentCli } = (await import(pathToFileURL(path.resolve(modulePath)).href)) as {
  findAgentCli: (provider: 'opencode', env: NodeJS.ProcessEnv) => string | null
}
const cli = findAgentCli('opencode', process.env)

console.log(`findAgentCli: ${cli}`)
if (!cli || cli.toLowerCase().endsWith('.cmd')) throw new Error('no spawnable OpenCode found')

// An OpenAI-compatible model that always answers pong.
function chunk(delta: object, finishReason: string | null): string {
  const choices = [{ index: 0, delta, finish_reason: finishReason }]
  const data = { id: 'stub', object: 'chat.completion.chunk', created: 0, model: 'pong', choices }

  return `data: ${JSON.stringify(data)}\n\n`
}

const model = createServer((incoming, answer) => {
  if (!incoming.url?.endsWith('/chat/completions')) {
    answer.writeHead(404).end()

    return
  }
  answer.writeHead(200, { 'content-type': 'text/event-stream' })
  answer.end(
    `${chunk({ role: 'assistant', content: 'pong' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`,
  )
})

await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
const { port } = model.address() as AddressInfo

// Desktop's shimEnv: an empty home of its own, so no login.
const home = mkdtempSync(path.join(os.tmpdir(), 'nuphos-opencode-home-'))
const openabHome = path.join(home, 'users', '0'.repeat(24), 'openab-home-opencode')

mkdirSync(openabHome, { recursive: true })
const session = { env: { NUPHOS_SESSION_ID: 'conversation', NUPHOS_SESSION_ACTOR: 'teammate' } }
const removed = path.join(home, 'removed')
const { agentEnv } = await import(pathToFileURL(path.resolve(shimPath)).href)

agentEnv('opencode', session, { HOME: openabHome, NUPHOS_AGENT_HOME: removed })
rmSync(removed, { recursive: true })
const shim = spawn(process.execPath, [path.resolve(shimPath), 'opencode'], {
  env: {
    ...process.env,
    HOME: openabHome,
    USERPROFILE: openabHome,
    NUPHOS_AGENT_EXECUTABLE: cli,
    NUPHOS_AGENT_HOME: home,
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      model: 'stub/pong',
      provider: {
        stub: {
          npm: '@ai-sdk/openai-compatible',
          options: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: 'stub' },
          models: { pong: {} },
        },
      },
    }),
  },
  stdio: ['pipe', 'pipe', 'inherit'],
  windowsHide: true,
})
const timer = setTimeout(() => {
  shim.kill()
  throw new Error('no answer within 3 minutes')
}, 180_000)
const pending = new Map<number, (message: { result?: unknown; error?: unknown }) => void>()
let reply = ''
let nextId = 0

shim.on('exit', (code) => {
  if (pending.size) throw new Error(`the shim exited with ${code} before answering`)
})
createInterface({ input: shim.stdout }).on('line', (line) => {
  const message = JSON.parse(line)

  if (message.method === 'session/update') {
    const update = message.params.update

    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text')
      reply += String(update.content.text)
  } else if (message.method && message.id !== undefined) {
    shim.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unsupported' } })}\n`,
    )
  } else if (pending.has(message.id)) {
    pending.get(message.id)!(message)
    pending.delete(message.id)
  }
})

async function request(method: string, params: unknown): Promise<Record<string, unknown>> {
  const id = ++nextId
  const message = await new Promise<{ result?: unknown; error?: unknown }>((resolve) => {
    pending.set(id, resolve)
    shim.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })

  if (message.error) throw new Error(`${method}: ${JSON.stringify(message.error)}`)

  return message.result as Record<string, unknown>
}

await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
const { sessionId } = await request('session/new', {
  cwd: home,
  mcpServers: [],
  _meta: { 'ai.nuphos/session': session },
})
const { stopReason } = await request('session/prompt', {
  sessionId,
  prompt: [{ type: 'text', text: 'Reply with the single word pong and nothing else.' }],
})

clearTimeout(timer)
shim.kill()
model.close()
model.closeAllConnections()
console.log(`stopReason: ${stopReason}\nreply: ${reply}`)
if (stopReason !== 'end_turn' || reply.trim() !== 'pong')
  throw new Error('the first turn did not finish')
console.log('the first turn finished')
