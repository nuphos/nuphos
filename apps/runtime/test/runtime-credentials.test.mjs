import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { nuphosBridgeMcpServers } from '../image/mcp-bridge-config.mjs'
import { currentAuthorization, relay, tracedRelay } from '../image/mcp-http-bridge.mjs'

const guard = fileURLToPath(new URL('../image/runtime-guard.sh', import.meta.url))

function credentialsDir(token) {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-credentials-'))

  writeFileSync(join(dir, 'NUPHOS_TOKEN'), token)
  writeFileSync(join(dir, 'NUPHOS_PLAN_API_TOKEN'), token)

  return dir
}

const http = (name, value) => ({
  name,
  type: 'http',
  url: `http://backend/${name}`,
  headers: [{ name: 'Authorization', value }],
})

test('bearer-only Nuphos MCP servers are bridged only when credential files exist', () => {
  const proxyServer = {
    name: 'homelab',
    type: 'http',
    url: 'https://backend.example/agent-sessions/conv-1/teams/team-1/mcp-servers/srv-1',
    headers: [{ name: 'Authorization', value: 'Bearer s3cret-value' }],
  }
  const servers = [
    http('nuphos-tools', 'Bearer spawn'),
    http('nuphos', 'Bearer spawn'),
    proxyServer,
    http('other', 'Basic x'),
    {
      ...http('multi', 'Bearer y'),
      headers: [...http('m', 'Bearer y').headers, { name: 'X', value: '1' }],
    },
  ]

  assert.equal(nuphosBridgeMcpServers(servers, {}, '/node'), servers)
  const [bridgedTools, bridgedNuphos, homelab, basic, multi] = nuphosBridgeMcpServers(
    servers,
    { OPENAB_CREDENTIALS_DIR: '/c' },
    '/node',
  )

  assert.deepEqual(bridgedTools, {
    name: 'nuphos-tools',
    command: '/node',
    args: ['/opt/nuphos-runtime/mcp-http-bridge.mjs', 'http://backend/nuphos-tools'],
    env: [
      { name: 'OPENAB_CREDENTIALS_DIR', value: '/c' },
      { name: 'NODE_USE_ENV_PROXY', value: '1' },
    ],
  })
  assert.deepEqual(bridgedNuphos, {
    name: 'nuphos',
    command: '/node',
    args: ['/opt/nuphos-runtime/mcp-http-bridge.mjs', 'http://backend/nuphos'],
    env: [
      { name: 'OPENAB_CREDENTIALS_DIR', value: '/c' },
      { name: 'NODE_USE_ENV_PROXY', value: '1' },
    ],
  })
  // Backend-proxied custom MCP servers keep HTTP/SSE directly instead of the JSON-only bridge.
  assert.equal(homelab, servers[2])
  assert.equal(homelab.headers[0].value, 'Bearer s3cret-value')
  assert.equal(basic, servers[3])
  assert.equal(multi, servers[4])
  const [credentials] = nuphosBridgeMcpServers(
    [http('nuphos-credentials', 'Bearer spawn')],
    { OPENAB_CREDENTIALS_DIR: '/c' },
    '/node',
  )
  assert.equal(credentials.command, '/node')
})

test('the MCP bridge authorizes every request with the token current at call time', async () => {
  const dir = credentialsDir('turn-1')
  const env = { OPENAB_CREDENTIALS_DIR: dir }
  const seen = []
  const written = []
  const post = async (_url, headers, body) => {
    seen.push(headers.authorization)
    const { id } = JSON.parse(body)

    return id === undefined
      ? { status: 202, text: '' }
      : { status: 200, text: JSON.stringify({ jsonrpc: '2.0', id, result: { ok: id } }) }
  }
  const options = { url: new URL('http://backend/mcp'), env, post, write: (m) => written.push(m) }

  await relay('{"jsonrpc":"2.0","id":1,"method":"tools/list"}', options)
  writeFileSync(join(dir, 'NUPHOS_TOKEN'), 'turn-2\n')
  await relay('{"jsonrpc":"2.0","method":"notifications/initialized"}', options)

  assert.deepEqual(seen, ['Bearer turn-1', 'Bearer turn-2'])
  assert.deepEqual(written, [{ jsonrpc: '2.0', id: 1, result: { ok: 1 } }])
  rmSync(join(dir, 'NUPHOS_TOKEN'))
  await relay('{"jsonrpc":"2.0","id":2,"method":"tools/list"}', options)
  assert.equal(seen.length, 3)
  assert.equal(seen[2], undefined, 'a revoked credential sends no authorization')
  assert.equal(currentAuthorization({ OPENAB_CREDENTIALS_DIR: join(dir, 'missing') }), undefined)
})

test('the MCP bridge turns transport and HTTP failures into JSON-RPC errors', async () => {
  const written = []
  const base = { url: new URL('http://backend/mcp'), env: {}, write: (m) => written.push(m) }

  await relay('{"jsonrpc":"2.0","id":7,"method":"tools/call"}', {
    ...base,
    post: async () => ({ status: 401, text: '{"code":"unauthorized"}' }),
  })
  await relay('{"jsonrpc":"2.0","id":8,"method":"tools/call"}', {
    ...base,
    post: async () => {
      throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })
    },
  })
  await relay('not json', { ...base, post: async () => assert.fail('must not post') })

  assert.deepEqual(written, [
    {
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32000, message: 'Nuphos MCP HTTP 401: {"code":"unauthorized"}' },
    },
    {
      jsonrpc: '2.0',
      id: 8,
      error: { code: -32000, message: 'Nuphos MCP request failed: ECONNREFUSED' },
    },
    { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
  ])
})

test('a failed MCP bridge request names where it failed', async () => {
  // A port nothing listens on refuses the dial; this socket accepts it, then resets it.
  const closed = createServer()
  await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve))
  const refusedPort = closed.address().port
  await new Promise((resolve) => closed.close(resolve))
  const reset = createNetServer((socket) => socket.once('data', () => socket.resetAndDestroy()))
  await new Promise((resolve) => reset.listen(0, '127.0.0.1', resolve))
  const written = []
  const send = (id, url, post) =>
    relay(`{"jsonrpc":"2.0","id":${String(id)},"method":"tools/list"}`, {
      url: new URL(url),
      env: {},
      write: (m) => written.push(m.error.message),
      ...(post ? { post } : {}),
    })

  try {
    await send(1, `http://127.0.0.1:${String(refusedPort)}/mcp`)
    await send(2, `http://127.0.0.1:${String(reset.address().port)}/mcp`)
  } finally {
    reset.close()
  }
  // A host with several addresses is dialed at each in turn, and fails with one error for each.
  await send(3, 'http://backend/mcp', async () => {
    const dial = (address) =>
      Object.assign(new Error(`connect ECONNREFUSED ${address}:443`), {
        code: 'ECONNREFUSED',
        syscall: 'connect',
        address,
        port: 443,
      })
    throw Object.assign(new AggregateError([dial('2001:db8::1'), dial('192.0.2.1')]), {
      code: 'ECONNREFUSED',
    })
  })

  assert.deepEqual(written, [
    `Nuphos MCP request failed: ECONNREFUSED (connect 127.0.0.1:${String(refusedPort)})`,
    'Nuphos MCP request failed: ECONNRESET (read)',
    'Nuphos MCP request failed: ECONNREFUSED (connect [2001:db8::1]:443, connect 192.0.2.1:443)',
  ])
})

test('the MCP bridge answers a call whose keepalive stream ends without JSON', async () => {
  // The backend answers a slow call 200 and sends spaces until its JSON; this one ends first.
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write(' ')
      response.end(' ')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const written = []

  try {
    await relay('{"jsonrpc":"2.0","id":7,"method":"tools/call"}', {
      url: new URL(`http://127.0.0.1:${String(server.address().port)}/mcp`),
      env: {},
      write: (m) => written.push(m),
    })
  } finally {
    server.close()
  }

  assert.deepEqual(written, [
    { jsonrpc: '2.0', id: 7, error: { code: -32000, message: 'Nuphos MCP HTTP 200' } },
  ])
})

test('the MCP bridge never sends a call on a connection the backend may have dropped', async () => {
  // Like a backend or proxy that closed an idle connection: a socket answers once, then resets.
  const server = createNetServer((socket) => {
    let received = ''
    let answered = false
    socket.on('data', (chunk) => {
      if (answered) return socket.resetAndDestroy()
      received += chunk
      const [head, sent = ''] = received.split('\r\n\r\n')
      if (sent.length < Number(/content-length: (\d+)/i.exec(head)?.[1] ?? Infinity)) return
      answered = true
      const body = JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(sent).id, result: {} })
      socket.write(
        `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: keep-alive\r\ncontent-length: ${String(body.length)}\r\n\r\n${body}`,
      )
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = new URL(`http://127.0.0.1:${String(server.address().port)}/mcp`)
  const written = []

  try {
    for (const id of [1, 2]) {
      await relay(`{"jsonrpc":"2.0","id":${String(id)},"method":"tools/call"}`, {
        url,
        env: {},
        write: (m) => written.push(m),
      })
    }
  } finally {
    server.close()
  }

  assert.deepEqual(written, [
    { jsonrpc: '2.0', id: 1, result: {} },
    { jsonrpc: '2.0', id: 2, result: {} },
  ])
})

test('the MCP bridge logs each call it relays by structure only', async () => {
  const logged = []
  const options = {
    url: new URL('http://backend/mcp'),
    env: {},
    write: () => {},
    log: (entry) => logged.push(entry),
  }

  await tracedRelay('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"x":"secret"}}', {
    ...options,
    post: async () => ({ status: 200, text: '{"jsonrpc":"2.0","id":1,"result":{"x":"secret"}}' }),
  })
  await tracedRelay('{"jsonrpc":"2.0","id":2,"method":"tools/call"}', {
    ...options,
    post: async () => ({ status: 401, text: '{}' }),
  })
  await tracedRelay('{"jsonrpc":"2.0","method":"notifications/initialized"}', {
    ...options,
    post: async () => ({ status: 202, text: '' }),
  })

  assert.deepEqual(
    logged.map(({ ms: _ms, ...entry }) => entry),
    [
      { event: 'start', ids: [1], method: 'tools/call' },
      { event: 'end', ids: [1], method: 'tools/call', status: 200, bytes: 48, outcome: 'answered' },
      { event: 'start', ids: [2], method: 'tools/call' },
      { event: 'end', ids: [2], method: 'tools/call', status: 401, bytes: 2, outcome: 'error' },
    ],
  )
})

const bridgeFile = fileURLToPath(new URL('../image/mcp-http-bridge.mjs', import.meta.url))

// A stand-in Nuphos MCP endpoint. It answers whatever URL it is asked for, so it also
// stands in for a forward proxy in front of a backend only the proxy can reach.
async function listen(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

const answerMcp = (seen) => (request, response) => {
  let body = ''
  request.on('data', (chunk) => (body += chunk))
  request.on('end', () => {
    seen.push({ url: request.url, authorization: request.headers.authorization })
    const { id } = JSON.parse(body)
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [] } }))
  })
}

/** Runs the bridge as an MCP client starts it: only the command, args and env it was given. */
function startBridge({ command, args, env }) {
  const child = spawn(command, args, {
    env: Object.fromEntries(env.map(({ name, value }) => [name, value])),
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const answer = new Promise((resolve) => {
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
      if (out.includes('\n')) resolve(JSON.parse(out.split('\n')[0]))
    })
    child.on('exit', (code) => resolve({ exited: code }))
  })
  child.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n')
  return { answer, stop: () => child.kill() }
}

test('the MCP bridge carries how the computer reaches the backend', () => {
  const env = {
    OPENAB_CREDENTIALS_DIR: '/c',
    ELECTRON_RUN_AS_NODE: '1',
    HTTPS_PROXY: 'http://proxy.example:8080',
    no_proxy: 'localhost',
    NODE_EXTRA_CA_CERTS: '/ca.pem',
    HOME: '/home/someone',
    NUPHOS_TOKEN: 'never-passed',
  }
  const [bridged] = nuphosBridgeMcpServers([http('nuphos-tools', 'Bearer spawn')], env, '/node')

  assert.deepEqual(bridged.env, [
    { name: 'OPENAB_CREDENTIALS_DIR', value: '/c' },
    { name: 'NODE_USE_ENV_PROXY', value: '1' },
    { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
    { name: 'NODE_EXTRA_CA_CERTS', value: '/ca.pem' },
    { name: 'HTTPS_PROXY', value: 'http://proxy.example:8080' },
    { name: 'no_proxy', value: 'localhost' },
  ])
})

test('the MCP bridge leaves out a proxy Node could not start with', () => {
  const env = {
    OPENAB_CREDENTIALS_DIR: '/c',
    HTTPS_PROXY: 'proxy.example:3128',
    http_proxy: 'http://user:pass@[bad',
    HTTP_PROXY: 'https://proxy.example:8443',
    NO_PROXY: 'localhost',
  }
  const [bridged] = nuphosBridgeMcpServers([http('nuphos-tools', 'Bearer spawn')], env, '/node')

  assert.deepEqual(bridged.env, [
    { name: 'OPENAB_CREDENTIALS_DIR', value: '/c' },
    { name: 'NODE_USE_ENV_PROXY', value: '1' },
    { name: 'HTTP_PROXY', value: 'https://proxy.example:8443' },
    { name: 'NO_PROXY', value: 'localhost' },
  ])
})

test('the MCP bridge takes ALL_PROXY for a scheme with no proxy of its own', () => {
  const bridgeEnv = (env) =>
    nuphosBridgeMcpServers(
      [http('nuphos-tools', 'Bearer spawn')],
      { OPENAB_CREDENTIALS_DIR: '/c', ...env },
      '/node',
    )[0].env.slice(2)

  assert.deepEqual(
    bridgeEnv({ all_proxy: 'http://all.example:7890', HTTPS_PROXY: 'http://proxy.example:8080' }),
    [
      { name: 'HTTPS_PROXY', value: 'http://proxy.example:8080' },
      { name: 'HTTP_PROXY', value: 'http://all.example:7890' },
    ],
  )
  assert.deepEqual(bridgeEnv({ ALL_PROXY: 'http://all.example:7890', HTTPS_PROXY: 'proxy:3128' }), [
    { name: 'HTTPS_PROXY', value: 'http://all.example:7890' },
    { name: 'HTTP_PROXY', value: 'http://all.example:7890' },
  ])
  assert.deepEqual(bridgeEnv({ ALL_PROXY: 'socks5://127.0.0.1:7890' }), [])
})

test('the MCP bridge takes the desktop proxy only when the environment has none', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-backend-proxy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'backend-proxy')
  const bridgeEnv = (env) =>
    nuphosBridgeMcpServers(
      [http('nuphos-tools', 'Bearer spawn')],
      { OPENAB_CREDENTIALS_DIR: '/c', NUPHOS_BACKEND_PROXY_FILE: file, ...env },
      '/node',
    )[0].env.slice(2)

  assert.deepEqual(bridgeEnv({}), [], 'no file yet')

  writeFileSync(file, 'http://127.0.0.1:7890')
  const system = [
    { name: 'HTTPS_PROXY', value: 'http://127.0.0.1:7890' },
    { name: 'HTTP_PROXY', value: 'http://127.0.0.1:7890' },
    { name: 'NUPHOS_PROXY_OPTIONAL', value: '1' },
  ]
  assert.deepEqual(bridgeEnv({}), system)
  assert.deepEqual(bridgeEnv({ NO_PROXY: 'localhost' }), [
    { name: 'NO_PROXY', value: 'localhost' },
    ...system,
  ])

  for (const name of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'])
    assert.deepEqual(bridgeEnv({ [name]: 'http://mine.example:8080' }), [
      { name, value: 'http://mine.example:8080' },
    ])
  // Set by the person, even if Node cannot use it: not ours to replace.
  assert.deepEqual(bridgeEnv({ HTTPS_PROXY: 'mine.example:3128' }), [])
  assert.deepEqual(bridgeEnv({ all_proxy: 'socks5://127.0.0.1:1080' }), [])

  // Read again for each session: the app empties it once the backend is reached without one.
  writeFileSync(file, '')
  assert.deepEqual(bridgeEnv({}), [])
})

test('the MCP bridge reaches the backend through the proxy it is given', async (t) => {
  const seen = []
  const proxy = await listen(t, answerMcp(seen))
  const credentials = credentialsDir('turn-1')
  // A host only the proxy can reach.
  const [server] = nuphosBridgeMcpServers(
    [{ ...http('nuphos-tools', 'Bearer spawn'), url: 'http://nuphos-backend.invalid/mcp' }],
    { OPENAB_CREDENTIALS_DIR: credentials, HTTP_PROXY: proxy },
    process.execPath,
  )
  const bridge = startBridge({ ...server, args: [bridgeFile, server.args[1]] })
  t.after(bridge.stop)

  assert.deepEqual(await bridge.answer, { jsonrpc: '2.0', id: 1, result: { tools: [] } })
  assert.deepEqual(seen, [
    { url: 'http://nuphos-backend.invalid/mcp', authorization: 'Bearer turn-1' },
  ])
})

test('the MCP bridge goes around a system proxy that cuts its answers', async (t) => {
  const seen = []
  const backend = await listen(t, answerMcp(seen))
  const cut = []
  // Takes each request and drops the connection partway through the answer.
  const proxy = await listen(t, (request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      cut.push(JSON.parse(body).method)
      response.writeHead(200, { 'content-length': 1000 })
      response.write('{', () => response.destroy())
    })
  })
  const credentials = credentialsDir('turn-1')
  const file = join(credentials, 'backend-proxy')
  writeFileSync(file, proxy)
  const ask = async (env, ...methods) => {
    const [server] = nuphosBridgeMcpServers(
      [{ ...http('nuphos-tools', 'Bearer spawn'), url: `${backend}/mcp` }],
      { OPENAB_CREDENTIALS_DIR: credentials, ...env },
      process.execPath,
    )
    const child = spawn(server.command, [bridgeFile, server.args[1]], {
      env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    t.after(() => child.kill())
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    const outcomes = []
    for (const method of methods) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method })}\n`)
      const answer = JSON.parse((await lines.next()).value)
      outcomes.push(answer.error?.message ?? 'answered')
    }
    return outcomes
  }
  const system = { NUPHOS_BACKEND_PROXY_FILE: file }

  // Once the direct connection has answered, tool calls take it too.
  assert.deepEqual(await ask(system, 'tools/list', 'tools/call'), ['answered', 'answered'])
  assert.deepEqual(cut.splice(0), ['tools/list'])
  assert.equal(seen.splice(0).length, 2)

  // A call the backend may have run is not sent again.
  assert.match((await ask(system, 'tools/call'))[0], /ECONNRESET/u)
  // Neither is anything sent around a proxy the person set.
  assert.match((await ask({ HTTP_PROXY: proxy }, 'tools/list'))[0], /ECONNRESET/u)
  assert.deepEqual(cut, ['tools/call', 'tools/list'])
  assert.deepEqual(seen, [])
})

test('the MCP bridge starts when its path goes through a symlink', async (t) => {
  const seen = []
  const backend = await listen(t, answerMcp(seen))
  const dir = mkdtempSync(join(tmpdir(), 'nuphos-bridge-link-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  symlinkSync(dirname(bridgeFile), join(dir, 'runtime'))
  const credentials = credentialsDir('turn-1')
  const bridge = startBridge({
    command: process.execPath,
    args: [join(dir, 'runtime', 'mcp-http-bridge.mjs'), `${backend}/mcp`],
    env: [{ name: 'OPENAB_CREDENTIALS_DIR', value: credentials }],
  })
  t.after(bridge.stop)

  assert.deepEqual(await bridge.answer, { jsonrpc: '2.0', id: 1, result: { tools: [] } })
})

test('every bash, nested ones included, reads the current conversation token', () => {
  const dir = credentialsDir('turn-1')
  const run = (extra = {}) =>
    spawnSync('bash', ['-c', 'printf "%s %s" "$NUPHOS_TOKEN" "$NUPHOS_PLAN_API_TOKEN"'], {
      env: {
        PATH: process.env.PATH,
        BASH_ENV: guard,
        OPENAB_CREDENTIALS_DIR: dir,
        NUPHOS_TOKEN: 'spawn',
        NUPHOS_PLAN_API_TOKEN: 'spawn',
        ...extra,
      },
      encoding: 'utf8',
      // bash sources ~/.bashrc instead of BASH_ENV when stdin is a socket.
      stdio: ['ignore', 'pipe', 'pipe'],
    }).stdout

  assert.equal(run(), 'turn-1 turn-1')
  writeFileSync(join(dir, 'NUPHOS_TOKEN'), 'turn-2')
  writeFileSync(join(dir, 'NUPHOS_PLAN_API_TOKEN'), 'turn-2')
  assert.equal(run(), 'turn-2 turn-2')
  assert.equal(run({ OPENAB_CREDENTIALS_DIR: '' }), 'spawn spawn')
  rmSync(join(dir, 'NUPHOS_TOKEN'))
  assert.equal(run(), ' turn-2', 'a revoked credential unsets the stale env token')
})
