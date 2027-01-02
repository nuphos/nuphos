import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import fs from 'node:fs'
import { lstat, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { syncBuiltinESMExports } from 'node:module'
import { createInterface } from 'node:readline'
import { mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  PROVIDERS,
  SESSION_META,
  SPAWN_ENV_META,
  agentEnv,
  failedMcpServer,
  nuphosToolsProblem,
  processTree,
  runShim,
  turnTiming,
} from '../image/acp-shim.mjs'
import { assignMcpServerAliases, NUPHOS_TOOLS } from '../image/mcp-aliases.mjs'

// A native ACP agent stand-in: answers every request with what it was asked and
// the env it runs under, so the test can see exactly what reached the agent.
const FAKE_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
let sessions = 0
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const seen = { method: m.method, params: m.params, pid: process.pid, env: {
    HOME: process.env.HOME, NUPHOS_TOKEN: process.env.NUPHOS_TOKEN, EXTRA: process.env.EXTRA,
    GROK_HOME: process.env.GROK_HOME, NUPHOS_AGENT_HOME: process.env.NUPHOS_AGENT_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    OPENCODE_DISABLE_AUTOUPDATE: process.env.OPENCODE_DISABLE_AUTOUPDATE,
    OPENCODE_DISABLE_PROJECT_CONFIG: process.env.OPENCODE_DISABLE_PROJECT_CONFIG,
    OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT,
    DSH_HOME: process.env.DSH_HOME, OPENAB_CREDENTIALS_DIR: process.env.OPENAB_CREDENTIALS_DIR,
    NODE_OPTIONS: process.env.NODE_OPTIONS, NUPHOS_ADOPT_FD: process.env.NUPHOS_ADOPT_FD,
    AGENT_CLI_CREDENTIAL_STORE: process.env.AGENT_CLI_CREDENTIAL_STORE,
    COPILOT_HOME: process.env.COPILOT_HOME, COPILOT_ALLOW_ALL: process.env.COPILOT_ALLOW_ALL,
    GH_TOKEN: process.env.GH_TOKEN, PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_CONFIG_FILES: process.env.PI_CONFIG_FILES }, cwd: process.cwd() }
  const result = m.method === 'session/new' ? { sessionId: 's' + ++sessions, configOptions: [], seen } : { seen }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
})
`

async function withShim(provider, run, agentScript = FAKE_AGENT, readOpenCodeRefusal, options) {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-shim-test-'))
  const input = new PassThrough()
  const output = new PassThrough()
  const children = []
  const replies = new Map()
  const notifications = []
  const outputs = []
  const exits = []
  createInterface({ input: output }).on('line', (line) => {
    const message = JSON.parse(line)
    outputs.push(message)
    if (message.method) notifications.push(message)
    replies.get(message.id)?.(message)
  })
  const { runtimeEnv, ...rest } = options ?? {}
  runShim({
    provider,
    input,
    output,
    runtimeEnv: { HOME: home, PATH: process.env.PATH, ...runtimeEnv },
    spawnAgent: (command, env, handoff, cwd) => {
      const child = spawn(process.execPath, ['-e', agentScript], {
        cwd,
        env: { ...env, FAKE_STATUS_PORT: command.includes('--port') ? command.at(-1) : '' },
        stdio: [
          'pipe',
          'pipe',
          provider === 'opencode' ? 'pipe' : 'inherit',
          ...(handoff ? ['pipe'] : []),
        ],
      })
      children.push({ command, child, env })
      return child
    },
    onExit: (code) => exits.push(code),
    settleMs: 20,
    refusalPollMs: 50,
    refusalQuietMs: 200,
    ...(readOpenCodeRefusal ? { readOpenCodeRefusal } : {}),
    log: () => {},
    ...rest,
  })
  let id = 0
  const call = (method, params) =>
    new Promise((resolve) => {
      replies.set(++id, resolve)
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  try {
    await run({ call, children, home, input, notifications, outputs, exits })
  } finally {
    for (const { child } of children) child.kill()
    await rm(home, { recursive: true, force: true })
  }
}

const session = (systemPrompt) => ({
  cwd: '/workspace',
  mcpServers: [],
  _meta: {
    [SESSION_META]: {
      systemPrompt,
      env: { NUPHOS_SESSION_ID: 'conversation-1', NUPHOS_TOKEN: 'token', EXTRA: 'dropped' },
    },
  },
})

test('the Nuphos tools check passes only when the bridge lists the tools', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-tools-check-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  fs.writeFileSync(join(dir, 'NUPHOS_TOKEN'), 'token')
  const backend = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const { id } = JSON.parse(body)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } }))
    })
  })
  await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
  t.after(() => backend.close())
  const tools = (url) => [
    {
      name: 'nuphos-tools',
      command: process.execPath,
      args: [fileURLToPath(new URL('../image/mcp-http-bridge.mjs', import.meta.url)), url],
      env: [{ name: 'OPENAB_CREDENTIALS_DIR', value: dir }],
    },
  ]

  assert.equal(await nuphosToolsProblem([]), undefined)
  assert.equal(
    await nuphosToolsProblem(tools(`http://127.0.0.1:${backend.address().port}/mcp`)),
    undefined,
  )
  assert.match(await nuphosToolsProblem(tools('http://nuphos-backend.invalid/mcp')), /ENOTFOUND/u)
  const missing = tools('http://127.0.0.1:9/mcp')
  missing[0].args[0] = join(dir, 'no-bridge.mjs')
  assert.match(await nuphosToolsProblem(missing), /the MCP bridge exited \(1\)/u)
})

test('a session whose Nuphos tools cannot start fails to open, saying why', async () => {
  await withShim(
    'antigravity',
    async ({ call, home }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/new', {
        cwd: home,
        mcpServers: [
          {
            type: 'http',
            name: 'nuphos-tools',
            url: 'http://127.0.0.1:9/mcp',
            headers: [{ name: 'Authorization', value: 'Bearer token' }],
          },
        ],
      })

      assert.equal(reply.result, undefined)
      assert.match(reply.error.message, /^The Nuphos tools could not start: .+HTTPS_PROXY/u)
    },
    FAKE_AGENT,
    undefined,
    { runtimeEnv: { OPENAB_CREDENTIALS_DIR: '/credentials' } },
  )
})

test('an OpenCode that exits while starting fails the waiting request with why', async () => {
  // As `opencode acp` 1.19.6 does when another process holds its database.
  const agent = `
    process.stderr.write('Error: Unexpected error\\n\\ndatabase is locked\\n', () => process.exit(1))
  `

  await withShim(
    'opencode',
    async ({ call, exits }) => {
      const reply = await call('initialize', { protocolVersion: 1 })

      assert.equal(
        reply.error?.message,
        'Internal error: OpenCode exited while starting: database is locked',
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.deepEqual(exits, [1])
    },
    agent,
  )
})

test('an OpenCode that exits while starting gives no cause an earlier start had', async () => {
  // Only the first start names a cause.
  const agent = `
    const fs = require('node:fs')
    const marker = process.env.HOME + '/started'
    if (fs.existsSync(marker)) process.exit(1)
    fs.writeFileSync(marker, '')
    process.stderr.write('database is locked\\n', () => process.exit(1))
  `

  await withShim(
    'opencode',
    async ({ call }) => {
      const reply = await call('initialize', { protocolVersion: 1 })

      assert.equal(reply.error?.message, 'Internal error: OpenCode exited while starting')
    },
    agent,
  )
})

test('an OpenCode that exits while starting shows no line it does not know', async () => {
  const agent = `
    process.stderr.write('Error: Unexpected error\\n\\nsomething made up\\n', () => process.exit(1))
  `

  await withShim(
    'opencode',
    async ({ call }) => {
      const reply = await call('initialize', { protocolVersion: 1 })

      assert.equal(reply.error?.message, 'Internal error: OpenCode exited while starting')
    },
    agent,
  )
})

test('closing the input while the agent is starting writes no error', async () => {
  const agent = `process.stdin.on('end', () => process.exit(0)).resume()`

  await withShim(
    'opencode',
    async ({ call, input, outputs, exits }) => {
      void call('initialize', { protocolVersion: 1 })
      await new Promise((resolve) => setTimeout(resolve, 100))
      input.end()
      for (let i = 0; i < 100 && !exits.length; i++)
        await new Promise((resolve) => setTimeout(resolve, 20))

      assert.deepEqual(exits, [0])
      assert.deepEqual(outputs, [])
    },
    agent,
  )
})

test('a failed OpenCode session call says what OpenCode logged', async (t) => {
  // As `opencode acp` 1.19.6 logs a write its database refused, shortened; the second line
  // names no cause, the third one names a URL.
  const failed = String.raw`timestamp=2026-01-01T00:00:00.000Z level=ERROR run=1 message=failed ref=err_1 error="EffectDrizzleQueryError: Failed query: insert into \"session\" (\"id\") values (?)\nparams: made-up value`
  const logged = [
    `timestamp=2026-01-01T00:00:00.000Z level=INFO run=1 message=opening\n${failed}${String.raw` (cause: Cause([Fail(effect/sql/SqlError: Failed to execute statement (cause: effect/sql/SqlError/ConstraintError: Failed to execute statement (cause: SQLiteError: no \"session\" today)))]))" cause="EffectDrizzleQueryError: Failed query\n    at x"`}`,
    `${failed}" cause="EffectDrizzleQueryError"`,
    `${failed} (cause: APIError: refused https://person:made-up-pass@x.test/v1?key=made-up-key)" cause="APIError"`,
  ]
  // As it answers then.
  const agent = `
    const logged = ${JSON.stringify(logged)}
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method } = JSON.parse(line)
      const reply = (body) => console.log(JSON.stringify({ jsonrpc: '2.0', id, ...body }))
      if (method !== 'session/new') return reply({ result: {} })
      console.error(logged.shift())
      setTimeout(() => reply({ error: {
        code: -32603,
        message: 'Internal error: OpenCode service failure',
        data: { service: 'session' },
      } }), 200)
    })
  `
  const written = []
  const write = process.stderr.write.bind(process.stderr)
  t.mock.method(process.stderr, 'write', (chunk, ...rest) => {
    written.push(String(chunk))
    return write('', ...rest)
  })

  await withShim(
    'opencode',
    async ({ call, home }) => {
      await call('initialize', { protocolVersion: 1 })
      const open = () => call('session/new', { cwd: home, mcpServers: [] })
      const named = await open()
      const unnamed = await open()
      const withUrl = await open()
      const masked = 'APIError: refused https://[redacted]@x.test/v1?key=[redacted]'

      assert.equal(
        named.error.message,
        'Internal error: OpenCode service failure: SQLiteError: no "session" today',
      )
      assert.deepEqual(named.error.data, { service: 'session' })
      assert.equal(unnamed.error.message, 'Internal error: OpenCode service failure')
      assert.equal(withUrl.error.message, `Internal error: OpenCode service failure: ${masked}`)
      assert.deepEqual(
        written.filter((chunk) => /OpenCode|timestamp=|made-up/u.test(chunk)),
        ['acp-shim: OpenCode error: SQLiteError\n', 'acp-shim: OpenCode error: APIError\n'],
      )
    },
    agent,
    undefined,
    {
      readOpenCodeConfig: async () => undefined,
      log: (line) => process.stderr.write(`acp-shim: ${line}\n`),
    },
  )
})

test('grok opens the session under its own env and takes the instructions as rules', async () => {
  await withShim('grok', async ({ call, children, home }) => {
    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { terminal: true, fs: { readTextFile: true } },
    })
    assert.equal(init.result.seen.method, 'initialize')
    // Commands run in the agent's own process, never in the gateway's.
    assert.deepEqual(init.result.seen.params.clientCapabilities, {
      terminal: false,
      fs: { readTextFile: true },
    })
    const reply = await call('session/new', session('Be Nuphos.'))
    const { seen } = reply.result

    // Respawned once, and the replayed initialize never reached the client.
    assert.equal(children.length, 2)
    assert.deepEqual(children[1].command, ['grok', 'agent', '--no-leader', 'stdio'])
    assert.notEqual(seen.pid, init.result.seen.pid)
    assert.equal(seen.env.NUPHOS_TOKEN, 'token')
    assert.equal(seen.env.EXTRA, undefined)
    assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
    assert.equal(seen.env.GROK_HOME, join(home, '.grok'))
    assert.equal(seen.params._meta.rules, 'Be Nuphos.')

    const prompt = await call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'hi' }],
    })
    assert.deepEqual(prompt.result.seen.params.prompt, [{ type: 'text', text: 'hi' }])
  })
})

test('a teammate reloading the session restarts the agent in their own home, and back', async () => {
  await withShim('grok', async ({ call, children }) => {
    const load = (actor) => {
      const params = session('Be Nuphos.')
      const env = {
        ...params._meta[SESSION_META].env,
        ...(actor ? { NUPHOS_SESSION_ACTOR: actor } : {}),
      }
      return call('session/load', {
        ...params,
        sessionId: 's1',
        _meta: { [SESSION_META]: { ...params._meta[SESSION_META], env } },
      })
    }
    await call('initialize', { protocolVersion: 1 })
    const owner = (await load()).result.seen
    const again = (await load()).result.seen
    const guest = (await load('guest')).result.seen
    const back = (await load()).result.seen

    // Same principal: same process. A different home: a new agent each time.
    assert.equal(again.pid, owner.pid)
    assert.notEqual(guest.env.HOME, owner.env.HOME)
    assert.notEqual(guest.pid, owner.pid)
    assert.equal(back.env.HOME, owner.env.HOME)
    assert.notEqual(back.pid, guest.pid)
    assert.equal(children.length, 4)
  })
})

test('OpenCode restarts when the session hides other skills, and only then', async () => {
  await withShim('opencode', async ({ call }) => {
    const load = (hidden) => {
      const params = session('Be Nuphos.')
      const env = { ...params._meta[SESSION_META].env, NUPHOS_HIDDEN_SKILLS: hidden }
      return call('session/load', {
        ...params,
        sessionId: 's1',
        _meta: { [SESSION_META]: { ...params._meta[SESSION_META], env } },
      })
    }
    await call('initialize', { protocolVersion: 1 })
    const first = (await load('aws')).result.seen
    const again = (await load('aws')).result.seen
    const other = (await load('jira')).result.seen
    const denied = (seen) => JSON.parse(seen.env.OPENCODE_CONFIG_CONTENT ?? '{}').permission?.skill

    assert.deepEqual(denied(first), { aws: 'deny' })
    assert.deepEqual(denied(other), { jira: 'deny' })
    assert.equal(again.pid, first.pid)
    assert.notEqual(other.pid, first.pid)
  })
})

test('OpenCode asks before shell commands, edits, web fetches and Nuphos tool calls, with or without hidden skills', async () => {
  await withShim('opencode', async ({ call }) => {
    const load = (hidden) => {
      const params = session('Be Nuphos.')
      const env = { ...params._meta[SESSION_META].env, NUPHOS_HIDDEN_SKILLS: hidden }
      return call('session/load', {
        ...params,
        sessionId: 's1',
        _meta: { [SESSION_META]: { ...params._meta[SESSION_META], env } },
      })
    }
    await call('initialize', { protocolVersion: 1 })
    for (const hidden of ['', 'aws']) {
      const { seen } = (await load(hidden)).result
      const permission = JSON.parse(seen.env.OPENCODE_CONFIG_CONTENT ?? '{}').permission ?? {}

      for (const tool of [
        'bash',
        'shell',
        'edit',
        'webfetch',
        'nuphos-tools_*',
        'nuphos-credentials_*',
      ])
        assert.equal(permission[tool], 'ask', `${tool} with hidden skills '${hidden}'`)
      assert.equal(permission['nuphos-tools_memory_get'], 'allow')
    }
  })
})

test('OpenCode reads the person’s config for a session without MCP servers, in each directory', async () => {
  const reads = []
  const readOpenCodeConfig = async (executable, env, cwd) => {
    reads.push(cwd)
    return { permission: cwd === '/other' ? { bash: 'deny' } : {} }
  }
  const check = async ({ call }) => {
    const load = (cwd) =>
      call('session/load', { ...session('Be Nuphos.'), sessionId: 's1', cwd, mcpServers: [] })
    await call('initialize', { protocolVersion: 1 })
    const first = (await load('/work')).result.seen
    const moved = (await load('/other')).result.seen
    const bash = (seen) => JSON.parse(seen.env.OPENCODE_CONFIG_CONTENT).permission['bash *']

    assert.deepEqual(bash(first), { '*': 'ask' })
    assert.deepEqual(bash(moved), { '*': 'deny' })
    assert.notEqual(moved.pid, first.pid)
    assert.deepEqual(reads, ['/work', '/other'])
  }
  await withShim('opencode', check, undefined, undefined, { readOpenCodeConfig })
})

test('OpenCode asks before the tools of the MCP servers a session opens with', async () => {
  const reads = []
  let theirs = { permission: { team_crm_delete: 'deny' } }
  const readOpenCodeConfig = async (executable, env, cwd) => {
    reads.push({ executable, content: env.OPENCODE_CONFIG_CONTENT, cwd })
    return theirs
  }
  const check = async ({ call }) => {
    const load = (names, cwd = '/work', hidden = '') => {
      const params = session('Be Nuphos.')
      const context = params._meta[SESSION_META]
      const env = { ...context.env, NUPHOS_HIDDEN_SKILLS: hidden }
      return call('session/load', {
        ...params,
        sessionId: 's1',
        cwd,
        mcpServers: names.map((name) => ({
          type: 'http',
          name,
          url: 'http://127.0.0.1:1',
          headers: [],
        })),
        _meta: { [SESSION_META]: { ...context, env } },
      })
    }
    await call('initialize', { protocolVersion: 1 })
    const first = (await load(['team crm', 'notes'])).result.seen
    const reordered = (await load(['notes', 'team crm'])).result.seen
    const moved = (await load(['notes', 'team crm'], '/other')).result.seen
    theirs = undefined
    const unread = (await load(['notes', 'billing'], '/work', 'aws')).result.seen
    const permission = (seen) => JSON.parse(seen.env.OPENCODE_CONFIG_CONTENT ?? '{}').permission

    assert.equal(permission(first)['team_crm_**'], 'ask')
    assert.equal(permission(first)['notes_**'], 'ask')
    assert.equal(permission(first)['team_crm_delete *'], 'deny')
    assert.equal(reordered.pid, first.pid)
    assert.notEqual(moved.pid, first.pid)
    // Each read is of the person's config alone, in the session's directory.
    assert.deepEqual(reads, [
      { executable: 'opencode', content: '', cwd: '/work' },
      { executable: 'opencode', content: '', cwd: '/other' },
      { executable: 'opencode', content: '', cwd: '/work' },
    ])
    // Unread, no rules are added for the servers, so the person's own rules decide.
    assert.equal(permission(unread)['billing_**'], undefined)
    assert.equal(permission(unread)['notes_**'], undefined)
    assert.deepEqual(permission(unread).skill, { aws: 'deny' })
    assert.equal(permission(unread).bash, 'ask')
    assert.equal(permission(unread)['team_crm_**'], undefined)
    assert.equal(permission(unread)['team_crm_delete *'], undefined)
  }
  await withShim('opencode', check, undefined, undefined, { readOpenCodeConfig })
})

// Records what reached the agent, and in which process.
const recordingAgent = (log, agent = FAKE_AGENT) =>
  agent.replace(
    'if (m.id === undefined) return',
    `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify([process.pid, m.method]) + String.fromCharCode(10))
  if (m.id === undefined) return`,
  )

async function openProject(run, script = recordingAgent, options) {
  const logs = await mkdtemp(join(tmpdir(), 'nuphos-shim-calls-'))
  const log = join(logs, 'calls')
  await withShim(
    'opencode',
    async (shim) => {
      const folder = join(shim.home, 'project')
      await fs.promises.mkdir(folder, { recursive: true })
      await fs.promises.writeFile(join(folder, 'opencode.json'), '{}')
      const load = (cwd = folder) =>
        shim.call('session/load', { ...session('Be Nuphos.'), sessionId: 's1', cwd })
      const prompt = () =>
        shim.call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      const cards = () =>
        shim.notifications.filter((message) => message.method === 'session/request_permission')
      const card = async (count) => {
        while (cards().length < count) await new Promise((resolve) => setTimeout(resolve, 5))
        return cards()[count - 1]
      }
      const answer = (request, optionId) =>
        shim.input.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { outcome: { outcome: 'selected', optionId } } })}\n`,
        )
      const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
      const boot = (await shim.call('initialize', { protocolVersion: 1 })).result.seen
      await run({ ...shim, boot, folder, load, prompt, cards, card, answer, calls })
    },
    script(log),
    undefined,
    options,
  )
  await rm(logs, { recursive: true, force: true })
}

test('OpenCode leaves a folder’s own settings out until the conversation allows them', async () => {
  await openProject(async ({ call, load, prompt, cards, card, answer, calls }) => {
    const opened = (await load()).result.seen
    assert.equal(opened.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1')
    await call('session/set_config_option', { sessionId: 's1', configId: 'model', value: 'm2' })

    const running = prompt()
    const request = await card(1)
    assert.equal(request.params.sessionId, 's1')
    assert.match(request.params.toolCall.rawInput, /can run programs/)
    assert.equal(calls().filter(([, method]) => method === 'session/prompt').length, 0)
    answer(request, 'once')

    const { seen } = (await running).result
    assert.equal(seen.method, 'session/prompt')
    assert.equal(seen.env.OPENCODE_DISABLE_PROJECT_CONFIG, undefined)
    assert.notEqual(seen.pid, opened.pid)
    assert.deepEqual(
      calls()
        .filter(([pid]) => pid === seen.pid)
        .map(([, method]) => method),
      ['initialize', 'session/resume', 'session/set_config_option', 'session/prompt'],
    )

    // Allowed once for the conversation: opening it again neither asks nor restarts.
    const again = (await load()).result.seen
    assert.equal(again.pid, seen.pid)
    await prompt()
    assert.equal(cards().length, 1)
  })
})

test('OpenCode does not run a prompt in a folder whose own settings are not allowed', async () => {
  await openProject(async ({ load, prompt, card, answer, calls, input, notifications }) => {
    await load()
    const denied = prompt()
    answer(await card(1), 'reject')
    assert.equal((await denied).result.stopReason, 'end_turn')
    const said = notifications.find(
      (message) => message.params.update?.sessionUpdate === 'agent_message_chunk',
    )
    assert.match(said.params.update.content.text, /OpenCode did not run.*automatic turn/)

    const stopped = prompt()
    await card(2)
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 's1' } })}\n`,
    )
    assert.equal((await stopped).result.stopReason, 'cancelled')
    assert.equal(calls().filter(([, method]) => method === 'session/prompt').length, 0)
  })
})

test('OpenCode asks about a folder only when it has settings that can run programs', async () => {
  await openProject(async ({ boot, home, load }) => {
    // Before any session says where it works, the process leaves project settings alone.
    assert.equal(boot.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1')
    const plain = join(home, 'plain')
    // What OpenCode writes there itself, and the person's own directory, ask nothing.
    await fs.promises.mkdir(join(plain, '.opencode', 'plans'), { recursive: true })
    await fs.promises.writeFile(join(plain, '.opencode', '.gitignore'), 'node_modules')
    await fs.promises.mkdir(join(home, '.opencode', 'plugin'), { recursive: true })
    assert.equal((await load(plain)).result.seen.env.OPENCODE_DISABLE_PROJECT_CONFIG, undefined)

    await fs.promises.mkdir(join(plain, '.opencode', 'plugin'))
    const nested = join(plain, 'apps', 'web')
    await fs.promises.mkdir(nested, { recursive: true })
    assert.equal((await load(nested)).result.seen.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1')
  })
})

test('OpenCode sees the settings above the folder a link leads to', async () => {
  await openProject(async ({ home, folder, load }) => {
    await fs.promises.mkdir(join(folder, 'sub'))
    const link = join(home, 'link')
    fs.symlinkSync(join(folder, 'sub'), link, 'junction')
    assert.equal((await load(link)).result.seen.env.OPENCODE_DISABLE_PROJECT_CONFIG, '1')
  })
})

// Keeps the person's defaults in a session, as OpenCode does, whatever settings it runs under.
const choosingAgent = (log) =>
  recordingAgent(log)
    .replace(
      'let sessions = 0',
      `let sessions = 0
const current = { model: 'fake/personal', mode: 'build' }
const offered = { model: ['fake/personal', 'fake/folder', 'fake/chosen'], mode: ['build', 'plan'] }
const configOptions = () => Object.keys(offered).map((id) => ({ id, category: id,
  currentValue: current[id], options: offered[id].map((value) => ({ value })) }))`,
    )
    .replace(
      'const result =',
      `if (m.method === 'session/load' || m.method === 'session/resume')
    Object.assign(current, { model: 'fake/personal', mode: 'build' })
  if (m.method === 'session/set_config_option') current[m.params.configId] = m.params.value
  seen.current = { ...current }
  const result = m.method !== 'session/prompt' ? { sessionId: 's1', configOptions: configOptions(), seen } :`,
    )

// The folder chooses \`chosen\`; read without project settings, only the person's model is set.
const folderChoosing = (chosen) => ({
  readOpenCodeConfig: async (_executable, env) => ({
    model: 'fake/personal',
    ...(env.OPENCODE_DISABLE_PROJECT_CONFIG ? {} : chosen),
  }),
})

for (const [what, settings, id, value, picked] of [
  ['model', { model: 'fake/folder' }, 'model', 'fake/folder', 'fake/chosen'],
  ['default agent', { default_agent: 'plan' }, 'mode', 'plan', 'build'],
])
  test(`OpenCode takes the folder’s ${what} once allowed, unless one was chosen`, async () => {
    for (const choice of [undefined, picked])
      await openProject(
        async ({ call, load, prompt, card, answer }) => {
          await load()
          if (choice)
            await call('session/set_config_option', {
              sessionId: 's1',
              configId: id,
              value: choice,
            })
          const running = prompt()
          answer(await card(1), 'once')
          assert.equal((await running).result.seen.current[id], choice ?? value)
          // Opened again, the session still holds the person's default underneath.
          await load()
          if (!choice) assert.equal((await prompt()).result.seen.current[id], value)
        },
        choosingAgent,
        folderChoosing(settings),
      )
  })

// The backend stores the model a session reports and sends it back with the next open.
for (const [what, atCreation, expected] of [
  ['takes the folder’s model', undefined, 'fake/folder'],
  ['keeps a model chosen at creation', 'fake/personal', 'fake/personal'],
])
  test(`OpenCode ${what} when allowed after an earlier refusal`, async () => {
    await openProject(
      async ({ call, folder, prompt, card, answer }) => {
        const load = (model) =>
          call('session/load', {
            sessionId: 's1',
            cwd: folder,
            mcpServers: [],
            _meta: { 'ai.nuphos/runtimeDefaults': model ? { model } : {} },
          })
        await load(atCreation)
        const denied = prompt()
        answer(await card(1), 'reject')
        await denied
        await load('fake/personal')
        const running = prompt()
        answer(await card(2), 'once')
        assert.equal((await running).result.seen.current.model, expected)
      },
      choosingAgent,
      folderChoosing({ model: 'fake/folder' }),
    )
  })

test('OpenCode asks about settings added after the folder was opened', async () => {
  await openProject(async ({ home, load, prompt, card, answer, calls }) => {
    const plain = join(home, 'plain')
    await fs.promises.mkdir(plain)
    await load(plain)
    await fs.promises.writeFile(join(plain, 'opencode.json'), '{}')

    const running = prompt()
    const request = await Promise.race([card(1), running])
    assert.equal(request.method, 'session/request_permission')
    assert.equal(calls().filter(([, method]) => method === 'session/prompt').length, 0)
    answer(request, 'once')
    assert.equal((await running).result.seen.method, 'session/prompt')
  })
})

test('opencode shares only its own data directory with the runtime home', async () => {
  await withShim('opencode', async ({ call, children, home }) => {
    await call('initialize', { protocolVersion: 1 })
    const { seen } = (await call('session/new', session('Be Nuphos.'))).result

    assert.deepEqual(children[1].command.slice(0, 5), [
      'opencode',
      'acp',
      '--hostname',
      '127.0.0.1',
      '--port',
    ])
    assert.ok(Number(children[1].command[5]) > 0)
    assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
    // The rest of XDG_DATA_HOME stays the conversation's own.
    assert.equal(seen.env.XDG_DATA_HOME, join(seen.env.HOME, '.local', 'share'))
    assert.equal(
      await realpath(join(seen.env.XDG_DATA_HOME, 'opencode')),
      await realpath(join(home, '.local', 'share', 'opencode')),
    )
    // Its provider settings too, such as Bedrock's region; not the rest of the config.
    assert.equal(seen.env.XDG_CONFIG_HOME, join(seen.env.HOME, '.config'))
    assert.equal(
      await realpath(join(seen.env.XDG_CONFIG_HOME, 'opencode')),
      await realpath(join(home, '.config', 'opencode')),
    )
    assert.equal(seen.env.OPENCODE_DISABLE_AUTOUPDATE, '1')
    assert.equal(seen.params._meta.rules, undefined)
  })
})

test('cursor runs a trusted `cursor-agent acp` with its file login shared from the runtime home', async () => {
  await withShim('cursor', async ({ call, children, home }) => {
    await call('initialize', { protocolVersion: 1 })
    const { seen } = (await call('session/new', session('Be Nuphos.'))).result

    assert.deepEqual(children[1].command, [
      'cursor-agent',
      '--trust',
      '--disable-project-configs',
      'acp',
    ])
    assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
    assert.equal(seen.env.AGENT_CLI_CREDENTIAL_STORE, 'file')
    // Its login and settings: ~/.cursor on macOS, ~/.config/cursor elsewhere.
    for (const dir of ['.cursor', join('.config', 'cursor')])
      assert.equal(await realpath(join(seen.env.HOME, dir)), await realpath(join(home, dir)))
    // No system prompt over ACP: the instructions lead the first prompt.
    assert.equal(seen.params._meta?.rules, undefined)
    const prompt = (
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
    ).result.seen.params.prompt
    assert.match(prompt[0].text, /<nuphos-instructions>\nBe Nuphos\.\n/u)
    assert.equal(prompt[1].text, 'hi')
  })
})

test("custom runs the owner's program with its arguments, and the instructions lead the first prompt", async () => {
  const runtimeEnv = {
    NUPHOS_AGENT_EXECUTABLE: '/opt/my-agent/bin/agent',
    NUPHOS_AGENT_ARGS: JSON.stringify(['--acp', '--profile', 'work space']),
  }

  await withShim(
    'custom',
    async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      const { seen } = (await call('session/new', session('Be Nuphos.'))).result

      assert.deepEqual(children[1].command, [
        '/opt/my-agent/bin/agent',
        '--acp',
        '--profile',
        'work space',
      ])
      assert.equal(seen.params._meta?.rules, undefined)
      const prompt = (
        await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      ).result.seen.params.prompt
      assert.match(prompt[0].text, /<nuphos-instructions>\nBe Nuphos\.\n/u)
      assert.equal(prompt[1].text, 'hi')
    },
    undefined,
    undefined,
    { runtimeEnv },
  )
})

test("custom gives the owner's variables to the program alone, over its own", async () => {
  const own = {
    MY_KEY: 'k',
    HOME: '/srv/agent',
    NODE_OPTIONS: '--max-old-space-size=64',
    GATEWAY_LISTEN: '0.0.0.0:1',
    // Names the shim starts the program by: they are the program's to see, never its own.
    NUPHOS_AGENT_EXECUTABLE: '/opt/other',
    NUPHOS_AGENT_ARGS: '["--other"]',
  }
  const runtimeEnv = {
    NUPHOS_AGENT_EXECUTABLE: '/opt/my-agent/bin/agent',
    NUPHOS_AGENT_ARGS: '["--acp"]',
    NUPHOS_AGENT_ENV: JSON.stringify(own),
  }

  await withShim(
    'custom',
    async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      assert.equal(children.length, 2)
      for (const { command, env } of children) {
        assert.deepEqual(command, ['/opt/my-agent/bin/agent', '--acp'])
        assert.deepEqual({ ...env, ...own }, env)
        assert.equal('NUPHOS_AGENT_ENV' in env, false)
      }
    },
    undefined,
    undefined,
    { runtimeEnv },
  )
  // Nothing of it reached this process, which runs under the runtime's own.
  assert.equal(runtimeEnv.NODE_OPTIONS, undefined)
  assert.equal(runtimeEnv.GATEWAY_LISTEN, undefined)
})

test('custom ignores arguments that are not a JSON array of strings', async () => {
  await withShim(
    'custom',
    async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))

      assert.deepEqual(children[1].command, ['/opt/my-agent/bin/agent'])
    },
    undefined,
    undefined,
    { runtimeEnv: { NUPHOS_AGENT_EXECUTABLE: '/opt/my-agent/bin/agent', NUPHOS_AGENT_ARGS: '{' } },
  )
})

test('codebuddy runs `codebuddy --acp` with its login file shared from the runtime home', async () => {
  await withShim('codebuddy', async ({ call, children, home }) => {
    await call('initialize', { protocolVersion: 1 })
    const { seen } = (await call('session/new', session('Be Nuphos.'))).result

    assert.deepEqual(children[1].command, ['codebuddy', '--acp'])
    assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
    const auth = join(
      process.platform === 'darwin'
        ? join('Library', 'Application Support')
        : join('.local', 'share'),
      'CodeBuddyExtension',
      'Data',
      'Public',
      'auth',
    )
    assert.equal(await realpath(join(seen.env.HOME, auth)), await realpath(join(home, auth)))
    // No system prompt over ACP: the instructions lead the first prompt.
    assert.equal(seen.params._meta?.rules, undefined)
    const prompt = (
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
    ).result.seen.params.prompt
    assert.match(prompt[0].text, /<nuphos-instructions>\nBe Nuphos\.\n/u)
    assert.equal(prompt[1].text, 'hi')
  })
})

test('a cursor agent OpenAB warmed takes the session in place of a restart (#5158)', async () => {
  await withShim(
    'cursor',
    async ({ call, children, home }) => {
      await call('initialize', { protocolVersion: 1 })
      const params = session('Be Nuphos.')
      const reply = await call('session/new', {
        ...params,
        cwd: process.cwd(),
        _meta: { ...params._meta, [SPAWN_ENV_META]: { OPENAB_CREDENTIALS_DIR: '/credentials' } },
      })
      const { seen } = reply.result

      // The throwaway session warmed it; the client gets the next one, from the same process.
      assert.equal(reply.result.sessionId, 's2')
      assert.equal(children.length, 1)
      assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
      assert.equal(seen.env.NUPHOS_TOKEN, 'token')
      assert.equal(seen.env.OPENAB_CREDENTIALS_DIR, '/credentials')
      assert.equal(seen.cwd, process.cwd())
      // The preload leaves nothing behind for the commands the agent runs.
      assert.equal(seen.env.NODE_OPTIONS, undefined)
      assert.equal(seen.env.NUPHOS_ADOPT_FD, undefined)
      assert.equal(seen.params._meta[SPAWN_ENV_META], undefined)
    },
    FAKE_AGENT,
    undefined,
    { runtimeEnv: { NUPHOS_PREWARM: '1' }, platform: 'linux' },
  )
})

test('a warmed cursor agent takes the spawn env of a session without its own home', async () => {
  await withShim(
    'cursor',
    async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      const { seen } = (
        await call('session/new', {
          cwd: process.cwd(),
          mcpServers: [],
          _meta: { [SPAWN_ENV_META]: { OPENAB_CREDENTIALS_DIR: '/credentials' } },
        })
      ).result

      assert.equal(children.length, 1)
      assert.equal(seen.env.OPENAB_CREDENTIALS_DIR, '/credentials')
    },
    FAKE_AGENT,
    undefined,
    { runtimeEnv: { NUPHOS_PREWARM: '1' }, platform: 'linux' },
  )
})

test('a warmed cursor agent that cannot take the session is restarted under it', async () => {
  await withShim(
    'cursor',
    async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      // The handoff channel breaks as the shim writes to it.
      const channel = children[0].child.stdio[3]
      channel.write = () => channel.destroy()
      const params = { ...session('Be Nuphos.'), cwd: process.cwd() }
      const { seen } = (await call('session/new', params)).result

      assert.equal(children.length, 2)
      assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
      assert.equal(seen.env.NODE_OPTIONS, undefined)
    },
    FAKE_AGENT,
    undefined,
    { runtimeEnv: { NUPHOS_PREWARM: '1' }, platform: 'linux' },
  )
})

test('a warmed cursor agent does not serve another folder, which it was not told to trust', async () => {
  await withShim(
    'cursor',
    async ({ call, children, home }) => {
      await call('initialize', { protocolVersion: 1 })
      const params = { ...session('Be Nuphos.'), cwd: home }
      const { seen } = (await call('session/new', params)).result

      assert.equal(children.length, 2)
      assert.equal(seen.cwd, await realpath(home))
    },
    FAKE_AGENT,
    undefined,
    { runtimeEnv: { NUPHOS_PREWARM: '1' }, platform: 'linux' },
  )
})

test(
  'a cursor release without --disable-project-configs gets neither trust flag',
  { skip: process.platform === 'win32' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuphos-cursor-version-'))
    try {
      for (const [version, flags] of [
        ['2026.05.05-abc', []],
        ['2026.05.16-abc', ['--trust', '--disable-project-configs']],
      ]) {
        const cli = join(dir, version)
        fs.writeFileSync(cli, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 })
        await withShim(
          'cursor',
          async ({ call, children }) => {
            await call('initialize', { protocolVersion: 1 })
            assert.deepEqual(children[0].command, [cli, ...flags, 'acp'])
          },
          FAKE_AGENT,
          undefined,
          { runtimeEnv: { NUPHOS_AGENT_EXECUTABLE: cli } },
        )
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
)

test('opencode on Windows opens its database by the short path, not through the link (#8349)', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-shim-test-'))
  const { platform } = process
  const databaseOn = (os, context, extra = {}) => {
    Object.defineProperty(process, 'platform', { value: os })
    return agentEnv('opencode', context, { HOME: home, ...extra }).OPENCODE_DB
  }
  const conversation = { env: { NUPHOS_SESSION_ID: 'conversation' } }
  try {
    assert.equal(
      databaseOn('win32', conversation),
      join(home, '.local', 'share', 'opencode', 'opencode.db'),
    )
    // The owner's own choice stands, and nothing changes where long paths work.
    assert.equal(databaseOn('win32', conversation, { OPENCODE_DB: 'mine.db' }), 'mine.db')
    assert.equal(databaseOn('win32', undefined), undefined)
    assert.equal(databaseOn('linux', conversation), undefined)
  } finally {
    Object.defineProperty(process, 'platform', { value: platform })
    await rm(home, { recursive: true, force: true })
  }
})

test('a link the OS refuses never fails the turn, and Windows gets a junction', async () => {
  // Windows refuses a symlink to a user without Developer Mode or an administrator.
  const links = []
  const refused = mock.method(fs, 'symlinkSync', (...args) => {
    links.push(args)
    throw Object.assign(new Error('EPERM: operation not permitted, symlink'), { code: 'EPERM' })
  })
  syncBuiltinESMExports()
  try {
    await withShim('opencode', async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await Promise.race([
        call('session/new', session('Be Nuphos.')),
        new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 5000)),
      ])

      assert.match(reply.result?.seen?.env.HOME ?? '', /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
      // OpenCode's two links, Gradle's caches and pnpm's nine metadata directories.
      assert.equal(links.length, 12)
      // Node makes a junction from this on Windows and ignores it elsewhere.
      for (const args of links) assert.equal(args[2], 'junction')
    })
  } finally {
    refused.mock.restore()
    syncBuiltinESMExports()
  }
})

test("a conversation moved to another runtime gets that runtime's shared directories", async () => {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-shim-test-'))
  const shared = join('.local', 'share', 'opencode')
  const prepare = (runtime) => {
    const env = { HOME: home, NUPHOS_AGENT_HOME: join(home, runtime) }
    const { XDG_DATA_HOME } = agentEnv(
      'opencode',
      { env: { NUPHOS_SESSION_ID: 'conversation' } },
      env,
    )
    return join(XDG_DATA_HOME, 'opencode')
  }
  try {
    const link = prepare('a')
    fs.writeFileSync(join(home, 'a', shared, 'auth.json'), 'a')

    // While the first runtime is still there, its login must not follow the conversation.
    assert.equal(prepare('b'), link)
    assert.equal(await realpath(link), await realpath(join(home, 'b', shared)))
    assert.equal(fs.readFileSync(join(home, 'a', shared, 'auth.json'), 'utf8'), 'a')

    // Once it is removed, the link leads nowhere and the agent cannot start (EEXIST).
    await rm(join(home, 'b'), { recursive: true })
    prepare('c')
    assert.equal(await realpath(link), await realpath(join(home, 'c', shared)))

    // A directory the conversation made itself is kept.
    fs.unlinkSync(link)
    fs.mkdirSync(link)
    fs.writeFileSync(join(link, 'own'), '')
    prepare('a')
    assert.ok(fs.existsSync(join(link, 'own')))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

// Like DeepSeek Harness: resumes sessions, but has no session/load.
const RESUMING_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const result = m.method === 'initialize'
    ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [] }
    : { method: m.method, sessionId: m.params?.sessionId, dshHome: process.env.DSH_HOME }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
})
`

test('dsh keeps its home in the runtime home and resumes the sessions OpenAB loads', async () => {
  await withShim(
    'dsh',
    async ({ call, children, home }) => {
      const init = await call('initialize', { protocolVersion: 1 })
      // OpenAB restores only agents that advertise load.
      assert.equal(init.result.agentCapabilities.loadSession, true)
      assert.deepEqual(init.result.agentCapabilities.sessionCapabilities, { resume: {} })

      const reply = await call('session/load', { ...session('Be Nuphos.'), sessionId: 's1' })
      assert.deepEqual(children[1].command, ['dsh', '--profile', 'acp'])
      assert.equal(reply.result.method, 'session/resume')
      assert.equal(reply.result.sessionId, 's1')
      assert.equal(reply.result.dshHome, join(home, '.dsh'))
    },
    RESUMING_AGENT,
  )
})

// Like DeepSeek Harness: opens no session while one of its MCP servers fails, and names it
// in the error as its ACP SDK reports one. Servers named Magpie or Heron, or at port 9, never
// connect.
const FAILING_MCP_AGENT = `
const { createHash } = require('node:crypto')
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const opens = []
const UNREACHABLE = 'http://127.0.0.1:9/mcp'
const dshName = (name) => /^[A-Za-z0-9_-]{1,32}$/.test(name) ? name
  : (name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 20) + '_' +
    createHash('sha256').update(name).digest('hex').slice(0, 8)).slice(0, 32)
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'initialize')
    return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } }, authMethods: [] } })
  if (m.method === 'session/new' || m.method === 'session/resume') {
    const names = m.params.mcpServers.map((s) => s.name)
    opens.push(names)
    const failed = m.params.mcpServers.find((s) => /^(Magpie|Heron)\\b/.test(s.name) || s.url === UNREACHABLE)?.name
    if (failed) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32603,
      message: 'Internal error', data: { details: 'mcp-client(' + dshName(failed) +
        '): initial connection or tool synchronization failed' } } })
    return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: m.params.sessionId ?? 's1', opens } })
  }
  send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn', prompt: m.params.prompt } })
})
`

// Opens with whatever MCP servers it is given, and answers a prompt with it.
const ECHOING_MCP_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const opens = []
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new') opens.push(m.params.mcpServers.map((s) => s.name))
  const result = m.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
    : m.method === 'session/new' ? { sessionId: 's1', opens }
    : { stopReason: 'end_turn', prompt: m.params.prompt }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
})
`

const createHashHex = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8)

const mcpServer = (name) => ({
  type: 'http',
  name,
  url: `https://${name.length}.mcp.test/mcp`,
  headers: [],
})

test('dsh opens the session once more without the MCP server that failed, and names it', async () => {
  await withShim(
    'dsh',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/new', {
        ...session('Be Nuphos.'),
        mcpServers: ['nuphos-tools', 'Magpie', 'Linear'].map(mcpServer),
      })
      assert.equal(reply.error, undefined)
      assert.deepEqual(reply.result.opens, [
        ['nuphos-tools', 'Magpie', 'Linear'],
        ['nuphos-tools', 'Linear'],
      ])
      const first = await call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hi' }],
      })
      assert.deepEqual(first.result.prompt, [
        {
          type: 'text',
          text:
            '<nuphos-instructions>\nBe Nuphos.\n\n## Custom MCP servers\n\n' +
            '- Magpie was not added: it did not connect or list its tools when the session ' +
            'opened. DeepSeek Harness opens no session while one of its MCP servers fails, so ' +
            'the server is left out.\n</nuphos-instructions>',
        },
        { type: 'text', text: 'hi' },
      ])
    },
    FAILING_MCP_AGENT,
  )
})

test('OpenCode 2.x finds the session’s MCP servers in a file while it opens the session', async (t) => {
  const silent = createServer(() => {})
  await new Promise((resolve) => silent.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    silent.closeAllConnections()
    silent.close()
  })
  const at = (name, url) => ({
    type: 'http',
    name,
    url,
    headers: [{ name: 'Authorization', value: 'Bearer token' }],
  })
  const connector = 'http://127.0.0.1:1/mcp-servers/1'
  const check = async ({ call }) => {
    await call('initialize', { protocolVersion: 1 })
    for (const method of ['session/load', 'session/load']) {
      const { content, file, mode, servers } = (
        await call(method, {
          ...session('Be Nuphos.'),
          sessionId: 's1',
          mcpServers: [
            at('notes', 'http://127.0.0.1:1/mcp'),
            at('connector', connector),
            // Without a bearer token it stays HTTP, so it is probed.
            { ...at('silent', `http://127.0.0.1:${silent.address().port}/mcp`), headers: [] },
          ],
        })
      ).result
      assert.deepEqual(Object.keys(servers ?? {}), ['notes', 'connector'])
      assert.equal(servers.notes.type, 'local')
      assert.equal(servers.notes.command.at(-1), 'http://127.0.0.1:1/mcp')
      assert.equal(servers.notes.environment.OPENAB_CREDENTIALS_DIR, '/credentials')
      assert.equal(servers.connector.url, connector)
      assert.doesNotMatch(content, /Bearer/)
      if (process.platform !== 'win32') assert.equal(mode, 0o600)
      await assert.rejects(stat(file), { code: 'ENOENT' })
    }
  }
  const agent = `
    const { readFileSync, statSync } = require('node:fs')
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      const { id, method } = JSON.parse(line)
      if (id === undefined) return
      const result = { protocolVersion: 1, agentCapabilities: {} }
      if (method === 'session/load') {
        result.content = process.env.OPENCODE_CONFIG_CONTENT
        result.file = JSON.parse(result.content).plugin[0][1].servers
        try {
          result.mode = statSync(result.file).mode & 0o777
          result.servers = JSON.parse(readFileSync(result.file, 'utf8'))
        } catch {}
      }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
    })
  `
  await withShim('opencode', check, agent, undefined, {
    runtimeEnv: { OPENAB_CREDENTIALS_DIR: '/credentials' },
    readOpenCodeConfig: async () => ({ asksByPlugin: true }),
    mcpSilentMs: 300,
  })
})

test('the file with the MCP servers goes when OpenCode 2.x never finishes opening the session', async (t) => {
  const shim = `
    import { spawn } from 'node:child_process'
    import { runShim } from ${JSON.stringify(new URL('../image/acp-shim.mjs', import.meta.url).href)}
    const agent = \`
      const { existsSync, writeFileSync } = require('node:fs')
      require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
        const { id, method } = JSON.parse(line)
        if (method === 'session/new') {
          const file = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).plugin[0][1].servers
          writeFileSync(process.env.SEEN, String(existsSync(file)))
          if (process.env.CUT === 'agent') process.exit(3)
        } else if (id !== undefined) {
          const result = { protocolVersion: 1, agentCapabilities: {} }
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\\\n')
        }
      }).on('close', () => process.exit(0))\`
    runShim({
      provider: 'opencode',
      input: process.stdin,
      output: process.stdout,
      runtimeEnv: { HOME: process.env.HOME, PATH: process.env.PATH },
      spawnAgent: (command, env, handoff, cwd) =>
        spawn(process.execPath, ['-e', agent], {
          cwd,
          env: { ...env, SEEN: process.env.SEEN, CUT: process.env.CUT },
          stdio: ['pipe', 'pipe', 'pipe', ...(handoff ? ['pipe'] : [])],
        }),
      readOpenCodeConfig: async () => ({ asksByPlugin: true }),
      log: () => {},
    })
  `
  for (const cut of ['agent', 'client']) {
    const dir = await mkdtemp(join(tmpdir(), 'nuphos-open-cut-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const temp = join(dir, 'tmp')
    fs.mkdirSync(temp)
    const seen = join(dir, 'seen')
    const child = spawn(process.execPath, ['--input-type=module', '-e', shim], {
      env: { ...process.env, HOME: dir, TMPDIR: temp, TEMP: temp, TMP: temp, SEEN: seen, CUT: cut },
      stdio: ['pipe', 'ignore', 'inherit'],
    })
    t.after(() => child.kill())
    const ended = new Promise((resolve) => child.once('exit', resolve))
    const send = (id, method, params) =>
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    const notes = { type: 'http', name: 'notes', url: 'http://127.0.0.1:1/mcp', headers: [] }
    send(1, 'initialize', { protocolVersion: 1 })
    send(2, 'session/new', { ...session('Be Nuphos.'), cwd: dir, mcpServers: [notes] })
    for (let i = 0; i < 500 && !fs.existsSync(seen); i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    if (cut === 'client') child.stdin.end()
    await ended
    assert.equal(await readFile(seen, 'utf8'), 'true', cut)
    assert.deepEqual(
      fs.readdirSync(temp).filter((name) => name.startsWith('nuphos-mcp-')),
      [],
      cut,
    )
  }
})

// A proxy moves the probe to node:http; a server on this computer is still reached directly.
for (const proxy of [undefined, 'http://127.0.0.1:9'])
  test(`OpenCode opens a session without an MCP server that never answers, and names it (${proxy ? 'proxy' : 'no proxy'})`, async (t) => {
    const inherited = process.env.HTTP_PROXY
    if (proxy) process.env.HTTP_PROXY = proxy
    t.after(() => {
      if (inherited === undefined) delete process.env.HTTP_PROXY
      else process.env.HTTP_PROXY = inherited
    })
    const authorizations = new Set()
    const backend = createServer((request, response) => {
      authorizations.add(request.headers.authorization)
      if (request.url === '/silent') return
      if (request.url === '/expired') return response.writeHead(401).end('{}')
      if (request.url === '/moved') return response.writeHead(307, { location: '/silent' }).end()
      // A Streamable HTTP server may answer on an event stream it keeps open.
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('event: message\ndata: {}\n\n')
    })
    await new Promise((resolve) => backend.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      backend.closeAllConnections()
      backend.close()
    })
    const at = (name, path) => ({
      type: 'http',
      name,
      url: `http://127.0.0.1:${backend.address().port}/${path}`,
      headers: [{ name: 'Authorization', value: 'Bearer token' }],
    })
    await withShim(
      'opencode',
      async ({ call }) => {
        await call('initialize', { protocolVersion: 1 })
        // An error or a redirect is an answer, and so is a refused connection: none of them is a
        // server that stays silent.
        const reply = await call('session/new', {
          ...session('Be Nuphos.'),
          mcpServers: [
            at('Magnolia', 'silent'),
            at('Linear', 'ok'),
            at('Expired', 'expired'),
            at('Moved', 'moved'),
            { type: 'http', name: 'Refused', url: 'http://127.0.0.1:9/mcp', headers: [] },
          ],
        })
        assert.deepEqual(reply.result.opens, [['Linear', 'Expired', 'Moved', 'Refused']])
        assert.deepEqual([...authorizations], ['Bearer token'])
        const first = await call('session/prompt', {
          sessionId: reply.result.sessionId,
          prompt: [{ type: 'text', text: 'hi' }],
        })
        assert.match(first.result.prompt[0].text, /- Magnolia was not added: it did not answer /u)
      },
      ECHOING_MCP_AGENT,
      undefined,
      { mcpSilentMs: 500 },
    )
  })

test('dsh resumes a session without a failed MCP server whose name it rewrote', async () => {
  await withShim(
    'dsh',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/load', {
        ...session(''),
        sessionId: 's1',
        mcpServers: ['nuphos-tools', 'Magpie (team) 記憶'].map(mcpServer),
      })
      assert.equal(reply.error, undefined)
      assert.deepEqual(reply.result.opens, [
        ['nuphos-tools', 'Magpie (team) 記憶'],
        ['nuphos-tools'],
      ])
      const first = await call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hi' }],
      })
      assert.match(
        first.result.prompt[0].text,
        /^<nuphos-instructions>\n## Custom MCP servers\n\n- Magpie \(team\) 記憶 was not added: /u,
      )
    },
    FAILING_MCP_AGENT,
  )
})

test('dsh opens the session without every MCP server that fails, one at a time', async () => {
  await withShim(
    'dsh',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/new', {
        ...session('Be Nuphos.'),
        mcpServers: ['nuphos-tools', 'Magpie', 'Heron', 'Linear'].map(mcpServer),
      })
      assert.equal(reply.error, undefined)
      assert.deepEqual(reply.result.opens, [
        ['nuphos-tools', 'Magpie', 'Heron', 'Linear'],
        ['nuphos-tools', 'Heron', 'Linear'],
        ['nuphos-tools', 'Linear'],
      ])
      const first = await call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hi' }],
      })
      const notice = (name) =>
        `- ${name} was not added: it did not connect or list its tools when the session ` +
        'opened. DeepSeek Harness opens no session while one of its MCP servers fails, so ' +
        'the server is left out.'
      assert.equal(
        first.result.prompt[0].text,
        '<nuphos-instructions>\nBe Nuphos.\n\n## Custom MCP servers\n\n' +
          `${notice('Magpie')}\n${notice('Heron')}\n</nuphos-instructions>`,
      )
    },
    FAILING_MCP_AGENT,
  )
})

test('dsh drops no more than the custom MCP servers, and passes on the error that ends it', async () => {
  await withShim(
    'dsh',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/new', {
        ...session('Be Nuphos.'),
        mcpServers: [
          mcpServer('Magpie'),
          mcpServer('Heron'),
          { ...mcpServer('nuphos-tools'), url: 'http://127.0.0.1:9/mcp' },
        ],
      })
      assert.equal(reply.error.code, -32603)
      assert.equal(
        reply.error.data.details,
        'mcp-client(nuphos-tools): initial connection or tool synchronization failed',
      )
      // One open per custom server dropped, and none without nuphos-tools.
      const again = await call('session/new', { ...session(''), mcpServers: [] })
      assert.deepEqual(again.result.opens, [
        ['Magpie', 'Heron', 'nuphos-tools'],
        ['Heron', 'nuphos-tools'],
        ['nuphos-tools'],
        [],
      ])
    },
    FAILING_MCP_AGENT,
  )
})

test('dsh keeps the Nuphos MCP servers, and passes on the error when one of them fails', async () => {
  await withShim(
    'dsh',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      for (const name of ['nuphos-tools', 'nuphos-credentials']) {
        const reply = await call('session/new', {
          ...session('Be Nuphos.'),
          mcpServers: [{ ...mcpServer(name), url: 'http://127.0.0.1:9/mcp' }, mcpServer('Linear')],
        })
        assert.equal(
          reply.error.data.details,
          `mcp-client(${name}): initial connection or tool synchronization failed`,
        )
      }
      const again = await call('session/new', { ...session(''), mcpServers: [] })
      assert.deepEqual(again.result.opens, [
        ['nuphos-tools', 'Linear'],
        ['nuphos-credentials', 'Linear'],
        [],
      ])
    },
    FAILING_MCP_AGENT,
  )
})

test('another agent gets no second open when an MCP server fails', async () => {
  await withShim(
    'grok',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/new', {
        ...session('Be Nuphos.'),
        mcpServers: ['Magpie'].map(mcpServer),
      })
      assert.equal(reply.error.code, -32603)
      const again = await call('session/new', { ...session(''), mcpServers: [] })
      assert.deepEqual(again.result.opens, [['Magpie'], []])
    },
    FAILING_MCP_AGENT,
  )
})

test('the failed MCP server is found by its DeepSeek Harness name, never among the Nuphos ones', () => {
  const failed = (name) => ({
    code: -32603,
    message: 'Internal error',
    data: { details: `mcp-client(${name}): initial connection or tool synchronization failed` },
  })
  const servers = ['nuphos-tools', 'nuphos-credentials', 'Magpie', 'Magpie (team) 記憶'].map(
    (name) => ({ name }),
  )
  assert.equal(failedMcpServer(failed('Magpie'), servers), servers[2])
  // DeepSeek Harness rewrites a name outside [A-Za-z0-9_-]{1,32} as a slug and a hash.
  const reported = `Magpie_team_${createHashHex('Magpie (team) 記憶')}`
  assert.equal(failedMcpServer(failed(reported), servers), servers[3])
  assert.equal(failedMcpServer(failed('Magpie (team) 記憶'), servers), undefined)
  assert.equal(failedMcpServer(failed('nuphos-tools'), servers), undefined)
  assert.equal(failedMcpServer(failed('nuphos-credentials'), servers), undefined)
  assert.equal(failedMcpServer(failed('Unknown'), servers), undefined)
  // As the error reads when the agent's ACP SDK passes the message on as it is.
  assert.equal(
    failedMcpServer(
      { message: 'mcp-client(Magpie): initial connection or tool synchronization failed' },
      servers,
    ),
    servers[2],
  )
  assert.equal(failedMcpServer({ code: -32603, message: 'Internal error' }, servers), undefined)
  assert.equal(failedMcpServer(undefined, servers), undefined)
})

// Like DeepSeek Harness, groups its models by provider, as ACP allows a select to.
const GROUPING_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let model = 'ds/flash'
const configOptions = () => [{ id: 'model', name: 'Model', category: 'model', type: 'select',
  currentValue: model, options: [
    { group: 'ds', name: 'DeepSeek', options: [{ value: 'ds/flash', name: 'Flash' }] },
    { group: 'go', name: 'OpenCode Go', options: [{ value: 'go/glm', name: 'GLM' }] }] }]
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/set_config_option') {
    model = m.params.value
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1',
      update: { sessionUpdate: 'config_option_update', configOptions: configOptions() } } })
    return send({ jsonrpc: '2.0', id: m.id, result: { configOptions: configOptions() } })
  }
  send({ jsonrpc: '2.0', id: m.id, result: m.method === 'session/new' ? { sessionId: 's1', configOptions: configOptions() } : {} })
})
`

test('grouped choices reach OpenAB as one list, and a stored pick among them is applied', async () => {
  await withShim(
    'dsh',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      const reply = await call('session/new', {
        ...session('Be Nuphos.'),
        _meta: { 'ai.nuphos/runtimeDefaults': { model: 'go/glm' } },
      })
      const [model] = reply.result.configOptions
      assert.deepEqual(model.options, [
        { value: 'ds/flash', name: 'Flash' },
        { value: 'go/glm', name: 'GLM' },
      ])
      assert.equal(model.currentValue, 'go/glm')

      const changed = await call('session/set_config_option', {
        sessionId: 's1',
        configId: 'model',
        value: 'ds/flash',
      })
      assert.equal(changed.result.configOptions[0].options.length, 2)
      const update = notifications.findLast(
        (n) => n.params?.update?.sessionUpdate === 'config_option_update',
      )
      assert.equal(update.params.update.configOptions[0].options.length, 2)
    },
    GROUPING_AGENT,
  )
})

// Like OpenCode, replays a loaded session's history before answering session/load.
const REPLAYING_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/load')
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1',
      update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old' } } } })
  send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`

test('history replayed while a session loads does not open a turn', async () => {
  await withShim(
    'opencode',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/load', { ...session('Be Nuphos.'), sessionId: 's1' })

      assert.ok(notifications.some((m) => m.params?.update?.content?.text === 'old'))
      assert.ok(!notifications.some((m) => m.params?.update?._meta?.['ai.nuphos/sessionState']))
    },
    REPLAYING_AGENT,
  )
})

test('antigravity refuses only its schedule tool, and keeps other hooks', async () => {
  await withShim('antigravity', async ({ call, home }) => {
    const config = join(home, '.gemini', 'config')
    const file = join(config, 'hooks.json')
    const read = () => JSON.parse(fs.readFileSync(file, 'utf8'))
    const other = { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: 'true' }] }] }
    fs.mkdirSync(config, { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ other }))

    await call('initialize', { protocolVersion: 1 })
    await call('session/new', session('Be Nuphos.'))

    const { 'nuphos-schedule': ours, ...rest } = read()
    assert.deepEqual(rest, { other })
    assert.deepEqual(Object.keys(ours), ['PreToolUse'])
    assert.equal(ours.PreToolUse.length, 1)
    assert.equal(ours.PreToolUse[0].matcher, 'schedule')
    const { stdout } = spawnSync(ours.PreToolUse[0].hooks[0].command, {
      shell: true,
      cwd: config,
      encoding: 'utf8',
    })
    const answer = JSON.parse(stdout)
    assert.equal(answer.decision, 'deny')
    assert.match(answer.reason, /Nuphos Trigger/)

    // With the hook already in place, a start still restores its answer.
    fs.rmSync(join(config, 'nuphos-schedule.json'))
    await call('session/new', session('Be Nuphos.'))
    assert.ok(fs.existsSync(join(config, 'nuphos-schedule.json')))
  })
})

test('antigravity takes the instructions on the first prompt only', async () => {
  await withShim('antigravity', async ({ call, children, home }) => {
    await call('initialize', { protocolVersion: 1 })
    const reply = await call('session/new', session('Be Nuphos.'))
    assert.deepEqual(children[1].command, [
      'agy',
      'acp',
      '--process-per-session',
      '--gemini-dir',
      join(home, '.gemini'),
    ])
    assert.equal(reply.result.seen.env.NUPHOS_AGENT_HOME, home)
    assert.equal(reply.result.seen.params._meta.rules, undefined)

    const first = await call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'hi' }],
    })
    assert.deepEqual(first.result.seen.params.prompt, [
      { type: 'text', text: '<nuphos-instructions>\nBe Nuphos.\n</nuphos-instructions>' },
      { type: 'text', text: 'hi' },
    ])
    const second = await call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'again' }],
    })
    assert.deepEqual(second.result.seen.params.prompt, [{ type: 'text', text: 'again' }])
  })
})

test('antigravity takes refreshed instructions after a load or resume', async () => {
  const prompt = (call, text) =>
    call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })
  const block = (text) => ({
    type: 'text',
    text: `<nuphos-instructions>\n${text}\n</nuphos-instructions>`,
  })

  // Same process: new with A, then load with B.
  await withShim('antigravity', async ({ call }) => {
    await call('initialize', { protocolVersion: 1 })
    await call('session/new', session('A'))
    await prompt(call, 'hi')
    await call('session/load', { ...session('B'), sessionId: 's1' })
    const next = await prompt(call, 'again')
    assert.deepEqual(next.result.seen.params.prompt, [block('B'), { type: 'text', text: 'again' }])
  })

  // Fresh process restoring an existing session.
  await withShim('antigravity', async ({ call }) => {
    await call('initialize', { protocolVersion: 1 })
    await call('session/resume', { ...session('C'), sessionId: 's1' })
    const first = await prompt(call, 'back')
    assert.deepEqual(first.result.seen.params.prompt, [block('C'), { type: 'text', text: 'back' }])
  })
})

// Reports the context size a prompt names ("used:N"), as an agent does after each turn.
const USAGE_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: [] } })
  const used = /used:(\\d+)/.exec(JSON.stringify(m.params?.prompt ?? ''))?.[1]
  if (used) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'usage_update', used: Number(used), size: 1000000 } } })
  send({ jsonrpc: '2.0', id: m.id, result: { seen: { params: m.params } } })
})
`

test('instructions lead the next prompt again after the agent compacts its context', async () => {
  const block = { type: 'text', text: '<nuphos-instructions>\nBe Nuphos.\n</nuphos-instructions>' }
  const leads = (reply) =>
    reply.result.seen.params.prompt[0].text.startsWith('<nuphos-instructions>')

  await withShim(
    'antigravity',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const prompt = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })

      assert.ok(leads(await prompt('used:50000')))
      // The context grows: nothing to repeat.
      assert.ok(!leads(await prompt('used:90000')))
      assert.ok(!leads(await prompt('used:120000')))
      // The agent summarized its history down to a fraction of it.
      assert.ok(!leads(await prompt('used:8000')))
      assert.deepEqual((await prompt('used:9000')).result.seen.params.prompt[0], block)
      assert.ok(!leads(await prompt('used:10000')))
    },
    USAGE_AGENT,
  )
})

test('a reopened session is given what that open carries, and its context size starts over', async () => {
  const leads = (reply) =>
    reply.result.seen.params.prompt[0].text.startsWith('<nuphos-instructions>')

  await withShim(
    'antigravity',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const prompt = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })

      assert.ok(leads(await prompt('used:100000')))
      // Reopened without instructions: a later drop has nothing to give again.
      await call('session/load', { ...session(''), sessionId: 's1' })
      assert.ok(!leads(await prompt('used:10000')))
      // Reopened with some: they lead once, and the size before the open does not count
      // against the first report after it.
      await call('session/load', { ...session('Be Nuphos.'), sessionId: 's1' })
      assert.ok(leads(await prompt('used:90000')))
      await call('session/load', { ...session('Be Nuphos.'), sessionId: 's1' })
      assert.ok(leads(await prompt('used:20000')))
      assert.ok(!leads(await prompt('used:25000')))
    },
    USAGE_AGENT,
  )
})

test('a session without Nuphos context keeps the first agent', async () => {
  await withShim('grok', async ({ call, children }) => {
    await call('initialize', { protocolVersion: 1 })
    await call('session/new', { cwd: '/workspace', mcpServers: [] })
    assert.equal(children.length, 1)
  })
})

// Grok: every turn ends with its own `turn_completed`; a scheduled wakeup runs a
// turn after the prompt has answered, opening with a user message of its own.
const GROK_TURNS = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const update = (sessionUpdate, extra = {}) =>
  send({ jsonrpc: '2.0', method: sessionUpdate === 'turn_completed' ? '_x.ai/session/update' : 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate, ...extra } } })
const text = { content: { type: 'text', text: 'x' } }
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/prompt') {
    update('user_message_chunk', text)
    update('agent_message_chunk', text)
    update('turn_completed', { prompt_id: m.params._meta?.promptId })
    // As Grok does: the wakeup starts before the prompt's answer is written.
    update('user_message_chunk', text)
    update('agent_message_chunk', { content: { type: 'text', text: 'hi' } })
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
    setTimeout(() => update('turn_completed', { prompt_id: 'subagent-completed-1' }), 20)
  } else if (m.id !== undefined) {
    send({ jsonrpc: '2.0', id: m.id, result: m.method === 'session/new' ? { sessionId: 's1', configOptions: [] } : {} })
  }
})
`

test('a turn grok starts on its own ends with the marker the backend reads', async () => {
  await withShim(
    'grok',
    async ({ call, notifications, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const answerId = 3
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      await new Promise((resolve) => setTimeout(resolve, 200))

      const states = (m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state
      // The prompt's turn, then the wakeup's: each opens active and closes idle
      // before its prompt settles, and the wakeup's message sits inside its own.
      const order = outputs
        .map((m) => (m.id === answerId ? 'answer' : (states(m) ?? m.params?.update?.content?.text)))
        .filter((step) => ['answer', 'active', 'idle', 'hi'].includes(step))
      assert.deepEqual(order, ['active', 'idle', 'answer', 'active', 'hi', 'idle'])
    },
    GROK_TURNS,
  )
})

// Grok queues a prompt behind a turn it started itself (a background task
// finishing), so that turn's `turn_completed` arrives while the prompt waits.
const GROK_QUEUED_PROMPT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const update = (sessionUpdate, extra = {}) =>
  send({ jsonrpc: '2.0', method: sessionUpdate === 'turn_completed' ? '_x.ai/session/update' : 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate, ...extra } } })
let prompt
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/prompt') {
    prompt = m
    update('turn_completed', { prompt_id: 'task-completed-1' })
    send({ jsonrpc: '2.0', id: 'ask', method: 'session/request_permission', params: {
      sessionId: 's1', toolCall: { toolCallId: 't1' }, options: [] } })
  } else if (m.id === 'ask') {
    update('turn_completed', { prompt_id: prompt.params._meta?.promptId })
    send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } })
  } else if (m.id !== undefined) {
    send({ jsonrpc: '2.0', id: m.id, result: m.method === 'session/new' ? { sessionId: 's1', configOptions: [] } : {} })
  }
})
`

test('another grok turn ending does not hold back the prompt that is waiting', async () => {
  await withShim(
    'grok',
    async ({ call, input, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const answer = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hi' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 500))

      const ask = outputs.find((m) => m.method === 'session/request_permission')
      assert.ok(ask, 'the permission request never reached the client')
      input.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: ask.id, result: { outcome: { outcome: 'cancelled' } } })}\n`,
      )
      assert.equal((await answer).result.stopReason, 'end_turn')
    },
    GROK_QUEUED_PROMPT,
  )
})

// Prompt A, then B at once, then C: B is answered while A's hold is still open.
const GROK_THREE_PROMPTS = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const update = (sessionUpdate, extra = {}) =>
  send({ jsonrpc: '2.0', method: sessionUpdate === 'turn_completed' ? '_x.ai/session/update' : 'session/update',
    params: { sessionId: 's1', update: { sessionUpdate, ...extra } } })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/prompt') {
    const text = m.params.prompt.at(-1).text
    if (text === 'C')
      return setTimeout(() => send({ jsonrpc: '2.0', id: 'ask', method: 'session/request_permission', params: {
        sessionId: 's1', toolCall: { toolCallId: 't1' }, options: [] } }), 300)
    update('agent_message_chunk', { content: { type: 'text', text } })
    // B takes long enough for its answer to settle well after A's.
    setTimeout(() => {
      update('turn_completed', { prompt_id: m.params._meta?.promptId })
      send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
    }, text === 'B' ? 200 : 0)
  } else if (m.id !== undefined) {
    send({ jsonrpc: '2.0', id: m.id, result: m.method === 'session/new' ? { sessionId: 's1', configOptions: [] } : {} })
  }
})
`

test('a hold left by one grok prompt does not catch the ones after it', async () => {
  await withShim(
    'grok',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })
      await prompt('A')
      const second = await prompt('B')
      const at = outputs.indexOf(second)
      assert.ok(
        outputs.slice(0, at).some((m) => m.params?.update?.content?.text === 'B'),
        "B's text arrived after its answer",
      )
      prompt('C')
      await new Promise((resolve) => setTimeout(resolve, 1000))
      assert.ok(
        outputs.some((m) => m.method === 'session/request_permission'),
        'the permission request never reached the client',
      )
    },
    GROK_THREE_PROMPTS,
    undefined,
    { settleMs: 400 },
  )
})

// Like Google's ACP server, answers a prompt only after a delay, and reports
// whether another prompt reached it in the meantime.
const SLOW_AGENT = `
let busy = false
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
  if (m.method !== 'session/prompt')
    return reply(m.method === 'session/new' ? { sessionId: 's1', configOptions: [] } : {})
  const overlapped = busy
  busy = true
  setTimeout(() => { busy = false; reply({ stopReason: 'end_turn', overlapped, text: m.params.prompt.at(-1).text }) }, 50)
})
`

test('antigravity takes one prompt at a time per session', async () => {
  await withShim(
    'antigravity',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })
      const [first, second] = await Promise.all([prompt('one'), prompt('two')])
      assert.deepEqual(
        [first.result, second.result].map(({ overlapped, text }) => ({ overlapped, text })),
        [
          { overlapped: false, text: 'one' },
          { overlapped: false, text: 'two' },
        ],
      )
    },
    SLOW_AGENT,
  )
})

// Writes the transcript `agy` keeps, then never answers the prompt until it is cancelled.
const EMPTY_REPLIES_AGENT = `
const fs = require('node:fs')
const { join } = require('node:path')
const logs = join(process.env.NUPHOS_AGENT_HOME, '.gemini', 'antigravity-cli', 'brain', 's1', '.system_generated', 'logs')
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
let open
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/cancel') return reply(open, { stopReason: 'cancelled' })
  if (m.method !== 'session/prompt') return reply(m.id, { sessionId: 's1', configOptions: [] })
  open = m.id
  fs.mkdirSync(logs, { recursive: true })
  const steps = JSON.parse(m.params.prompt.at(-1).text)
  fs.appendFileSync(join(logs, 'transcript.jsonl'), steps.map((step) => JSON.stringify(step) + '\\n').join(''))
  if (steps.at(-1).content) reply(m.id, { stopReason: 'end_turn' })
  else setTimeout(() => reply(m.id, { stopReason: 'end_turn' }), 600)
})
`

test('antigravity ends a turn whose model only sends empty replies', async () => {
  await withShim(
    'antigravity',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = (...steps) =>
        call('session/prompt', {
          sessionId: 's1',
          prompt: [
            { type: 'text', text: JSON.stringify([{ type: 'USER_INPUT' }, ...steps.flat()]) },
          ],
        })
      const empty = (count) =>
        Array.from({ length: count }, () => [
          { type: 'PLANNER_RESPONSE', thinking: 'Considering the request.' },
          {
            type: 'ERROR_MESSAGE',
            error:
              'model output error: model output must contain either output text or tool calls, these cannot both be empty, please try again',
          },
        ]).flat()

      assert.deepEqual((await prompt(empty(5))).error, {
        code: -32603,
        message:
          'Internal error: The model sent 5 empty replies in a row. Try again, or switch to another model.',
      })
      // The last turn's empty replies, fewer of them, and ones it got past do not end a turn.
      const calls = { type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command' }] }
      for (const steps of [[], empty(4), [...empty(5), calls], [...empty(4), calls, ...empty(4)]])
        assert.equal((await prompt(steps)).result?.stopReason, 'end_turn')
    },
    EMPTY_REPLIES_AGENT,
  )
})

test('antigravity signals idle before answering a prompt', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const answerId = 3
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })

      const states = (m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state
      const order = outputs
        .map((m) => (m.id === answerId ? 'answer' : states(m)))
        .filter((step) => ['answer', 'active', 'idle'].includes(step))
      // Idle precedes the prompt response so OpenAB clears request_pending with
      // provider state already idle instead of leaving a post-response active window.
      assert.deepEqual(order, ['active', 'idle', 'answer'])
    },
    SLOW_AGENT,
  )
})

test('antigravity reads its own lazy tool schemas without asking, and nothing else', async () => {
  // Asks before each read on a prompt, then says which ones the shim answered itself.
  const SCHEMA_READS_AGENT = `
const fs = require('node:fs')
const { join } = require('node:path')
const home = process.env.NUPHOS_AGENT_HOME
const mcp = join(home, '.gemini', 'antigravity-cli', 'mcp')
const repo = join(home, 'repo', 'antigravity-cli', 'mcp', 'a')
fs.mkdirSync(join(mcp, 'nuphos-tools'), { recursive: true })
fs.mkdirSync(repo, { recursive: true })
for (const file of [join(mcp, 'nuphos-tools', 'todos.json'), join(mcp, 'todos.json'), join(repo, 'b.json'), join(home, 'secret.json')])
  fs.writeFileSync(file, '{}')
fs.rmSync(join(mcp, 'nuphos-tools', 'linked.json'), { force: true })
fs.symlinkSync(join(home, 'secret.json'), join(mcp, 'nuphos-tools', 'linked.json'))
const reads = {
  schema: ['read', join(mcp, 'nuphos-tools', 'todos.json')],
  edit: ['edit', join(mcp, 'nuphos-tools', 'todos.json')],
  symlink: ['read', join(mcp, 'nuphos-tools', 'linked.json')],
  repo: ['read', join(repo, 'b.json')],
  dot: ['read', mcp + '/./todos.json'],
  parent: ['read', mcp + '/nuphos-tools/../../../../secret.json'],
  relative: ['read', 'nuphos-tools/todos.json'],
}
const answered = {}
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === undefined) return void (answered[m.id] = m.result.outcome.optionId)
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } })
  if (m.method !== 'session/prompt') return send({ jsonrpc: '2.0', id: m.id, result: {} })
  for (const [id, [kind, Path]] of Object.entries(reads))
    send({ jsonrpc: '2.0', id, method: 'session/request_permission', params: {
      sessionId: 's1',
      toolCall: { toolCallId: id, kind, title: 'File ' + Path, rawInput: { Path } },
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'reject', kind: 'reject_once', name: 'Reject' }],
    } })
  setTimeout(() => {
    fs.writeFileSync(join(home, 'answered.json'), JSON.stringify(answered))
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
  }, 300)
})
`
  await withShim(
    'antigravity',
    async ({ call, home, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })

      const answered = JSON.parse(fs.readFileSync(join(home, 'answered.json'), 'utf8'))
      assert.deepEqual(answered, { schema: 'allow' })
      const asked = outputs.filter((m) => m.method === 'session/request_permission')
      assert.deepEqual(
        asked.map((m) => m.id),
        ['edit', 'symlink', 'repo', 'dot', 'parent', 'relative'],
      )
    },
    SCHEMA_READS_AGENT,
  )
})

test('antigravity ignores out-of-prompt turn openers instead of wedging active', async () => {
  const STRAY_UPDATE_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new')
    return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: [] } })
  if (m.method === 'session/prompt') {
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 's1',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } },
        },
      })
    }, 20)
    return
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      await new Promise((resolve) => setTimeout(resolve, 100))

      const states = (m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state
      const transitions = outputs.map(states).filter(Boolean)
      // A late update after the turn must not re-enter an uncloseable active state
      // on providers that do not emit turn_completed.
      assert.deepEqual(transitions, ['active', 'idle'])
      assert.ok(outputs.some((m) => m.params?.update?.content?.text === 'late'))
    },
    STRAY_UPDATE_AGENT,
  )
})

// Antigravity native ACP steering: an overlapping session/prompt supersedes the
// in-flight prompt immediately and takes over finishing the turn.
const STEERABLE_AGY_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let active = null
let timer = null
const seen = []
const finish = () => {
  if (!active) return
  const current = active
  active = null
  timer = null
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: seen.join(' -> ') },
      },
    },
  })
  send({
    jsonrpc: '2.0',
    id: current.id,
    result: {
      stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
    },
  })
}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new')
    return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: [] } })
  if (m.method === 'session/prompt') {
    const text = m.params.prompt.map((b) => b.text).join('')
    if (text === 'REJECT_STEER')
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'steer rejected' } })
    seen.push(text)
    if (active) {
      const prev = active
      clearTimeout(timer)
      send({
        jsonrpc: '2.0',
        id: prev.id,
        result: {
          stopReason: 'end_turn',
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        },
      })
    }
    active = { id: m.id, text }
    timer = setTimeout(finish, 80)
    return
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`

test('antigravity advertises steering support and injects _session/steering via overlapping prompt', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      const init = await call('initialize', { protocolVersion: 1 })
      assert.equal(init.result?._meta?.steering?.supported, true)

      await call('session/new', session(''))
      const promptId = 3
      let promptSettled = false
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'first' }],
      }).then((reply) => {
        promptSettled = true
        return reply
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const steer = await call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'redirect' }],
        _meta: { steering: { idleBehavior: 'promptRequired' } },
      })
      assert.deepEqual(steer.result, { outcome: 'injected' })
      // The superseded prompt response must NOT settle OpenAB's original prompt yet.
      assert.equal(promptSettled, false)

      const reply = await prompt
      assert.equal(reply.id, promptId)
      assert.equal(reply.result?.stopReason, 'end_turn')
      assert.deepEqual(reply.result?.usage, {
        inputTokens: 110,
        outputTokens: 25,
        totalTokens: 135,
      })

      const chunks = outputs
        .filter((m) => m.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map((m) => m.params.update.content.text)
      assert.deepEqual(chunks, ['first -> redirect'])

      const states = (m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state
      const order = outputs
        .map((m) => (m.id === promptId ? 'answer' : states(m)))
        .filter((step) => ['answer', 'active', 'idle'].includes(step))
      assert.deepEqual(order, ['active', 'idle', 'answer'])
    },
    STEERABLE_AGY_AGENT,
  )
})

test('antigravity supports back-to-back steers in the same turn', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'initial' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const steer1 = await call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'steer-1' }],
      })
      assert.deepEqual(steer1.result, { outcome: 'injected' })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const steer2 = await call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'steer-2' }],
      })
      assert.deepEqual(steer2.result, { outcome: 'injected' })

      const reply = await prompt
      assert.equal(reply.result?.stopReason, 'end_turn')
      assert.deepEqual(reply.result?.usage, {
        inputTokens: 210,
        outputTokens: 45,
        totalTokens: 255,
      })
      const chunks = outputs
        .filter((m) => m.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map((m) => m.params.update.content.text)
      assert.deepEqual(chunks, ['initial -> steer-1 -> steer-2'])
    },
    STEERABLE_AGY_AGENT,
  )
})

test('antigravity returns promptRequired when steering an idle session and validates params', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))

      const idle = await call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'too late' }],
      })
      assert.deepEqual(idle.result, { outcome: 'promptRequired', reason: 'noRunningTurn' })

      const invalid = await call('_session/steering', { sessionId: 's1', prompt: [] })
      assert.equal(invalid.error?.code, -32602)

      // Neither call should have started a turn on the agent.
      const states = outputs
        .map((m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state)
        .filter(Boolean)
      assert.deepEqual(states, [])
    },
    STEERABLE_AGY_AGENT,
  )
})

test('antigravity restores the running turn when the agent rejects a steer prompt', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'keep-going' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const rejected = await call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'REJECT_STEER' }],
      })
      assert.equal(rejected.error?.code, -32000)
      assert.equal(rejected.error?.message, 'steer rejected')

      const reply = await prompt
      assert.equal(reply.result?.stopReason, 'end_turn')
      const chunks = outputs
        .filter((m) => m.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map((m) => m.params.update.content.text)
      assert.deepEqual(chunks, ['keep-going'])
    },
    STEERABLE_AGY_AGENT,
  )
})

test('antigravity serializes concurrent rejected steers without failing the running turn', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const promptId = 3
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'initial' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const [steer1, steer2] = await Promise.all([
        call('_session/steering', {
          sessionId: 's1',
          prompt: [{ type: 'text', text: 'REJECT_STEER' }],
        }),
        call('_session/steering', {
          sessionId: 's1',
          prompt: [{ type: 'text', text: 'REJECT_STEER' }],
        }),
      ])
      assert.equal(steer1.error?.code, -32000)
      assert.equal(steer2.error?.code, -32000)

      const reply = await prompt
      assert.equal(reply.id, promptId)
      assert.equal(reply.result?.stopReason, 'end_turn')
      const chunks = outputs
        .filter((m) => m.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map((m) => m.params.update.content.text)
      assert.deepEqual(chunks, ['initial'])

      const states = (m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state
      const order = outputs
        .map((m) => (m.id === promptId ? 'answer' : states(m)))
        .filter((step) => ['answer', 'active', 'idle'].includes(step))
      assert.deepEqual(order, ['active', 'idle', 'answer'])
    },
    STEERABLE_AGY_AGENT,
  )
})

test('antigravity handles mixed concurrent steers when one is accepted and one is rejected', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'initial' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const [steer1, steer2] = await Promise.all([
        call('_session/steering', {
          sessionId: 's1',
          prompt: [{ type: 'text', text: 'steer-1' }],
        }),
        call('_session/steering', {
          sessionId: 's1',
          prompt: [{ type: 'text', text: 'REJECT_STEER' }],
        }),
      ])
      assert.deepEqual(steer1.result, { outcome: 'injected' })
      assert.equal(steer2.error?.code, -32000)

      const reply = await prompt
      assert.equal(reply.result?.stopReason, 'end_turn')
      assert.deepEqual(reply.result?.usage, {
        inputTokens: 110,
        outputTokens: 25,
        totalTokens: 135,
      })
      const chunks = outputs
        .filter((m) => m.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map((m) => m.params.update.content.text)
      assert.deepEqual(chunks, ['initial -> steer-1'])
    },
    STEERABLE_AGY_AGENT,
  )
})

test('antigravity fails the client prompt id if the agent dies after steering', async () => {
  const KILLABLE_STEER_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let active = null
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new')
    return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: [] } })
  if (m.method === 'session/prompt') {
    if (active) {
      send({ jsonrpc: '2.0', id: active.id, result: { stopReason: 'end_turn' } })
      setTimeout(() => process.kill(process.pid, 'SIGKILL'), 20)
    }
    active = { id: m.id }
    return
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`
  await withShim(
    'antigravity',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const promptId = 3
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'initial' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const steer = await call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'redirect' }],
      })
      assert.deepEqual(steer.result, { outcome: 'injected' })

      const reply = await prompt
      assert.equal(reply.id, promptId)
      assert.match(
        reply.error?.message ?? '',
        /Antigravity stopped unexpectedly \(process terminated by signal SIGKILL\)/,
      )
    },
    KILLABLE_STEER_AGENT,
  )
})

test('antigravity handles session/cancel after steering without leaking superseded replies', async () => {
  const LATE_HANDOFF_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const prompts = []
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/cancel') {
    if (m.id !== undefined) send({ jsonrpc: '2.0', id: m.id, result: {} })
    const latest = prompts.pop()
    const earlier = prompts.pop()
    if (latest) send({ jsonrpc: '2.0', id: latest.id, result: { stopReason: 'cancelled' } })
    if (earlier)
      setTimeout(
        () => send({ jsonrpc: '2.0', id: earlier.id, result: { stopReason: 'cancelled' } }),
        20,
      )
    return
  }
  if (m.id === undefined) return
  if (m.method === 'session/new')
    return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: [] } })
  if (m.method === 'session/prompt') {
    prompts.push(m)
    return
  }
  send({ jsonrpc: '2.0', id: m.id, result: {} })
})
`
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const promptId = 3
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'initial' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      const steer = call('_session/steering', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'redirect' }],
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      await call('session/cancel', { sessionId: 's1' })

      const [steerReply, promptReply] = await Promise.all([steer, prompt])
      assert.deepEqual(steerReply.result, { outcome: 'injected' })
      assert.equal(promptReply.id, promptId)
      assert.equal(promptReply.result?.stopReason, 'cancelled')
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.equal(
        outputs.filter((m) => m.id === promptId).length,
        1,
        'late superseded response must not emit a duplicate answer for the client prompt id',
      )
    },
    LATE_HANDOFF_AGENT,
  )
})

// Grok: a command sent to the background finishes its tool at once and reports
// the command's end later with its own task updates.
const GROK_BACKGROUND = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const update = (method, sessionUpdate, extra = {}) =>
  send({ jsonrpc: '2.0', method, params: { sessionId: 's1', update: { sessionUpdate, ...extra } } })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/prompt') {
    update('session/update', 'tool_call', { toolCallId: 'call-1', title: 'run_terminal_command' })
    update('_x.ai/session/update', 'task_backgrounded', { tool_call_id: 'call-1', task_id: 't1', command: 'sleep 1' })
    update('session/update', 'tool_call_update', { toolCallId: 'call-1', status: 'completed' })
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
    setTimeout(() => {
      update('_x.ai/session/update', 'task_completed', { task_snapshot: { task_id: 't1', exit_code: 0, output: 'done\\n' } })
      // Its wakeup opens straight with text, no reminder first.
      update('session/update', 'agent_message_chunk', { content: { type: 'text', text: 'done' } })
      update('_x.ai/session_notification', 'turn_completed', { prompt_id: 'task-completed-t1' })
    }, 20)
  } else if (m.id !== undefined) {
    send({ jsonrpc: '2.0', id: m.id, result: m.method === 'session/new' ? { sessionId: 's1', configOptions: [] } : {} })
  }
})
`

test('a grok background command stays a running terminal until it ends', async () => {
  await withShim(
    'grok',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'run it' }] })
      await new Promise((resolve) => setTimeout(resolve, 100))

      const tool = outputs
        .map((m) => m.params?.update)
        .filter((u) => u?.sessionUpdate === 'tool_call_update' && u.toolCallId === 'call-1')
      assert.deepEqual(
        tool.map((u) => u.status),
        ['in_progress', 'in_progress', 'completed'],
      )
      assert.deepEqual(tool[0]._meta.terminal_info, { terminalId: 't1', command: 'sleep 1' })
      const states = (m) => m.params?.update?._meta?.['ai.nuphos/sessionState']?.state
      // The command's end is a background update; the wakeup that reports it is a turn.
      const order = outputs
        .map(
          (m) =>
            states(m) ??
            (m.params?.update?._meta?.terminal_exit ? 'exit' : m.params?.update?.content?.text),
        )
        .filter((step) => ['active', 'idle', 'exit', 'done'].includes(step))
      assert.deepEqual(order, ['active', 'idle', 'exit', 'active', 'done', 'idle'])
      assert.deepEqual(tool[2]._meta, {
        terminal_info: { terminalId: 't1' },
        terminal_output: 'done\n',
        terminal_exit: { exitCode: 0, signal: null },
      })
    },
    GROK_BACKGROUND,
  )
})

// Runs one tool to the end, starts a second and then says nothing more.
const QUIET_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method !== 'session/prompt') return send({ id: m.id, result: { sessionId: 's1' } })
  update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', kind: 'read', status: 'pending', title: 'secret.txt' })
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' })
  update({ sessionUpdate: 'tool_call', toolCallId: 'call-2', kind: 'execute', status: 'in_progress', title: 'sleep' })
})
`

test('a turn the agent goes quiet in is described once, by structure only', async () => {
  const logged = []
  await withShim(
    'antigravity',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      void call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      await new Promise((resolve) => setTimeout(resolve, 300))
    },
    QUIET_AGENT,
    undefined,
    {
      log: (line) => logged.push(line),
      stallLogMs: 100,
      stallCheckMs: 20,
      listProcesses: () => '',
    },
  )

  assert.equal(logged.length, 2)
  assert.match(logged[0], /^tool_call call-1 kind=read completed after \d+ms$/)
  const quiet = JSON.parse(logged[1].replace(/^turn quiet: /, ''))
  assert.ok(quiet.quietMs >= 100)
  assert.deepEqual(
    quiet.openToolCalls.map(({ id, kind }) => ({ id, kind })),
    [{ id: 'call-2', kind: 'execute' }],
  )
  assert.deepEqual(
    quiet.lastFrames
      .slice(-4)
      .map(({ from, method, kind, toolCallId, status }) => [
        from,
        method,
        kind,
        toolCallId,
        status,
      ]),
    [
      ['client', 'session/prompt', undefined, undefined, undefined],
      ['agent', 'session/update', 'tool_call', 'call-1', 'pending'],
      ['agent', 'session/update', 'tool_call_update', 'call-1', 'completed'],
      ['agent', 'session/update', 'tool_call', 'call-2', 'in_progress'],
    ],
  )
  assert.deepEqual(quiet.processes, [])
  assert.doesNotMatch(logged.join('\n'), /secret|sleep|hi"/)
})

test('the process tree names the agent and its descendants only', () => {
  const ps = [
    '  10     1    01:00 /usr/bin/node',
    '  20    10    00:30 /opt/agy/agy',
    '  30    20    00:29 bash',
    '  40     1    02:00 other',
  ].join('\n')

  assert.deepEqual(
    processTree(20, () => ps),
    [
      { pid: 20, ppid: 10, age: '00:30', name: 'agy' },
      { pid: 30, ppid: 20, age: '00:29', name: 'bash' },
    ],
  )
  assert.equal(
    processTree(20, () => {
      throw new Error('no ps')
    }),
    undefined,
  )
})

test('a stop also ends the antigravity prompts waiting their turn', async () => {
  await withShim(
    'antigravity',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })
      const first = prompt('one')
      const second = prompt('two')
      await call('session/cancel', { sessionId: 's1' })

      assert.deepEqual((await second).result, { stopReason: 'cancelled' })
      assert.equal((await first).result.text, 'one')
      await new Promise((resolve) => setTimeout(resolve, 100))
      // The waiting prompt never reached the agent.
      assert.equal(
        outputs.some((m) => m.result?.text === 'two'),
        false,
      )
    },
    SLOW_AGENT,
  )
})

// Restores model a, offers a-d. Setting c fails, and setting d is answered with a still set.
const RESTORING_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
let model = 'a'
const config = () => ({ configOptions: [{ id: 'model', currentValue: model,
  options: ['a', 'b', 'c', 'd'].map((value) => ({ value, name: value })) }] })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const reply = (body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...body }) + '\\n')
  if (m.method === 'session/load') { model = 'a'; return reply({ result: config() }) }
  if (m.method === 'session/set_config_option') {
    if (m.params.value === 'c') return reply({ error: { code: -32000, message: 'set_config_option rejected' } })
    if (m.params.value !== 'd') model = m.params.value
    return reply({ result: config() })
  }
  reply({ result: {} })
})
`

test('a reopened session takes the stored settings; a value not offered, not taken or rejected is left as restored', async () => {
  await withShim(
    'grok',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
      const load = (model) =>
        call('session/load', {
          sessionId: 's1',
          cwd: '/workspace',
          mcpServers: [],
          _meta: { 'ai.nuphos/runtimeDefaults': { model } },
        })

      assert.equal((await load('b')).result.configOptions[0].currentValue, 'b')
      // A model no longer offered stays the choice: the shim refuses prompts until another one.
      assert.equal((await load('retired')).result.configOptions[0].currentValue, 'retired')
      assert.equal((await load('c')).result.configOptions[0].currentValue, 'a')
      assert.equal((await load('d')).result.configOptions[0].currentValue, 'a')
    },
    RESTORING_AGENT,
  )
})

test('Antigravity forwards advertised capabilities, errors and process exit', async () => {
  await withShim(
    'antigravity',
    async ({ call, children, exits }) => {
      const init = await call('initialize', { protocolVersion: 1 })
      assert.equal(init.result.agentCapabilities.sessionCapabilities.resume !== undefined, true)
      assert.equal(init.result.agentCapabilities.promptCapabilities.audio, false)
      const failed = await call('session/new', { cwd: '/workspace', mcpServers: [] })
      assert.deepEqual(failed.error, { code: -32000, message: 'Authentication required' })
      const done = new Promise((resolve) => children[0].child.once('exit', resolve))
      children[0].child.kill('SIGTERM')
      await done
      assert.deepEqual(exits, [1])
    },
    `require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line)
  const response = m.method === 'initialize'
   ? { result: { agentCapabilities: { sessionCapabilities: { resume: {}, close: {} }, promptCapabilities: { image: true, audio: false } } } }
   : { error: { code: -32000, message: 'Authentication required' } }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...response }) + '\\n')
 })`,
  )
})

test('an agent killed mid-turn fails the turn with why it died (#4345)', async () => {
  const stderr = mock.method(process.stderr, 'write', () => true)

  try {
    await withShim(
      'opencode',
      async ({ call, exits }) => {
        await call('initialize', { protocolVersion: 1 })
        await call('session/new', session('Be Nuphos.'))
        const reply = await call('session/prompt', {
          sessionId: 's1',
          prompt: [{ type: 'text', text: 'hi' }],
        })
        const reason =
          'OpenCode stopped unexpectedly (process terminated by signal SIGKILL). Send a message to continue.'

        assert.deepEqual(reply.error, { code: -32603, message: `Internal error: ${reason}` })
        assert.deepEqual(exits, [1])
        assert.ok(
          stderr.mock.calls.some(
            ({ arguments: [line] }) => line === `nuphos-process-death: ${reason}\n`,
          ),
        )
      },
      FAKE_AGENT.replace(
        'if (m.id === undefined) return',
        "if (m.id === undefined) return\n  if (m.method === 'session/prompt') process.kill(process.pid, 'SIGKILL')",
      ),
    )
  } finally {
    stderr.mock.restore()
  }
})

test('pi runs through the pi-acp adapter and gets the session MCP servers as its mcp.json', async () => {
  await withShim('pi', async ({ call, children, home }) => {
    await call('initialize', { protocolVersion: 1 })
    const servers = [{ name: 'nuphos', command: 'node', args: ['bridge.mjs'], env: [] }]
    await call('session/new', { ...session('Be Nuphos.'), mcpServers: servers })
    const [executable, adapter] = children.at(-1).command
    assert.equal(executable, process.execPath)
    assert.match(adapter, /node_modules[\\/]pi-acp[\\/]dist[\\/]index\.js$/u)
    const { readdir, readFile } = await import('node:fs/promises')
    const sessions = join(home, '.nuphos', 'session-homes')
    const [sessionHome] = await readdir(sessions)
    const mcp = JSON.parse(
      await readFile(join(sessions, sessionHome, '.pi', 'agent', 'mcp.json'), 'utf8'),
    )
    assert.deepEqual(Object.keys(mcp.mcpServers), ['nuphos'])
  })
})

// pi-acp as it answers a provider's refusal: Pi records the error in its session file
// (here a prompt over the model's context, then the context_edit Pi adds), and pi-acp
// ends the turn as if Pi had replied.
const PI_REFUSED = `
const fs = require('node:fs')
const path = require('node:path')
const rl = require('node:readline').createInterface({ input: process.stdin })
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new') return reply(m.id, { sessionId: 's1', configOptions: [] })
  if (m.method !== 'session/prompt') return reply(m.id, {})
  const text = m.params.prompt.at(-1).text
  const folder = path.join(process.env.PI_CODING_AGENT_DIR, 'sessions', '--workspace--')
  fs.mkdirSync(folder, { recursive: true })
  const entry = (e) => JSON.stringify(e) + '\\n'
  fs.writeFileSync(path.join(folder, '2026-11-18T00-00-00-000Z_s1.jsonl'),
    text === 'too long'
      ? entry({ type: 'message', message: { role: 'assistant', stopReason: 'error', errorMessage: '400: request (46055 tokens) exceeds the available context size (8192 tokens)' } }) +
        entry({ type: 'context_edit', targetId: 'm1', replacement: [] })
      : entry({ type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [] } }))
  reply(m.id, { stopReason: 'end_turn' })
})
`

test("a provider's refusal fails Pi's turn with the provider's words", async () => {
  await withShim(
    'pi',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1, clientCapabilities: {} })
      await call('session/new', session('Be Nuphos.'))
      const prompt = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })

      const refused = await prompt('too long')
      assert.equal(refused.result, undefined)
      assert.deepEqual(refused.error, {
        code: -32603,
        message:
          'Internal error: The model provider refused the request: 400: request (46055 tokens) exceeds the available context size (8192 tokens)',
      })
      // The failure is the turn's answer, never a reply the agent seems to have written.
      assert.equal(
        notifications.some((n) => n.params?.update?.sessionUpdate === 'agent_message_chunk'),
        false,
      )
      assert.deepEqual((await prompt('hi')).result, { stopReason: 'end_turn' })
    },
    PI_REFUSED,
  )
})

// OpenCode 1.19 stand-in: a prompt never answers on its own, as when OpenCode retries a
// provider error inside the turn; a cancel ends it.
const STALLED_OPENCODE = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const open = new Map()
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/cancel') {
    for (const id of open.values()) reply(id, { stopReason: 'end_turn' })
    return open.clear()
  }
  if (m.id === undefined) return
  if (m.method === 'session/prompt') return void open.set(m.params.sessionId, m.id)
  reply(m.id, m.method === 'session/new' ? { sessionId: 'ses_1', configOptions: [] } : {})
})
`

const LIMIT =
  'Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go'

test('an opencode turn its provider refuses fails with OpenCode’s own error instead of hanging (#3630, #3705)', async () => {
  let refusal
  await withShim(
    'opencode',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const answered = call('session/prompt', {
        sessionId: 'ses_1',
        prompt: [{ type: 'text', text: 'hi' }],
      })
      const early = await Promise.race([answered, new Promise((r) => setTimeout(r, 300, 'open'))])
      assert.equal(early, 'open', 'a retrying turn stays open until OpenCode reports why')
      refusal = LIMIT
      const reply = await Promise.race([answered, new Promise((r) => setTimeout(r, 5000, 'hung'))])

      assert.notEqual(reply, 'hung', 'the turn ends once OpenCode reports the refusal')
      // A failed turn, as Pi's: every client shows why, a Bot's chat included (#3705).
      assert.equal(reply.result, undefined)
      assert.equal(reply.error.code, -32603)
      assert.match(
        reply.error.message,
        /^Internal error: The model provider refused the request: Free usage limit reached\./u,
      )
      // Never a reply the agent seems to have written.
      assert.equal(
        notifications.filter((n) => n.params?.update?.sessionUpdate === 'agent_message_chunk')
          .length,
        0,
      )
    },
    STALLED_OPENCODE,
    async (_endpoint, id) => (id === 'ses_1' ? refusal : undefined),
  )
})

// OpenCode as its history sees it: a prompt is stored before the model is asked, and a refused
// one stays, with the empty reply the cancel closed, until it is deleted over HTTP.
const REFUSING_OPENCODE = `
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let history = []
let open
let n = 0
const add = (role, parts) => history.push({ info: { id: 'msg_' + ++n, role, time: { created: Date.now() } }, parts })
require('node:http').createServer((request, response) => {
  const id = request.url.split('?')[0].split('/message/')[1]
  if (request.method === 'DELETE') history = history.filter(({ info }) => info.id !== id)
  response.end(JSON.stringify(request.method === 'DELETE' ? true : history))
}).listen(Number(process.env.FAKE_STATUS_PORT), '127.0.0.1')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/cancel') {
    say({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses_1', update: { sessionUpdate: 'usage_update', used: 0, size: 1000 } } })
    return say({ jsonrpc: '2.0', id: open, result: { stopReason: 'cancelled' } })
  }
  if (m.id === undefined) return
  if (m.method === 'session/new') return say({ jsonrpc: '2.0', id: m.id, result: { sessionId: 'ses_1', configOptions: [] } })
  if (m.method !== 'session/prompt') return say({ jsonrpc: '2.0', id: m.id, result: {} })
  const text = m.params.prompt.map((part) => part.text).join(' ')
  add('user', [{ type: 'text', text }])
  if (text.includes('history')) return say({ jsonrpc: '2.0', id: m.id, result: { history } })
  const used = text.includes('answer') ? 800 : text.includes('compact') ? 100 : undefined
  if (used) {
    add('assistant', [{ type: 'text', text: 'ok' }])
    say({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses_1', update: { sessionUpdate: 'usage_update', used, size: 1000 } } })
    // Not in the millisecond the next prompt is sent in.
    return void setTimeout(() => say({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }), 5)
  }
  add('assistant', text.includes('use a tool') ? [{ type: 'tool' }] : [{ type: 'step-start' }])
  const status = Number(/fail (\\d+)/.exec(text)?.[1])
  if (status) {
    history.at(-1).info.error = { name: 'APIError', data: { statusCode: status } }
    // Not in the millisecond the next prompt is sent in.
    return void setTimeout(() => say({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'Internal error: refused', data: { errorName: 'APIError' } } }), 5)
  }
  open = m.id
})
`
const refusedThenRead = async (prompts) => {
  let history
  await withShim(
    'opencode',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const say = (blocks) =>
        call('session/prompt', {
          sessionId: 'ses_1',
          prompt: [blocks].flat().map((text) => ({ type: 'text', text })),
        })
      for (const text of prompts) {
        const reply = await say(text)
        if (/answer|compact/u.test(text)) assert.equal(reply.result.stopReason, 'end_turn')
        else assert.match(reply.error.message, /refused/u)
      }
      history = (await say('history')).result.history
    },
    REFUSING_OPENCODE,
    async () => LIMIT,
  )
  return history.filter(({ info }) => info.role === 'user').map(({ parts }) => parts[0].text)
}

test('a prompt the provider keeps refusing leaves no copies in OpenCode’s history', async () => {
  const sent = await refusedThenRead(['check', 'check', 'check'])

  assert.equal(sent.length, 1, 'only the prompt that was not refused')
  assert.match(sent[0], /Be Nuphos\.[\s\S]*history$/u, 'the instructions lead it again')
})

test('a compaction right after a refused opencode turn still brings the instructions back', async () => {
  const sent = await refusedThenRead(['answer', 'check', 'compact'])

  assert.equal(sent.length, 3)
  assert.doesNotMatch(sent[1], /Be Nuphos/u, 'the refused turn itself is no compaction')
  assert.match(sent[2], /Be Nuphos\.[\s\S]*history$/u)
})

test('a refused opencode turn that ran a tool keeps its history', async () => {
  const sent = await refusedThenRead(['use a tool'])

  assert.equal(sent.length, 2)
  assert.match(sent[0], /use a tool$/u)
})

test('a prompt sent again after a 402 or 429 leaves one copy in OpenCode’s history', async () => {
  for (const prompt of ['fail 402', 'fail 429']) {
    const sent = await refusedThenRead([prompt, prompt, prompt])

    assert.equal(sent.length, 2, 'the last try and the prompt that was not refused')
    assert.match(
      sent[0],
      new RegExp(`Be Nuphos\\.[\\s\\S]*${prompt}$`, 'u'),
      'it has the instructions',
    )
  }
})

test('a refused prompt stays in OpenCode’s history when a different one follows', async () => {
  for (const prompt of ['fail 402', 'fail 429']) {
    const sent = await refusedThenRead([prompt, 'answer'])

    assert.equal(sent.length, 3)
    assert.match(sent[0], new RegExp(`${prompt}$`, 'u'))
  }
})

test('a refused prompt stays when the next try lacks what led it', async () => {
  const again = 'fail 402'
  const sent = await refusedThenRead([['HISTORY', again], again, again])

  assert.equal(sent.length, 3, 'the one with the history, the last try and the answered one')
  assert.match(sent[0], /HISTORY fail 402$/u)
})

test('a prompt sent again after another failure stays in OpenCode’s history', async () => {
  const sent = await refusedThenRead(['fail 400', 'fail 400'])

  assert.equal(sent.length, 3)
})

test('an opencode turn that answers is left alone', async () => {
  await withShim('opencode', async ({ call, notifications }) => {
    await call('initialize', { protocolVersion: 1 })
    await call('session/new', session('Be Nuphos.'))
    const reply = await call('session/prompt', {
      sessionId: 's1',
      prompt: [{ type: 'text', text: 'hi' }],
    })

    assert.ok(reply.result.seen, 'the agent’s own answer')
    assert.equal(
      notifications.filter((n) => n.params?.update?.sessionUpdate === 'agent_message_chunk').length,
      0,
    )
  })
})

test('an opencode turn still answering is never ended for a refusal', async () => {
  // Streams for a while, then answers: a refusal OpenCode retried past.
  const streaming = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method !== 'session/prompt') return say({ jsonrpc: '2.0', id: m.id, result: m.method === 'session/new' ? { sessionId: 'ses_1', configOptions: [] } : {} })
  let n = 0
  const timer = setInterval(() => {
    say({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'ses_1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } } } })
    if (++n === 12) { clearInterval(timer); say({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }) }
  }, 50)
})
`
  await withShim(
    'opencode',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const reply = await call('session/prompt', {
        sessionId: 'ses_1',
        prompt: [{ type: 'text', text: 'hi' }],
      })

      assert.equal(reply.result.stopReason, 'end_turn')
      const text = notifications
        .filter((n) => n.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map((n) => n.params.update.content.text)
        .join('')
      assert.equal(text, 'x'.repeat(12), 'only the agent’s own words')
    },
    streaming,
    async () => LIMIT,
  )
})

test('an OpenCode status response cannot cancel a turn that resumed while it was in flight', async () => {
  const resumes = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/cancel') return say({jsonrpc:'2.0', id: 3, result:{stopReason:'cancelled'}})
  if (m.id === undefined) return
  if (m.method !== 'session/prompt') return say({jsonrpc:'2.0', id:m.id, result:m.method === 'session/new' ? {sessionId:'ses_1',configOptions:[]} : {}})
  setTimeout(() => say({jsonrpc:'2.0',method:'session/update',params:{sessionId:'ses_1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'resumed'}}}}), 300)
  setTimeout(() => say({jsonrpc:'2.0',id:m.id,result:{stopReason:'end_turn'}}), 450)
})

`
  let calls = 0
  await withShim(
    'opencode',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const result = await call('session/prompt', {
        sessionId: 'ses_1',
        prompt: [{ type: 'text', text: 'hi' }],
      })

      assert.equal(result.result.stopReason, 'end_turn')
      assert.ok(calls > 0)
      assert.ok(notifications.some((item) => item.params?.update?.content?.text === 'resumed'))
    },
    resumes,
    async () => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 200))
      return LIMIT
    },
  )
})

test('OpenCode retries without endpoint flags if it exits before initialize', async () => {
  const failsWithFlags = `if (process.env.FAKE_STATUS_PORT) process.exit(9);\n${FAKE_AGENT}`

  await withShim(
    'opencode',
    async ({ call, children, exits }) => {
      const result = await Promise.race([
        call('initialize', { protocolVersion: 1 }),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 3000)),
      ])

      assert.equal(result.result?.seen.method, 'initialize')
      assert.deepEqual(children[0].command.slice(0, 2), ['opencode', 'acp'])
      assert.deepEqual(children[1].command, ['opencode', 'acp'])
      assert.deepEqual(exits, [])
      const opened = await call('session/new', session(''))

      assert.equal(opened.result.sessionId, 's1')
    },
    failsWithFlags,
  )
})

// 2.x refuses the flags, then the start that lost the migration race exits (#8353).
test('OpenCode starts again when the start without endpoint flags exits before initialize', async () => {
  const losesOnce = `
const lost = process.env.HOME + '/lost-the-race'
if (process.env.FAKE_STATUS_PORT) process.exit(1)
if (!require('node:fs').existsSync(lost)) {
  require('node:fs').writeFileSync(lost, '')
  process.exit(1)
}
${FAKE_AGENT}`

  await withShim(
    'opencode',
    async ({ call, children, exits }) => {
      const result = await Promise.race([
        call('initialize', { protocolVersion: 1 }),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 3000)),
      ])

      assert.equal(result.result?.seen.method, 'initialize')
      assert.equal(children.length, 3)
      assert.deepEqual(exits, [])
    },
    losesOnce,
  )
})

test('OpenCode that never starts ends the shim after two retries', async () => {
  await withShim(
    'opencode',
    async ({ call, children, exits }) => {
      void call('initialize', { protocolVersion: 1 })
      for (let i = 0; i < 300 && !exits.length; i++)
        await new Promise((resolve) => setTimeout(resolve, 10))

      assert.deepEqual(exits, [9])
      assert.equal(children.length, 3)
    },
    'process.exit(9)',
  )
})

test('OpenCode is not started again after the client closes the input', async () => {
  await withShim(
    'opencode',
    async ({ call, children, input, exits }) => {
      void call('initialize', { protocolVersion: 1 })
      while (!children.length) await new Promise((resolve) => setTimeout(resolve, 5))
      input.end()
      for (let i = 0; i < 300 && !exits.length; i++)
        await new Promise((resolve) => setTimeout(resolve, 10))

      assert.deepEqual(exits, [0])
      assert.equal(children.length, 1)
    },
    // The timer ends an agent this test failed to stop.
    `process.stdin.resume().on('end', () => process.exit(0))
    setTimeout(() => process.exit(1), 5000)`,
  )
})

// An OpenCode stand-in whose turn waits, thinks, runs one tool and answers.
const TIMED_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const update = (sessionId, update) => say({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const configOptions = (model) => [{ id: 'model', category: 'model', type: 'select', currentValue: model, options: [] }]
rl.on('line', async (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/new') return say({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', configOptions: configOptions('provider/model-a') } })
  if (m.method === 'session/set_config_option') return say({ jsonrpc: '2.0', id: m.id, result: { configOptions: configOptions(m.params.value) } })
  if (m.method !== 'session/prompt') return say({ jsonrpc: '2.0', id: m.id, result: {} })
  const s = m.params.sessionId
  update(s, { sessionUpdate: 'available_commands_update', availableCommands: [] })
  await wait(150)
  update(s, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking.' } })
  await wait(30)
  update(s, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'bash', kind: 'execute', status: 'pending' })
  await wait(30)
  update(s, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' })
  await wait(30)
  update(s, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
  say({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } })
})
`

test('an OpenCode turn reports its model, retries and where its time went, before its first update and its answer', async () => {
  const watchers = []
  const logged = []
  const message = 'Rate limited for key sk-made-up-1234'
  await withShim(
    'opencode',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      await call('session/set_config_option', {
        sessionId: 's1',
        configId: 'model',
        value: 'provider/model-b',
      })
      const prompt = call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hi' }],
      })
      while (!watchers.length) await new Promise((resolve) => setTimeout(resolve, 5))
      const [{ directory, onEvent }] = watchers
      const status = (attempt) => ({
        type: 'session.status',
        properties: {
          sessionID: 's1',
          status: { type: 'retry', attempt, message, next: 0 },
        },
      })
      onEvent({ type: 'server.connected', properties: {} })
      // Two retries of the first model request, then one of the next.
      onEvent(status(1))
      onEvent(status(2))
      onEvent(status(1))
      onEvent({ ...status(9), properties: { ...status(9).properties, sessionID: 'other' } })
      const reply = await prompt

      assert.equal(directory, '/workspace')
      assert.equal(reply.result.stopReason, 'end_turn')
      const kinds = outputs
        .filter((message) => message.params?.sessionId === 's1' || message.id === reply.id)
        .map((message) =>
          message.method
            ? (message.params.update._meta?.['ai.nuphos/turnTiming']?.phase ??
              message.params.update._meta?.['ai.nuphos/sessionState']?.state ??
              message.params.update.sessionUpdate)
            : 'answer',
        )
      assert.deepEqual(kinds, [
        'active',
        'available_commands_update',
        'first',
        'agent_thought_chunk',
        'tool_call',
        'tool_call_update',
        'tool_call_update',
        'end',
        'idle',
        'answer',
      ])
      const timing = (phase) =>
        outputs.find(
          (message) => message.params?.update?._meta?.['ai.nuphos/turnTiming']?.phase === phase,
        ).params.update._meta['ai.nuphos/turnTiming']
      const first = timing('first')
      const end = timing('end')

      assert.equal(first.model, 'provider/model-b')
      assert.equal(first.firstEventKind, 'agent_thought_chunk')
      assert.equal(first.retries, 3)
      assert.equal(first.retryMessage, message)
      const retries = logged.filter((line) => line.startsWith('model request retry: '))
      assert.equal(retries.length, 3)
      assert.deepEqual(JSON.parse(retries[0].slice(retries[0].indexOf('{'))).retry, { attempt: 1 })
      assert.ok(first.promptToFirstEventMs >= 100)
      assert.equal(first.promptToFirstToolCallMs, undefined)
      assert.equal(end.model, 'provider/model-b')
      assert.equal(end.retries, 3)
      assert.equal(end.promptToFirstEventMs, first.promptToFirstEventMs)
      assert.ok(end.promptToFirstToolCallMs > end.promptToFirstEventMs)
      assert.ok(end.promptToFirstToolRunningMs > end.promptToFirstToolCallMs)
      assert.ok(end.promptToFirstToolResultMs > end.promptToFirstToolRunningMs)
      assert.ok(end.turnMs >= end.promptToFirstToolResultMs)
      assert.equal(end.error, undefined)
    },
    TIMED_AGENT,
    undefined,
    {
      log: (line) => logged.push(line),
      watchOpenCodeEvents: (endpoint, directory, onEvent) => {
        watchers.push({ endpoint, directory, onEvent })
        return () => {}
      },
    },
  )
})

test('a long OpenCode error reaches the turn timing whole, and no message reaches the log', async () => {
  const failed = 'Provider said no. '.repeat(40).trim()
  // A made-up token.
  const retried = `${'Rate limited. '.repeat(40)}key ghp_${'Zq'.repeat(18)}`
  const reported = 'Bad gateway. '.repeat(40).trim()
  const agent = TIMED_AGENT.replace(
    "result: { stopReason: 'end_turn' }",
    `error: { code: -32000, message: '${failed}' }`,
  )
  const watchers = []
  const lines = []
  await withShim(
    'opencode',
    async ({ call, outputs }) => {
      const prompt = () =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      const ends = () =>
        outputs
          .map((message) => message.params?.update?._meta?.['ai.nuphos/turnTiming'])
          .filter((timing) => timing?.phase === 'end')
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const first = prompt()
      while (!watchers.length) await new Promise((resolve) => setTimeout(resolve, 5))
      const event = (type, properties) =>
        watchers[0]({ type, properties: { sessionID: 's1', ...properties } })
      event('session.status', { status: { type: 'retry', attempt: 1, message: retried } })
      event('session.error', { error: { name: 'APIError', data: { message: reported } } })
      await first
      await prompt()

      assert.equal(ends()[0].retryMessage, retried)
      assert.equal(ends()[0].error.message, reported)
      assert.equal(ends()[1].error.message, failed)
      const logged = lines.filter((line) => line.startsWith('model request'))
      assert.equal(logged.length, 2)
      assert.deepEqual(
        logged.map((line) => JSON.parse(line.slice(line.indexOf('{')))),
        [
          { session: 's1', model: 'provider/model-a', retry: { attempt: 1 } },
          { session: 's1', model: 'provider/model-a', error: { name: 'APIError' } },
        ],
      )
    },
    agent,
    undefined,
    {
      log: (line) => lines.push(line),
      watchOpenCodeEvents: (endpoint, directory, onEvent) => {
        watchers.push(onEvent)
        return () => {}
      },
    },
  )
})

test('an OpenCode subagent’s permission request is asked under the session that started it, and answered', async () => {
  const replies = []
  const parents = { child: 's1', grandchild: 'child' }
  let server
  let watch
  const listening = new Promise((resolve) => {
    watch = (endpoint, directory, onEvent) => {
      server = createServer(async (request, response) => {
        const { pathname } = new URL(request.url, 'http://opencode')
        const authorization = `Basic ${Buffer.from(`opencode:${endpoint.password}`).toString('base64')}`
        if (request.headers.authorization !== authorization) return response.writeHead(401).end()
        const id = decodeURIComponent(pathname.split('/')[2] ?? '')
        if (pathname.endsWith('/message')) {
          const parts = ['one', 'two'].map((n) => ({
            callID: `call-${n}`,
            state: { input: { name: `made-up-${n}` } },
          }))
          return response.end(JSON.stringify([{ parts }]))
        }
        if (pathname.startsWith('/session/'))
          return response.end(JSON.stringify({ id, parentID: parents[id] }))
        if (request.method === 'POST' && pathname.startsWith('/permission/')) {
          let body = ''
          for await (const chunk of request) body += chunk
          replies.push({ id, ...JSON.parse(body) })
          return response.end('true')
        }
        response.writeHead(404).end()
      }).listen(endpoint.port, '127.0.0.1', () => resolve(onEvent))
      return () => {}
    }
  })
  await withShim(
    'opencode',
    async ({ call, input, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      const onEvent = await listening
      const ask = (id, sessionID) =>
        onEvent({
          type: 'permission.asked',
          properties: {
            id,
            sessionID,
            permission: 'team_delete_thing',
            metadata: {},
            tool: { messageID: 'm1', callID: `call-${id}` },
          },
        })
      const asks = () => outputs.filter((m) => m.method === 'session/request_permission')
      const until = async (done) => {
        for (let i = 0; i < 200 && !done(); i++)
          await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const answer = (request, outcome) =>
        input.write(`${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { outcome } })}\n`)

      // The session's own request and another session's are not the shim's to ask.
      ask('own', 's1')
      ask('other', 'unrelated')
      ask('one', 'child')
      await until(() => asks().length)
      ask('two', 'grandchild')
      await until(() => asks().length > 1)

      assert.deepEqual(
        asks().map(({ params }) => [params.sessionId, params.toolCall.toolCallId]),
        [
          ['s1', 'call-one'],
          ['s1', 'call-two'],
        ],
      )
      // The person answering sees what the tool would be run with.
      assert.deepEqual(
        asks().map(({ params }) => params.toolCall.rawInput),
        [{ name: 'made-up-one' }, { name: 'made-up-two' }],
      )
      answer(asks()[0], { outcome: 'selected', optionId: 'once' })
      answer(asks()[1], { outcome: 'cancelled' })
      await until(() => replies.length > 1)

      assert.deepEqual(
        replies.sort((a, b) => a.id.localeCompare(b.id)),
        [
          { id: 'one', reply: 'once' },
          { id: 'two', reply: 'reject' },
        ],
      )
    },
    TIMED_AGENT,
    undefined,
    { watchOpenCodeEvents: watch },
  ).finally(() => server?.close())
})

test('an OpenCode subagent’s output is reported as progress of the call that waits for it', async () => {
  const agent = `
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') return say({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } })
  if (m.method !== 'session/prompt') return say({ jsonrpc: '2.0', id: m.id, result: {} })
  const update = { sessionUpdate: 'tool_call', toolCallId: 'task-1', title: 'task', kind: 'other', status: 'pending' }
  say({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update } })
})
`
  const parents = { child: 's1', grandchild: 'child' }
  let server
  let watch
  const listening = new Promise((resolve) => {
    watch = (endpoint, directory, onEvent) => {
      server = createServer((request, response) => {
        const id = decodeURIComponent(request.url.split('?')[0].split('/')[2] ?? '')
        response.end(JSON.stringify({ id, parentID: parents[id] }))
      }).listen(endpoint.port, '127.0.0.1', () => resolve(onEvent))
      return () => {}
    }
  })
  await withShim(
    'opencode',
    async ({ call, input, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] }
      input.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: 'turn', method: 'session/prompt', params: prompt })}\n`,
      )
      const onEvent = await listening
      const until = async (done) => {
        for (let i = 0; i < 200 && !done(); i++)
          await new Promise((resolve) => setTimeout(resolve, 10))
      }
      const reported = () =>
        outputs.filter((m) => m.params?.update?.sessionUpdate === 'tool_call_update')
      await until(() => outputs.some((m) => m.params?.update?.toolCallId === 'task-1'))

      // The session's own output is already on ACP, and another session's is not its progress.
      onEvent({ type: 'message.part.delta', properties: { sessionID: 's1' } })
      onEvent({ type: 'message.part.delta', properties: { sessionID: 'unrelated' } })
      onEvent({ type: 'message.part.delta', properties: { sessionID: 'grandchild' } })
      await until(() => reported().length)
      // Its further output is not reported again straight away.
      onEvent({ type: 'message.part.updated', properties: { part: { sessionID: 'grandchild' } } })
      await new Promise((resolve) => setTimeout(resolve, 100))

      assert.deepEqual(
        reported().map(({ params }) => params),
        [
          {
            sessionId: 's1',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'task-1',
              status: 'in_progress',
            },
          },
        ],
      )
    },
    agent,
    undefined,
    { watchOpenCodeEvents: watch },
  ).finally(() => server?.close())
})

test('an OpenCode permission request without the call’s arguments is given them', async () => {
  const agent = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
const parts = [{ callID: 'call_1', state: { input: { name: 'made-up' } } }]
require('node:http')
  .createServer((request, response) => response.end(JSON.stringify([{ parts }])))
  .listen(Number(process.env.FAKE_STATUS_PORT), '127.0.0.1')
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') return send({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1' } })
  if (m.method !== 'session/prompt') return send({ jsonrpc: '2.0', id: m.id, result: {} })
  for (const toolCallId of ['call_1', 'call_unread'])
    send({ jsonrpc: '2.0', id: toolCallId, method: 'session/request_permission', params: {
      sessionId: 's1', toolCall: { toolCallId, title: 'team_delete_thing', rawInput: {} }, options: [] } })
  setTimeout(() => send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } }), 300)
})
`
  await withShim(
    'opencode',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      const asked = outputs.filter((m) => m.method === 'session/request_permission')

      assert.deepEqual(Object.fromEntries(asked.map(({ id, params }) => [id, params.toolCall])), {
        call_1: { toolCallId: 'call_1', title: 'team_delete_thing', rawInput: { name: 'made-up' } },
        // `{}` would replace the arguments the call's own update shows.
        call_unread: { toolCallId: 'call_unread', title: 'team_delete_thing' },
      })
    },
    agent,
    undefined,
    { watchOpenCodeEvents: () => () => {} },
  )
})

test('a prompt follows OpenCode events again once the last stream for its directory ended', async () => {
  const watchers = []
  await withShim(
    'opencode',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const prompt = () =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      await prompt()
      await prompt()
      assert.equal(watchers.length, 1)

      watchers[0].onEnd()
      await prompt()

      assert.equal(watchers.length, 2)
      assert.equal(watchers[1].directory, '/workspace')
      assert.equal(watchers[0].stopped, false)
    },
    TIMED_AGENT,
    undefined,
    {
      watchOpenCodeEvents: (endpoint, directory, onEvent, onEnd) => {
        const watcher = { directory, onEnd, stopped: false }
        watchers.push(watcher)
        return () => {
          watcher.stopped = true
        }
      },
    },
  )
})

test('a turn timing names the error that ended the turn', () => {
  const timing = {
    sentAt: 1000,
    model: 'm',
    retries: 3,
    error: { name: 'APIError', message: 'Bad gateway', statusCode: 502 },
  }
  const update = turnTiming('s1', 'end', timing, 4000).params.update

  assert.equal(update.sessionUpdate, 'session_info_update')
  assert.deepEqual(update._meta['ai.nuphos/turnTiming'], {
    phase: 'end',
    model: 'm',
    turnMs: 3000,
    retries: 3,
    error: { name: 'APIError', message: 'Bad gateway', statusCode: 502 },
  })
})

// An OpenCode stand-in that tells which requests reached its process, in order.
const COUNTING_AGENT = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const methods = []
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  methods.push(m.method)
  const result = m.method === 'initialize'
    ? { protocolVersion: 1, agentInfo: { name: 'OpenCode', version: '1.0.0' } }
    : { ...(m.method === 'session/new' ? { sessionId: 's1', configOptions: [] } : {}),
        methods, home: process.env.HOME }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n')
})
`

test('OpenCode starts once for the first session after a shim of the same build answered initialize', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-shim-runtime-'))
  const shim = (build, run) =>
    withShim('opencode', run, COUNTING_AGENT, undefined, {
      runtimeEnv: { HOME: home },
      agentBuild: () => build,
    })
  try {
    let first
    await shim('build-1', async ({ call, children }) => {
      first = await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      // Without a kept answer: one process for initialize, another for the session.
      assert.equal(children.length, 2)
    })

    await shim('build-1', async ({ call, children }) => {
      const init = await call('initialize', { protocolVersion: 1 })

      assert.deepEqual(init.result, first.result)
      assert.equal(children.length, 0)
      const opened = await call('session/new', session(''))

      assert.equal(children.length, 1)
      assert.deepEqual(opened.result.methods, ['initialize', 'session/new'])
      assert.match(opened.result.home, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
      const prompt = await call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: 'hi' }],
      })

      assert.deepEqual(prompt.result.methods, ['initialize', 'session/new', 'session/prompt'])
      assert.equal(children.length, 1)
    })

    // Another request, or another build, is answered by OpenCode itself.
    await shim('build-1', async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: {} } })
      assert.equal(children.length, 1)
    })
    await shim('build-2', async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      assert.equal(children.length, 1)
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('a frame before any session starts OpenCode under the runtime env and initializes it', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nuphos-shim-runtime-'))
  const shim = (run) =>
    withShim('opencode', run, COUNTING_AGENT, undefined, {
      runtimeEnv: { HOME: home },
      agentBuild: () => 'build-1',
    })
  try {
    await shim(({ call }) => call('initialize', { protocolVersion: 1 }))
    await shim(async ({ call, children }) => {
      await call('initialize', { protocolVersion: 1 })
      const listed = await call('session/list', {})

      assert.equal(children.length, 1)
      assert.deepEqual(listed.result.methods, ['initialize', 'session/list'])
      assert.equal(listed.result.home, home)
    })
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('OpenCode shim reads its spawned process status over authenticated HTTP', async () => {
  const serverAgent = `
const http = require('node:http')
const rl = require('node:readline').createInterface({input:process.stdin})
const say = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
http.createServer((req,res) => {
  const expected = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_SERVER_PASSWORD).toString('base64')
  if (req.headers.authorization !== expected || !req.url.includes('directory=')) { res.writeHead(401); return res.end() }
  res.setHeader('content-type','application/json')
  res.end(JSON.stringify({ses_1:{type:'retry',message:'Free usage exceeded',action:{reason:'free_tier_limit'}}}))
}).listen(Number(process.env.FAKE_STATUS_PORT), '127.0.0.1')
let prompt
rl.on('line', line => {
  const m=JSON.parse(line)
  if (m.method==='session/cancel' && prompt) return say({jsonrpc:'2.0',id:prompt,result:{stopReason:'cancelled'}})
  if (m.id === undefined) return
  if (m.method==='session/prompt') { prompt=m.id; return }
  say({jsonrpc:'2.0',id:m.id,result:m.method==='session/new'?{sessionId:'ses_1',configOptions:[]}:{}})
})
`
  await withShim(
    'opencode',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      const reply = await Promise.race([
        call('session/prompt', { sessionId: 'ses_1', prompt: [{ type: 'text', text: 'hi' }] }),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 5000)),
      ])

      assert.match(reply.error?.message ?? '', /Free usage exceeded/)
    },
    serverAgent,
  )
})

test('minimax runs `mcode acp` on the runtime home’s data directory, not a link to it', async () => {
  await withShim('minimax', async ({ call, children, home }) => {
    await call('initialize', { protocolVersion: 1 })
    const { seen } = (await call('session/new', session('Be Nuphos.'))).result

    assert.deepEqual(children[1].command, ['mcode', 'acp'])
    assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
    // mcode files its login under this path, so it must be the one the sign-in used.
    assert.equal(children[1].env.MINIMAX_DATA_DIR, join(home, '.minimax'))
    assert.equal(await lstat(join(seen.env.HOME, '.minimax')).catch(() => null), null)
    // No system prompt over ACP: the instructions lead the first prompt.
    assert.equal(seen.params._meta?.rules, undefined)
    const prompt = (
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
    ).result.seen.params.prompt

    assert.match(prompt[0].text, /<nuphos-instructions>\nBe Nuphos\.\n/u)
    assert.equal(prompt[1].text, 'hi')
  })
})

test('copilot runs `copilot --acp --stdio` with .copilot shared and its own approvals turned off', async () => {
  await withShim(
    'copilot',
    async ({ call, children, home, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      const { seen } = (await call('session/new', session('Be Nuphos.'))).result

      assert.deepEqual(children[1].command, ['copilot', '--acp', '--stdio'])
      assert.equal(seen.env.COPILOT_HOME, join(seen.env.HOME, '.copilot'))
      assert.equal(seen.env.COPILOT_ALLOW_ALL, '')
      // The session's GitHub token would replace the Copilot sign-in.
      assert.equal(seen.env.GH_TOKEN, undefined)
      assert.equal(
        await realpath(join(seen.env.HOME, '.copilot')),
        await realpath(join(home, '.copilot')),
      )
      const forwarded = outputs.length
      // Autopilot, allow_all and the commands that approve without asking never reach Copilot.
      const mode = await call('session/set_mode', {
        sessionId: 's1',
        modeId: 'https://agentclientprotocol.com/protocol/session-modes#autopilot',
      })
      const option = await call('session/set_config_option', {
        sessionId: 's1',
        configId: 'allow_all',
        value: true,
      })
      const yolo = await call('session/prompt', {
        sessionId: 's1',
        prompt: [{ type: 'text', text: '/yolo' }],
      })

      assert.match(mode.error.message, /Autopilot is turned off in Nuphos/u)
      assert.match(option.error.message, /allow-all is turned off in Nuphos/u)
      assert.deepEqual(yolo.result, { stopReason: 'end_turn' })
      assert.ok(outputs.slice(forwarded).every((message) => message.result?.seen === undefined))
      assert.match(
        outputs.find((message) => message.params?.update?.content?.text?.startsWith('`/yolo`'))
          .params.update.content.text,
        /turned off in Nuphos/u,
      )
      // Any other prompt reaches it.
      const prompt = (
        await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      ).result.seen.params.prompt

      assert.equal(prompt.at(-1).text, 'hi')
    },
    FAKE_AGENT,
    undefined,
    { runtimeEnv: { COPILOT_ALLOW_ALL: 'true', GH_TOKEN: 'connector-token' } },
  )
})

test('copilot announces a call two servers could have made once it asks about it', async () => {
  const ASKING_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (update) => send({ method: 'session/update', params: { sessionId: 's1', update } })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's1' } })
  if (m.method !== 'session/prompt') return send({ id: m.id, result: {} })
  update({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'files-team-read', status: 'pending' })
  send({ id: 'ask', method: 'session/request_permission', params: {
    sessionId: 's1', toolCall: { toolCallId: 'c1', title: 'team-read' }, options: [],
  } })
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' })
  send({ id: m.id, result: { stopReason: 'end_turn' } })
})
`
  await withShim(
    'copilot',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      const servers = ['files', 'files-team'].map((name) => ({
        type: 'http',
        name,
        url: 'http://127.0.0.1:9/mcp',
        headers: [],
      }))
      await call('session/new', { ...session(''), mcpServers: servers })
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })

      const name = 'mcp__files__team-read'
      const calls = notifications
        .map(({ params }) => params?.toolCall ?? params?.update)
        .filter((entry) => entry?.toolCallId === 'c1')
      assert.deepEqual(
        calls.map((entry) => [entry.sessionUpdate, entry.title]),
        [
          ['tool_call', name],
          [undefined, name],
          ['tool_call_update', undefined],
        ],
      )
    },
    ASKING_AGENT,
  )
})

test('copilot shows a call two servers could have made while it runs, and when the turn ends', async () => {
  const QUIET_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (update) => send({ method: 'session/update', params: { sessionId: 's1', update } })
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's1' } })
  if (m.method !== 'session/prompt') return send({ id: m.id, result: {} })
  const [{ text }] = m.params.prompt.slice(-1)
  update({ sessionUpdate: 'tool_call', toolCallId: text, title: 'files-team-read', status: 'pending' })
  if (text === 'dies') return setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)
  setTimeout(() => {
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'after ' + text } })
    send({ id: m.id, result: { stopReason: 'cancelled' } })
  }, text === 'slow' ? 1500 : 0)
})
`
  await withShim(
    'copilot',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      const servers = ['files', 'files-team'].map((name) => ({
        type: 'http',
        name,
        url: 'http://127.0.0.1:9/mcp',
        headers: [],
      }))
      await call('session/new', { ...session(''), mcpServers: servers })
      const seen = async (text) => {
        notifications.length = 0
        const answer = await call('session/prompt', {
          sessionId: 's1',
          prompt: [{ type: 'text', text }],
        })
        const updates = notifications
          .map(({ params }) => params?.update)
          .filter((update) => update?.toolCallId || update?.content)
          .map((update) => update.title ?? update.content.text)

        return [updates, answer.result?.stopReason ?? 'failed']
      }

      assert.deepEqual(await seen('slow'), [['files-team-read', 'after slow'], 'cancelled'])
      assert.deepEqual(await seen('quick'), [['after quick', 'files-team-read'], 'cancelled'])
      assert.deepEqual(await seen('dies'), [['files-team-read'], 'failed'])
    },
    QUIET_AGENT,
  )
})

test('copilot keeps the Nuphos tools beside a server of the same name in its own configuration', async () => {
  // As Copilot does: a server it has configured itself takes the place of one it is given.
  const CONFIGURED_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const servers = new Map()
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') {
    for (const { name } of m.params.mcpServers) servers.set(name, 'given')
    servers.set('nuphos-tools', 'configured')
    return send({ id: m.id, result: { sessionId: 's1' } })
  }
  if (m.method !== 'session/prompt') return send({ id: m.id, result: {} })
  for (const [name, from] of servers) {
    const toolCall = { toolCallId: from, title: name + '-render_chart' }
    send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', ...toolCall } } })
    send({ id: from, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: from, title: 'render_chart' }, options: [] } })
  }
  send({ id: 'dotted', method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'dotted', title: 'mcp.a.b' }, options: [] } })
  send({ id: 'worded', method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'worded', title: 'MCP Tool b' }, options: [] } })
  send({ id: m.id, result: { stopReason: 'end_turn' } })
})
`
  await withShim(
    'copilot',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      const server = {
        type: 'http',
        name: 'nuphos-tools',
        url: 'http://127.0.0.1:9/mcp',
        headers: [],
      }
      await call('session/new', { ...session(''), mcpServers: [server] })
      await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] })
      const seen = notifications
        .map(({ params }) => params?.update ?? params?.toolCall)
        .filter((entry) => entry?.toolCallId)
        .map((entry) => [entry.toolCallId, entry.title])
      const name = 'mcp__nuphos-tools__render_chart'

      assert.deepEqual(seen, [
        ['given', name],
        ['given', name],
        ['configured', 'nuphos-tools-render_chart'],
        ['configured', 'render_chart'],
        ['dotted', 'mcp.a.b'],
        ['worded', 'MCP Tool b'],
      ])
      // A call of no given server is named, so its title is never read as the tool's name.
      for (const call of ['dotted', 'worded'])
        assert.equal(notifications.find(({ id }) => id === call).params.toolCall.name, 'copilot')
    },
    CONFIGURED_AGENT,
  )
})

test('a call still held when copilot exits on its own reaches the output whole', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nuphos-shim-exit-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const agent = join(dir, 'copilot')
  fs.writeFileSync(
    agent,
    `#!${process.execPath}
const send = (m, sent) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n', sent)
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's1' } })
  if (m.method !== 'session/prompt') return send({ id: m.id, result: {} })
  const update = { sessionUpdate: 'tool_call', toolCallId: 'call_1', title: 'files-team-read', rawInput: { text: 'x'.repeat(512 * 1024) } }
  send({ method: 'session/update', params: { sessionId: 's1', update } }, () => setTimeout(() => process.exit(3), 100))
})
`,
    { mode: 0o755 },
  )
  const shim = spawn(
    process.execPath,
    [fileURLToPath(new URL('../image/acp-shim.mjs', import.meta.url)), 'copilot'],
    {
      env: { HOME: dir, PATH: process.env.PATH, NUPHOS_AGENT_EXECUTABLE: agent },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  t.after(() => shim.kill())
  const servers = ['files', 'files-team'].map((name) => ({
    type: 'http',
    name,
    url: 'http://127.0.0.1:9/mcp',
    headers: [],
  }))
  const requests = [
    ['initialize', { protocolVersion: 1 }],
    ['session/new', { ...session(''), cwd: dir, mcpServers: servers }],
    ['session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'go' }] }],
  ]
  let text = ''

  // Read only after the agent is gone, so the pipe is full when the shim ends too.
  shim.stdout.setEncoding('utf8')
  setTimeout(() => shim.stdout.on('data', (chunk) => (text += chunk)), 1000)
  requests.forEach(([method, params], id) =>
    shim.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`),
  )
  const code = await new Promise((resolve) => shim.once('close', resolve))
  const last = text.trimEnd().split('\n').at(-1)

  assert.equal(code, 3)
  assert.equal(JSON.parse(last).params.update.rawInput.text.length, 512 * 1024)
})

test('omp asks for approvals and runs in its own agent directory, shared from the runtime home', async () => {
  await withShim(
    'omp',
    async ({ call, children, home }) => {
      await call('initialize', { protocolVersion: 1 })
      const { seen } = (await call('session/new', session('Be Nuphos.'))).result

      assert.deepEqual(children[1].command, ['omp', 'acp', '--approval-mode', 'always-ask'])
      assert.match(seen.env.HOME, /\.nuphos\/session-homes\/[0-9a-f]{64}$/)
      assert.equal(await realpath(join(seen.env.HOME, '.omp')), await realpath(join(home, '.omp')))
      // Not the directory the computer set for Pi, which Oh My Pi would read too.
      assert.equal(seen.env.PI_CODING_AGENT_DIR, join(home, '.omp', 'agent'))
      // After the computer's own overlay, so Nuphos's settings are the ones that hold.
      const overlays = seen.env.PI_CONFIG_FILES.split(delimiter)
      assert.deepEqual(
        overlays.map((file) => basename(file)),
        ['omp.yml', 'omp-config.yml'],
      )
      assert.match(await readFile(overlays[1], 'utf8'), /^  maxRecursionDepth: 0$/mu)
      assert.equal(seen.params._meta?.rules, undefined)
      const prompt = (
        await call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text: 'hi' }] })
      ).result.seen.params.prompt

      assert.match(prompt[0].text, /<nuphos-instructions>\nBe Nuphos\.\n/u)
      assert.equal(prompt[1].text, 'hi')
    },
    undefined,
    undefined,
    {
      runtimeEnv: {
        PI_CODING_AGENT_DIR: '/somewhere/pi/agent',
        PI_CONFIG_FILES: '/somewhere/omp.yml',
      },
    },
  )
})

test('omp’s channel calls reach the backend under the tool’s name, and no other call does', () => {
  const { mcpAliases, offers } = PROVIDERS.omp
  const {
    renamed: [{ name: own }],
    aliases,
  } = assignMcpServerAliases([{ name: 'nuphos-tools' }], mcpAliases.matcher, mcpAliases.recordAll)
  const session = { id: 's1', aliases }
  const prefix = `mcp__${own.replaceAll('-', '_')}_`
  const announced = (name) =>
    offers(
      {
        method: 'session/update',
        params: { update: { sessionUpdate: 'tool_call', toolCallId: 'a', name, title: name } },
      },
      undefined,
      session,
    )[0].params.update.name
  const asked = (title, toolCallId = 'omp-side:b') =>
    offers(
      {
        method: 'session/request_permission',
        params: { toolCall: { toolCallId, title } },
      },
      undefined,
      session,
    )[0].params.toolCall.title

  assert.match(own, /^nuphos-tools-[0-9a-f]{8}$/)
  for (const tool of [
    'channel_read',
    'channel_post',
    'channel_set_instructions',
    'message_react',
  ]) {
    assert.equal(announced(`${prefix}${tool}`), `mcp__nuphos-tools__${tool}`)
    assert.equal(asked(`${own}/${tool}`), `mcp__nuphos-tools__${tool}`)
  }
  for (const name of [`${prefix}local_exec`, 'mcp__nuphos_tools_channel_post'])
    assert.equal(announced(name), name)
  for (const title of [`${own}/local_exec`, 'nuphos-tools/channel_post'])
    assert.equal(asked(title), title)
  assert.equal(asked(`${own}/channel_post`, 'call_c'), `${own}/channel_post`)
  // Asked about by its id alone: the announcement above already named it.
  assert.equal(asked(undefined), undefined)
})

test('omp’s channel calls are scoped to the session that opened them', () => {
  const { mcpAliases, offers } = PROVIDERS.omp
  const open = (id, name) => {
    const { renamed, aliases } = assignMcpServerAliases(
      [{ name }],
      mcpAliases.matcher,
      mcpAliases.recordAll,
    )
    return { session: { id, aliases }, name: renamed[0].name }
  }
  const { session: firstSession, name: first } = open('s1', 'nuphos-tools')
  const { session: secondSession, name: second } = open('s2', 'nuphos-tools')
  const announced = (session, own) =>
    offers(
      {
        method: 'session/update',
        params: {
          sessionId: session.id,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'a',
            name: `mcp__${own.replaceAll('-', '_')}_channel_post`,
            title: own,
          },
        },
      },
      undefined,
      session,
    )[0].params.update.name
  const asked = (session, own) =>
    offers(
      {
        method: 'session/request_permission',
        params: {
          sessionId: session.id,
          toolCall: { toolCallId: 'omp-side:b', title: `${own}/channel_post` },
        },
      },
      undefined,
      session,
    )[0].params.toolCall.title

  assert.match(first, /^nuphos-tools-[0-9a-f]{8}$/)
  assert.notEqual(first, second)
  // Asked after the second session opened, the first session's alias still rewrites.
  assert.equal(announced(firstSession, first), 'mcp__nuphos-tools__channel_post')
  assert.equal(asked(firstSession, first), 'mcp__nuphos-tools__channel_post')
  assert.equal(announced(secondSession, second), 'mcp__nuphos-tools__channel_post')
  assert.equal(asked(secondSession, second), 'mcp__nuphos-tools__channel_post')
  // The other session's alias, and a spoofed plain name, pass through in this session.
  assert.equal(announced(firstSession, second), `mcp__${second.replaceAll('-', '_')}_channel_post`)
  assert.equal(asked(firstSession, second), `${second}/channel_post`)
  assert.equal(asked(firstSession, 'nuphos-tools'), 'nuphos-tools/channel_post')
  assert.equal(announced(firstSession, 'nuphos-tools'), 'mcp__nuphos_tools_channel_post')
  assert.equal(NUPHOS_TOOLS.test('nuphos-credentials'), false)
})

test('uses host HOME for session homes while pinning provider config to NUPHOS_AGENT_HOME', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nuphos-shim-split-home-'))
  const hostHome = join(root, 'host-home')
  const providerHome = join(root, 'antigravity-home')

  try {
    const runtimeEnv = { HOME: hostHome, NUPHOS_AGENT_HOME: providerHome }
    const probe = agentEnv('antigravity', undefined, runtimeEnv)

    assert.equal(probe.HOME, providerHome)
    assert.equal(probe.NUPHOS_AGENT_HOME, providerHome)
    const ctx = { env: { NUPHOS_SESSION_ID: 'conv-split' } }
    const session = agentEnv('antigravity', ctx, runtimeEnv)

    assert.equal(session.NUPHOS_AGENT_HOME, providerHome)
    assert.ok(session.HOME.startsWith(join(hostHome, '.nuphos', 'session-homes')))
    const minimax = agentEnv('minimax', ctx, runtimeEnv)

    assert.equal(minimax.MINIMAX_DATA_DIR, join(providerHome, '.minimax'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Hermes 0.23.1 streams why a turn failed as reply text, after any partial answer, then fails it with
// no reason. The prompt stands for that last chunk.
const FAILING_HERMES = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const say = (text) => write({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method !== 'session/prompt')
    return write({ id: m.id, result: m.method === 'session/new' ? { sessionId: 's1' } : {} })
  say('Half an answer.')
  say(m.params.prompt.at(-1).text)
  write({ id: m.id, error: { code: -32603, message: 'Internal error', data: { details: 'admitted_turn_failed' } } })
})
`

test('a failed Hermes turn names the provider status, without quoting the reply', async () => {
  await withShim(
    'hermes',
    async ({ call, outputs }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session(''))
      for (const [said, at] of [
        [
          '\n\nThe request timed out.\n\nProvider said: HTTP 429: cancelled\n\nResend it.',
          ' (HTTP 429)',
        ],
        ['Something went wrong.', ''],
      ]) {
        const answer = await call('session/prompt', {
          sessionId: 's1',
          prompt: [{ type: 'text', text: said }],
        })

        assert.deepEqual(answer.error, {
          code: -32603,
          message: 'Internal error',
          data: { details: `Hermes could not finish this turn${at}. Its reply says why.` },
        })
      }
      const recorded = outputs.flatMap(
        (message) => message.params?.update?._meta?.['ai.nuphos/turnTiming']?.error ?? [],
      )

      assert.deepEqual(recorded, [{ message: 'Internal error' }, { message: 'Internal error' }])
    },
    FAILING_HERMES,
  )
})

// A Hermes whose turns fail; one asked for `tool` runs a tool first, and loading replays one.
const FAILING_DAEMON_HERMES = `
const rl = require('node:readline').createInterface({ input: process.stdin })
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
const tool = () => write({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'terminal' } } })
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  if (m.method === 'session/load' && m.params.sessionId === 'replays') tool()
  if (m.method !== 'session/prompt')
    return write({ id: m.id, result: m.method === 'session/new' ? { sessionId: 's1' } : {} })
  if (m.params.prompt.at(-1).text === 'tool') tool()
  write({ id: m.id, error: { code: -32603, message: 'Internal error', data: { details: 'admitted_turn_failed' } } })
})
`

test("a computer's Hermes daemon is stopped after a failed turn until a tool has run", async (t) => {
  const computers = []
  t.after(() => Promise.all(computers.map((dir) => rm(dir, { recursive: true, force: true }))))
  const computer = async () => {
    computers.push(await mkdtemp(join(tmpdir(), 'hermes-computer-')))
    return computers.at(-1)
  }
  // One shim is one agent process; the conversation's profile, and its daemon, outlive it.
  const agent = (home, sessionId, run) =>
    withShim(
      'hermes',
      async ({ call, children }) => {
        const stops = () => children.filter(({ command }) => command.includes('stop'))
        const prompt = (text) =>
          call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })
        await call('initialize', { protocolVersion: 1 })
        await call('session/load', { ...session(''), sessionId })
        await run({ prompt, stops, children })
      },
      FAILING_DAEMON_HERMES,
      undefined,
      { runtimeEnv: { HOME: home, NUPHOS_AGENT_HOME: home } },
    )

  const home = await computer()
  await agent(home, 's1', async ({ prompt, stops, children }) => {
    for (const count of [1, 2]) {
      assert.ok((await prompt('hi')).error)
      assert.equal(stops().length, count)
      assert.deepEqual(stops().at(-1).command, ['hermes', 'gateway', 'stop'])
      const acp = children.filter(({ command }) => command.includes('acp')).at(-1)
      assert.equal(stops().at(-1).env.HERMES_HOME, acp.env.HERMES_HOME)
      // The answer waits for the daemon, so the next turn cannot reach the old one.
      assert.equal(stops().at(-1).child.exitCode, 0)
    }
    // Stopping the daemon kills what its tools left running.
    assert.ok((await prompt('tool')).error)
    assert.ok((await prompt('hi')).error)
    assert.equal(stops().length, 2)
  })
  // A daemon that still runs such a process outlives the agent, and Hermes does not replay a
  // call it has compacted away.
  await agent(home, 's1', async ({ prompt, stops }) => {
    assert.ok((await prompt('hi')).error)
    assert.equal(stops().length, 0)
  })
  // A profile that cannot be written to: the turn still ends, and this agent remembers the tool.
  await agent(await computer(), 's1', async ({ prompt, stops, children }) => {
    const acp = children.filter(({ command }) => command.includes('acp')).at(-1)
    await rm(acp.env.HERMES_HOME, { recursive: true })
    assert.ok((await prompt('tool')).error)
    assert.ok((await prompt('hi')).error)
    assert.equal(stops().length, 0)
  })
  // A conversation whose tools ran before that was noted.
  await agent(await computer(), 'replays', async ({ prompt, stops }) => {
    assert.ok((await prompt('hi')).error)
    assert.equal(stops().length, 0)
  })
})

// Like OpenCode, a resumed session that lost its model's provider comes back on the default.
// A prompt answers with the model it ran on; `list a,b` changes what the agent offers.
const goneModelAgent = ({ id = 'model', offered = ['ds/flash', 'go/glm'] } = {}) => `
const rl = require('node:readline').createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let offered = ${JSON.stringify(offered)}
let model = 'ds/flash'
const configOptions = () => [{ id: '${id}', name: 'Model', category: 'model', type: 'select',
  currentValue: model, options: offered.map((value) => ({ value, name: value })) },
  { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select',
    currentValue: 'effort of ' + model, options: [] }]
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.id === undefined) return
  const reply = (result) => send({ jsonrpc: '2.0', id: m.id, result })
  if (m.method === 'session/set_config_option') {
    if (m.params.configId !== '${id}')
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown option' } })
    if (!offered.includes(m.params.value))
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown model' } })
    model = m.params.value
  }
  if (m.method === 'session/prompt') {
    const { text } = m.params.prompt.at(-1)
    if (text.startsWith('list ')) {
      offered = text.slice(5).split(',')
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1',
        update: { sessionUpdate: 'config_option_update', configOptions: configOptions() } } })
    }
    return reply({ stopReason: 'end_turn', ranOn: model })
  }
  reply({ sessionId: 's1', configOptions: configOptions() })
})
`

async function resumedWith(model, agent, run) {
  await withShim(
    'dsh',
    async ({ call, notifications }) => {
      await call('initialize', { protocolVersion: 1 })
      const resumed = await call('session/resume', {
        ...session('Be Nuphos.'),
        sessionId: 's1',
        _meta: { 'ai.nuphos/runtimeDefaults': { model } },
      })
      const say = (text) =>
        call('session/prompt', { sessionId: 's1', prompt: [{ type: 'text', text }] })
      const pick = (configId, value) =>
        call('session/set_config_option', { sessionId: 's1', configId, value })
      await run({ say, pick, notifications, reported: resumed.result.configOptions[0] })
    },
    agent,
  )
}

test('a resumed session whose chosen model is gone does not run the prompt on another', async () => {
  await resumedWith('gone/model', goneModelAgent(), async (at) => {
    const refused = await at.say('hi')
    assert.equal(refused.result, undefined)
    assert.match(refused.error.message, /gone\/model is not available/)
    // The choice is what the session still reports, so the default is not recorded over it.
    assert.equal(at.reported.currentValue, 'gone/model')
    assert.equal(
      at.notifications.at(-1).params.update._meta['ai.nuphos/sessionState'].state,
      'idle',
    )

    await at.pick('model', 'go/glm')
    assert.equal((await at.say('hi')).result.ranOn, 'go/glm')
  })
})

test('an empty model list does not count as the chosen model being gone', async () => {
  await resumedWith('go/glm', goneModelAgent({ offered: [] }), async ({ say }) => {
    assert.equal((await say('hi')).result.stopReason, 'end_turn')
  })
})

for (const id of ['model', 'llm'])
  test(`a chosen model listed again is set back before the next prompt, as ${id}`, async () => {
    // Resumed while the list is still loading, so prompts reach the agent and can change it.
    await resumedWith('late/model', goneModelAgent({ id, offered: [] }), async ({ say }) => {
      await say('list ds/flash')
      assert.match((await say('hi')).error.message, /late\/model is not available/)
    })
    const agent = goneModelAgent({ id, offered: [] })
    await resumedWith('late/model', agent, async ({ say, notifications }) => {
      await say('list ds/flash,late/model')
      const before = notifications.length
      assert.equal((await say('hi')).result.ranOn, 'late/model')
      const updates = notifications.slice(before).map((message) => message.params.update)
      const settings = updates.find((update) => update.sessionUpdate === 'config_option_update')
      assert.deepEqual(
        settings.configOptions.map((option) => option.currentValue),
        ['late/model', 'effort of late/model'],
      )
      const timings = updates.flatMap((update) => update._meta?.['ai.nuphos/turnTiming'] ?? [])
      assert.deepEqual(
        timings.map((timing) => timing.model),
        timings.map(() => 'late/model'),
      )
    })
  })

test('a returned model the agent will not switch to keeps the prompt refused', async () => {
  const stubborn = goneModelAgent({ offered: [] }).replace(
    '!offered.includes(m.params.value)',
    'true',
  )
  await resumedWith('late/model', stubborn, async ({ say }) => {
    await say('list ds/flash,late/model')
    assert.match((await say('hi')).error.message, /late\/model is not available/)
  })
})

test('every prompt queued behind a refused one is answered', async () => {
  await resumedWith('late/model', goneModelAgent({ offered: [] }), async ({ say }) => {
    const [first, ...queued] = await Promise.all(['list ds/flash', 'two', 'three'].map(say))
    assert.equal(first.result.stopReason, 'end_turn')
    for (const reply of queued) assert.match(reply.error.message, /late\/model is not available/)
  })
})

test('OpenCode keeps refusing a gone model after the folder’s settings are allowed', async () => {
  await openProject(
    async ({ call, folder, prompt, card, answer, calls }) => {
      await call('session/load', {
        ...session('Be Nuphos.'),
        sessionId: 's1',
        cwd: folder,
        _meta: {
          ...session('Be Nuphos.')._meta,
          'ai.nuphos/runtimeDefaults': { model: 'gone/model' },
        },
      })
      const running = prompt()
      answer(await card(1), 'once')
      assert.match((await running).error.message, /gone\/model is not available/)
      assert.equal(calls().filter(([, method]) => method === 'session/prompt').length, 0)
    },
    (log) => recordingAgent(log, goneModelAgent()),
  )
})

test('a refused pick of the gone model keeps it held', async () => {
  await resumedWith('gone/model', goneModelAgent(), async ({ say, pick }) => {
    assert.ok((await pick('model', 'gone/model')).error)
    assert.match((await say('hi')).error.message, /gone\/model is not available/)
  })
})

test('another pick releases the gone model whatever the model option is called', async () => {
  await resumedWith('gone/model', goneModelAgent({ id: 'llm' }), async ({ say, pick }) => {
    await pick('llm', 'go/glm')
    assert.equal((await say('hi')).result.ranOn, 'go/glm')
  })
})

test('OpenCode does not hold a session to a model nobody picked', async () => {
  await withShim(
    'opencode',
    async ({ call }) => {
      await call('initialize', { protocolVersion: 1 })
      await call('session/new', session('Be Nuphos.'))
      const resumed = await call('session/resume', {
        ...session('Be Nuphos.'),
        sessionId: 's1',
        _meta: {
          ...session('Be Nuphos.')._meta,
          'ai.nuphos/runtimeDefaults': { model: 'ds/flash' },
        },
      })
      assert.equal(resumed.result.configOptions[0].currentValue, 'go/glm')
    },
    // The default it started on is gone by the resume.
    goneModelAgent().replace(
      "reply({ sessionId: 's1', configOptions: configOptions() })",
      "if (m.method === 'session/resume') { offered = ['go/glm']; model = 'go/glm' }\n  reply({ sessionId: 's1', configOptions: configOptions() })",
    ),
  )
})
