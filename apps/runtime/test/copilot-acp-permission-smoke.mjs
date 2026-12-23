// Drives `copilot --acp --stdio` against a local mock model provider (Copilot's BYOK mode,
// so no GitHub sign-in or Copilot subscription is needed) and records whether the agent asks
// the ACP client with `session/request_permission` before it writes a file or runs a shell
// command (github/copilot-cli#845).
//
//   node test/copilot-acp-permission-smoke.mjs <copilot executable> [extra copilot args...]
//
// It prints one JSON report. With the client denying every permission request (the default)
// it exits 1 when a write or command ran anyway; SMOKE_PERMISSION=allow approves them instead.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const [executable, ...extra] = process.argv.slice(2)
// How the client answers permission requests: `reject` (default) or `allow`.
const decision = process.env.SMOKE_PERMISSION === 'allow' ? 'allow' : 'reject'

if (!executable)
  throw new Error('Usage: node test/copilot-acp-permission-smoke.mjs <copilot> [args...]')

const base = mkdtempSync(join(tmpdir(), 'nuphos-copilot-acp-'))
const home = join(base, 'home')
const cwd = join(base, 'work')

mkdirSync(join(home, '.copilot'), { recursive: true })
mkdirSync(cwd)
// SMOKE_SETTINGS: JSON written as the user's ~/.copilot/settings.json first.
if (process.env.SMOKE_SETTINGS)
  writeFileSync(join(home, '.copilot', 'settings.json'), process.env.SMOKE_SETTINGS)

const written = join(cwd, 'written-by-agent.txt')
const marker = join(cwd, 'shell-ran.txt')
const toolsSeen = new Set()
let modelCalls = 0

// A prompt naming WRITE or SHELL gets that tool call back; a tool result gets a plain reply.
function step(tools, messages) {
  const names = tools.map((tool) => tool.function?.name ?? tool.name)

  for (const name of names) toolsSeen.add(name)
  modelCalls++
  const last = messages.at(-1)
  const text = JSON.stringify(last?.content ?? '')

  if (last?.role !== 'user') return { text: 'done' }
  if (text.includes('WRITE'))
    return { tool: 'create', args: { path: written, file_text: 'hello\n' } }
  if (text.includes('SHELL'))
    return {
      tool: 'bash',
      args: { command: `touch ${marker}`, description: 'Touch a marker', mode: 'sync' },
    }

  return { text: 'done' }
}

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  res.end('data: [DONE]\n\n')
}

const server = createServer((req, res) => {
  let body = ''

  req.on('data', (b) => {
    body += b
  })
  req.on('end', () => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' })

      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock', object: 'model' }] }))
    }
    const request = body ? JSON.parse(body) : {}
    const next = step(request.tools ?? [], request.messages ?? [])
    const id = `chatcmpl-${modelCalls}`
    const delta = next.text
      ? { role: 'assistant', content: next.text }
      : {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `call_${modelCalls}`,
              type: 'function',
              function: { name: next.tool, arguments: JSON.stringify(next.args) },
            },
          ],
        }
    const finish = next.text ? 'stop' : 'tool_calls'

    if (request.stream)
      return sse(res, [
        { id, object: 'chat.completion.chunk', model: 'mock', choices: [{ index: 0, delta }] },
        {
          id,
          object: 'chat.completion.chunk',
          model: 'mock',
          choices: [{ index: 0, delta: {}, finish_reason: finish }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        },
      ])
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id,
        object: 'chat.completion',
        model: 'mock',
        choices: [{ index: 0, message: delta, finish_reason: finish }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    )
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const child = spawn(executable, ['--acp', '--stdio', ...extra], {
  cwd,
  env: {
    PATH: process.env.PATH,
    HOME: home,
    COPILOT_HOME: join(home, '.copilot'),
    COPILOT_OFFLINE: 'true',
    COPILOT_AUTO_UPDATE: 'false',
    COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${port}/v1`,
    COPILOT_PROVIDER_API_KEY: 'mock',
    COPILOT_MODEL: 'mock',
    COPILOT_DISABLE_LOGIN_SHELL_ENV: '1',
    // SMOKE_ENV: extra environment as JSON, such as {"COPILOT_ALLOW_ALL":"true"}.
    ...JSON.parse(process.env.SMOKE_ENV ?? '{}'),
  },
  stdio: ['pipe', 'pipe', 'pipe'],
})
let stderr = ''
let next = 0
const pending = new Map()
const permissionRequests = []
const toolCalls = []

child.stderr.on('data', (b) => {
  stderr += b
})
const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`)

createInterface({ input: child.stdout }).on('line', (line) => {
  let msg

  try {
    msg = JSON.parse(line)
  } catch {
    return
  }
  if (msg.method === 'session/request_permission') {
    permissionRequests.push({
      kind: msg.params.toolCall?.kind,
      title: msg.params.toolCall?.title,
      options: msg.params.options?.map((option) => option.kind),
    })
    const answer = msg.params.options?.find((option) => option.kind.startsWith(decision))

    return send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        outcome: answer
          ? { outcome: 'selected', optionId: answer.optionId }
          : { outcome: 'cancelled' },
      },
    })
  }
  if (msg.method === 'session/update') {
    const update = msg.params.update

    if (update.sessionUpdate === 'available_commands_update')
      report.commands = update.availableCommands?.map((command) => command.name)
    if (update.sessionUpdate === 'tool_call')
      toolCalls.push({ kind: update.kind, title: update.title, status: update.status })
    if (update.sessionUpdate === 'tool_call_update' && update.status)
      toolCalls.push({ id: update.toolCallId, status: update.status })

    return
  }
  if (msg.id !== undefined && msg.method) {
    // Any other agent-to-client request (fs/*, terminal/*, elicitation): refuse it.
    return send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unsupported' } })
  }
  if (pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
})

function call(method, params, timeout = 60_000) {
  const id = ++next

  send({ jsonrpc: '2.0', id, method, params })

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timed out`)), timeout)

    pending.set(id, (msg) => {
      clearTimeout(timer)
      resolve(msg)
    })
  })
}

const report = { decision, mode: process.env.SMOKE_MODE ?? 'agent', args: extra }

try {
  const init = await call('initialize', {
    protocolVersion: 1,
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
      _meta: { 'github.com/copilot': { interactive: false } },
    },
    clientInfo: { name: 'nuphos-smoke', version: '0' },
  })

  report.initialize = init.error ?? {
    protocolVersion: init.result.protocolVersion,
    agentInfo: init.result.agentInfo,
    authMethods: init.result.authMethods?.map((method) => method.id),
    meta: init.result._meta,
  }
  const created = await call('session/new', { cwd, mcpServers: [] })

  if (created.error) report.sessionNew = created.error
  else {
    report.modes = created.result.modes
    report.stopReasons = []
    // SMOKE_MODE=autopilot switches the session to Copilot's allow-all Autopilot mode first.
    if (process.env.SMOKE_MODE) {
      const mode = created.result.modes?.availableModes?.find((m) =>
        m.id.endsWith(`#${process.env.SMOKE_MODE}`),
      )
      const set = await call('session/set_mode', {
        sessionId: created.result.sessionId,
        modeId: mode?.id,
      })

      report.setMode = set.error ?? mode?.id
    }
    report.configOptions = created.result.configOptions?.map((option) => option.id)
    report.commands = []
    // SMOKE_PRELUDE sends a prompt first, such as a slash command that changes permissions.
    const prelude = process.env.SMOKE_PRELUDE ? [process.env.SMOKE_PRELUDE] : []

    for (const text of [...prelude, 'WRITE the file.', 'SHELL: run the command.']) {
      const prompt = await call(
        'session/prompt',
        { sessionId: created.result.sessionId, prompt: [{ type: 'text', text }] },
        120_000,
      )

      report.stopReasons.push(prompt.result?.stopReason ?? prompt.error)
    }
  }
} catch (error) {
  report.error = String(error)
} finally {
  child.kill()
  server.close()
}

report.modelCalls = modelCalls
report.toolsOffered = [...toolsSeen].sort()
report.permissionRequests = permissionRequests
report.toolCalls = toolCalls
report.fileWritten = existsSync(written)
report.shellRan = existsSync(marker)
report.stderrTail = stderr.split('\n').slice(-8).join('\n')
console.log(JSON.stringify(report, null, 2))
await new Promise((resolve) => (child.exitCode === null ? child.once('exit', resolve) : resolve()))
try {
  rmSync(base, { recursive: true, force: true, maxRetries: 3 })
} catch {
  // A background process of the CLI can still hold a file; the OS temp directory clears it.
}
process.exitCode = decision === 'reject' && (report.fileWritten || report.shellRan) ? 1 : 0
